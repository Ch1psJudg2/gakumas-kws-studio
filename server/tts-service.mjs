// Configurable Local Irodori-TTS Adapter + Pronunciation Engine + WAV Lip-Sync Analyzer.
// Supports:
//   1. OpenAI-compatible API (/v1/audio/speech with irodori.caption)
//   2. Gradio WebUI API (Irodori-TTS official app / gradio_api)
//   3. Built-in 'mock' mode (synthesizes clean duration-accurate placeholder WAV + lip-sync curve
//      when user hasn't installed Irodori-TTS yet, so full preview/editing/export works day-1!)

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { callVoicevox, isVoicevoxVoice, listVoicevoxVoices, voicevoxTone, voicevoxUrl } from './voicevox.mjs';

export { orderBeatsForBatchSynthesis } from '../shared/voice-order.mjs';

export function loadJsonFile(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function applyPronunciationRules(text, rules = []) {
  let out = String(text || '');
  if (!out || !Array.isArray(rules) || !rules.length) return out;
  // Sort longest `from` first so multi-word rules take precedence over substrings
  const sorted = [...rules]
    .filter(r => r && typeof r.from === 'string' && r.from.length > 0 && typeof r.to === 'string')
    .sort((a, b) => b.from.length - a.from.length);
  for (const rule of sorted) {
    out = out.split(rule.from).join(rule.to);
  }
  return out;
}

/**
 * Parse a PCM WAV buffer -> { durationSec, sampleRate, channels, lipCurve (30Hz 0..1 array) }.
 */
export function analyzeWavBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) {
    return { durationSec: 1.5, sampleRate: 24000, channels: 1, lipCurve: [] };
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { durationSec: 2.0, sampleRate: 24000, channels: 1, lipCurve: [] };
  }

  let pos = 12;
  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (pos + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', pos, pos + 4);
    const chunkSize = buf.readUInt32LE(pos + 4);
    const bodyStart = pos + 8;
    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = Math.max(1, buf.readUInt16LE(bodyStart + 2));
      sampleRate = Math.max(8000, buf.readUInt32LE(bodyStart + 4));
      bitsPerSample = buf.readUInt16LE(bodyStart + 14) || 16;
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, buf.length - bodyStart);
      break;
    }
    pos = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) {
    return { durationSec: 1.5, sampleRate, channels, lipCurve: [] };
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const frameStride = bytesPerSample * channels;
  const totalFrames = Math.floor(dataSize / frameStride);
  const durationSec = Math.max(0.2, totalFrames / sampleRate);

  // Extract 30Hz RMS speech envelope normalized to [0, 1] for crisp lip-sync
  const fps = 30;
  const hop = Math.max(1, Math.floor(sampleRate / fps));
  const rawLevels = [];
  let maxRms = 0.001;

  for (let f = 0; f < totalFrames; f += hop) {
    const end = Math.min(totalFrames, f + hop);
    let sumSq = 0;
    let count = 0;
    for (let i = f; i < end; i++) {
      const bytePos = dataOffset + i * frameStride;
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = buf.readFloatLE(bytePos);
      } else if (bitsPerSample === 16) {
        sample = buf.readInt16LE(bytePos) / 32768;
      } else if (bitsPerSample === 32) {
        sample = buf.readInt32LE(bytePos) / 2147483648;
      } else if (bitsPerSample === 8) {
        sample = (buf.readUInt8(bytePos) - 128) / 128;
      }
      sumSq += sample * sample;
      count += 1;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    if (rms > maxRms) maxRms = rms;
    rawLevels.push(rms);
  }

  // Noise gate + soft compression + 3-tap temporal smoothing
  const gate = maxRms * 0.08;
  const norm = rawLevels.map(v => {
    if (v <= gate) return 0;
    const x = Math.min(1, (v - gate) / Math.max(0.001, maxRms - gate));
    return Math.round(Math.pow(x, 0.72) * 1000) / 1000;
  });

  const lipCurve = norm.map((v, i) => {
    const prev = i > 0 ? norm[i - 1] : v;
    const next = i + 1 < norm.length ? norm[i + 1] : v;
    return Math.round((prev * 0.2 + v * 0.6 + next * 0.2) * 1000) / 1000;
  });

  return {
    durationSec: Math.round(durationSec * 1000) / 1000,
    sampleRate,
    channels,
    lipCurve,
  };
}

/**
 * Generate a clean PCM16 WAV placeholder whose duration matches the estimated speech reading time,
 * plus a natural syllable-cadence lip-sync envelope so users can preview & export before Irodori is installed.
 */
export function generateMockSpeechWav(text, { sampleRate = 24000 } = {}) {
  const clean = String(text || '').replace(/\s+/g, '');
  const charCount = Math.max(3, clean.length);
  // Natural anime dialogue reading pace: ~6.2 chars/sec + 0.45s breathing headroom
  const durationSec = Math.min(18, Math.max(1.1, Math.round((charCount / 6.2 + 0.45) * 100) / 100));
  const totalSamples = Math.floor(durationSec * sampleRate);
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  // Subtle silent WAV (zero audible noise so it never annoys during preview/export!)
  // Generate realistic synthetic syllable lipCurve separately
  const fps = 30;
  const frames = Math.max(6, Math.round(durationSec * fps));
  const lipCurve = [];
  for (let i = 0; i < frames; i++) {
    const t = i / fps;
    const inMargin = t > 0.12 && t < durationSec - 0.18;
    if (!inMargin) {
      lipCurve.push(0);
    } else {
      const wave = 0.5 + 0.45 * Math.sin(t * 17.5) * Math.cos(t * 6.3);
      const pauseDip = Math.sin(t * 2.4) < -0.78 ? 0.08 : 1;
      lipCurve.push(Math.round(Math.max(0, Math.min(1, wave * pauseDip)) * 1000) / 1000);
    }
  }

  return { wav: buf, durationSec, sampleRate, channels: 1, lipCurve, mocked: true };
}

/** Names the cause of a failed request, so that the page can tell the user what to do about it. */
export function describeTtsFailure(error, baseUrl, timeoutMs, engine = 'tts') {
  const service = engine === 'voicevox' ? 'VOICEVOX' : '本地 TTS 服务';
  const fail = (code, status, message) => Object.assign(new Error(message), { code, status });
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return fail(`${engine}-timeout`, 504, `等了 ${Math.round(timeoutMs / 1000)} 秒，${service}（${baseUrl}）还没有返回声音。`);
  }
  // fetch reports every network failure as a TypeError.
  if (error instanceof TypeError) return fail(`${engine}-offline`, 502, `连不上${engine === 'voicevox' ? ' ' : ''}${service}（${baseUrl}）。`);
  return fail('tts-failed', 502, error?.message || String(error));
}

export function createTtsService({ configDir, projectsDir }) {
  const defaultCfgPath = path.join(configDir, 'tts.default.json');
  const userCfgPath = path.join(configDir, 'tts.local.json');
  const pronPath = path.join(configDir, 'pronunciation.json');
  const charsPath = path.join(configDir, 'characters.json');
  const workspaceRoot = path.resolve(configDir, '..');
  let startingPromise = null;

  async function ensureLocalIrodoriServer(cfg) {
    if (!cfg || cfg.mode === 'mock') return;
    const rawUrl = String(cfg.baseUrl || 'http://127.0.0.1:7862').trim();
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return;
    }
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    if ((parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') || port !== '7862') {
      return;
    }
    const baseUrl = rawUrl.replace(/\/+$/, '');
    try {
      const quick = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) });
      if (quick.ok) return;
    } catch { /* not running yet */ }

    const pythonExe = path.join(workspaceRoot, 'Irodori-TTS', '.venv', 'Scripts', 'python.exe');
    const serverScript = path.join(workspaceRoot, 'tools', 'irodori-caption-server.py');
    if (!fs.existsSync(pythonExe) || !fs.existsSync(serverScript)) {
      return 'not-installed';
    }

    if (!startingPromise) {
      startingPromise = (async () => {
        const cacheDir = path.join(workspaceRoot, 'cache');
        const irodoriCache = path.join(workspaceRoot, 'Irodori-TTS', '.cache');
        await fsp.mkdir(cacheDir, { recursive: true });
        await fsp.mkdir(path.join(irodoriCache, 'tmp'), { recursive: true });
        const logFd = fs.openSync(path.join(cacheDir, 'irodori-server.log'), 'a');
        try {
          const child = spawn(pythonExe, [serverScript, '--port', '7862'], {
            cwd: workspaceRoot,
            detached: true,
            windowsHide: true,
            stdio: ['ignore', logFd, logFd],
            env: {
              ...process.env,
              HF_HOME: path.join(irodoriCache, 'hf'),
              TORCH_HOME: path.join(irodoriCache, 'torch'),
              GRADIO_TEMP_DIR: path.join(irodoriCache, 'gradio'),
              TMP: path.join(irodoriCache, 'tmp'),
              TEMP: path.join(irodoriCache, 'tmp'),
              GRADIO_ANALYTICS_ENABLED: 'False',
              NO_PROXY: 'localhost,127.0.0.1,::1',
            },
          });
          child.unref();
        } finally {
          fs.closeSync(logFd);
        }

        const deadline = Date.now() + 25000;
        while (Date.now() < deadline) {
          try {
            const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1500) });
            if (res.ok) return;
          } catch { /* wait */ }
          await new Promise(r => setTimeout(r, 500));
        }
      })().finally(() => {
        startingPromise = null;
      });
    }
    await startingPromise;
    return 'started';
  }

  function getConfig() {
    const base = loadJsonFile(defaultCfgPath, {});
    const user = loadJsonFile(userCfgPath, {});
    return {
      ...base,
      ...user,
      // An empty Voice ID means "as shipped".
      voices: { ...(base.voices || {}), ...Object.fromEntries(Object.entries(user.voices || {}).filter(([, voice]) => voice)) },
      voicevox: { ...(base.voicevox || {}), ...(user.voicevox || {}) },
    };
  }

  async function saveConfig(patch) {
    const current = getConfig();
    const next = {
      ...current,
      ...patch,
      voices: { ...(current.voices || {}), ...(patch?.voices || {}) },
      voicevox: { ...(current.voicevox || {}), ...(patch?.voicevox || {}) },
    };
    await fsp.mkdir(configDir, { recursive: true });
    await fsp.writeFile(userCfgPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  }

  function getPronunciation() {
    return loadJsonFile(pronPath, { version: 1, rules: [] });
  }

  async function savePronunciation(rules) {
    const next = { version: 1, rules: Array.isArray(rules) ? rules : [] };
    await fsp.writeFile(pronPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  }

  function getCharacters() {
    return loadJsonFile(charsPath, { version: 1, characters: [] }).characters || [];
  }

  async function testConnection(override = null) {
    const cfg = override ? { ...getConfig(), ...override } : getConfig();
    if (cfg.mode === 'mock') {
      return {
        ok: true,
        mode: 'mock',
        message: '当前为占位模式（未连接本地 Irodori-TTS）：将按台词字数自动估算语音时长并生成自然口型节奏。下载部署 Irodori-TTS 后，切换到「Irodori 本地服务」即可一键全剧配音。',
      };
    }

    const baseUrl = String(cfg.baseUrl || 'http://127.0.0.1:7862').replace(/\/+$/, '');
    const headers = {};
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

    const start = await ensureLocalIrodoriServer(cfg);

    try {
      if (cfg.protocol === 'gradio') {
        const res = await fetch(`${baseUrl}/gradio_api/info`, { headers, signal: AbortSignal.timeout(8000) })
          .catch(() => fetch(`${baseUrl}/info`, { headers, signal: AbortSignal.timeout(8000) }));
        if (!res.ok) return { ok: false, mode: 'irodori', protocol: 'gradio', message: `Gradio 服务返回 HTTP ${res.status}` };
        const info = await res.json().catch(() => ({}));
        return { ok: true, mode: 'irodori', protocol: 'gradio', message: `已连接本地 Irodori Gradio 服务 (${baseUrl})`, endpoints: Object.keys(info?.named_endpoints || {}) };
      }

      const res = await fetch(`${baseUrl}/v1/models`, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        const health = await fetch(`${baseUrl}/health`, { headers, signal: AbortSignal.timeout(5000) }).catch(() => null);
        if (health?.ok) {
          const data = await health.json().catch(() => ({}));
          return { ok: true, mode: 'irodori', protocol: 'openai', message: `已连接 Irodori 服务 (${baseUrl})`, health: data };
        }
        return { ok: false, mode: 'irodori', protocol: 'openai', message: `OpenAI 兼容接口返回 HTTP ${res.status}（请确认服务已在 ${baseUrl} 启动）` };
      }
      const models = await res.json().catch(() => ({}));
      const ids = (models?.data || []).map(m => m.id);
      return {
        ok: true,
        mode: 'irodori',
        protocol: 'openai',
        message: `已连接本地 Irodori-TTS 服务 (${baseUrl})`,
        models: ids,
      };
    } catch (error) {
      return {
        ok: false,
        mode: 'irodori',
        protocol: cfg.protocol,
        message: start === 'not-installed'
          ? `服务没有启动：项目文件夹里没有找到 Irodori-TTS，没法自动启动。请用下面的命令手动启动，再点一次这个按钮；也可以先切回「占位模式」继续排戏。`
          : `${describeTtsFailure(error, baseUrl, 8000).message}${start === 'started' ? '已经试着启动它，可能还在加载模型，请稍等再点一次；日志在 cache/irodori-server.log。' : '请确认服务已经启动、地址没有填错。'}也可以先切回「占位模式」继续排戏。`,
      };
    }
  }

  async function callOpenAiIrodori({ cfg, text, voice, caption }) {
    const baseUrl = String(cfg.baseUrl || 'http://127.0.0.1:7862').replace(/\/+$/, '');
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'audio/wav',
    };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const payload = {
      model: cfg.model || 'irodori-tts',
      input: text,
      voice: voice || 'none',
      response_format: 'wav',
      ...(cfg.enableCaption && caption ? { irodori: { caption } } : {}),
    };

    const res = await fetch(`${baseUrl}/v1/audio/speech`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(Number(cfg.timeoutMs) || 60000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Irodori OpenAI API HTTP ${res.status}: ${errText.slice(0, 240)}`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  async function callGradioIrodori({ cfg, text, voice, caption }) {
    const baseUrl = String(cfg.baseUrl || 'http://127.0.0.1:7862').replace(/\/+$/, '');
    // Try Gradio 5 /gradio_api/call/predict (matches tools/irodori-caption-server.py mounted Gradio UI)
    const submit = await fetch(`${baseUrl}/gradio_api/call/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [text, voice || 'none', cfg.enableCaption ? (caption || '') : ''] }),
      signal: AbortSignal.timeout(Number(cfg.timeoutMs) || 60000),
    });
    if (!submit.ok) {
      throw new Error(`Irodori Gradio HTTP ${submit.status}`);
    }
    const { event_id: eventId } = await submit.json();
    if (!eventId) throw new Error('Irodori Gradio 未返回 event_id');

    const poll = await fetch(`${baseUrl}/gradio_api/call/predict/${encodeURIComponent(eventId)}`, {
      signal: AbortSignal.timeout(Number(cfg.timeoutMs) || 60000),
    });
    const sse = await poll.text();
    const dataLines = sse.split(/\r?\n/).filter(l => l.startsWith('data:'));
    const last = dataLines[dataLines.length - 1];
    if (!last) throw new Error('Irodori Gradio SSE 未返回音频结果');
    const parsed = JSON.parse(last.slice(5).trim());
    const audioInfo = Array.isArray(parsed) ? parsed[0] : parsed;
    const fileUrl = audioInfo?.url || (audioInfo?.path ? `${baseUrl}/gradio_api/file=${encodeURIComponent(audioInfo.path)}` : '');
    if (!fileUrl) throw new Error('Irodori Gradio 未返回音频下载地址');
    const audioRes = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) });
    if (!audioRes.ok) throw new Error(`下载 Gradio 音频失败: HTTP ${audioRes.status}`);
    return Buffer.from(await audioRes.arrayBuffer());
  }

  /**
   * Synthesize one beat line, save WAV into projects/<projectId>/audio/tts/,
   * and return { audioRelPath, audioUrl, durationSec, lipCurve, fingerprint, mocked, spokenText }.
   */
  async function synthesizeLine({ projectId, beatId, speaker, displayText, ttsText, caption, force = false, modeOverride = null }) {
    const cfg = getConfig();
    const activeMode = modeOverride || cfg.mode || 'mock';
    const pron = getPronunciation();
    const rawSpeech = String(ttsText || displayText || '').trim();
    if (!rawSpeech) {
      throw new Error('台词文本为空，无法生成配音');
    }

    const spokenText = cfg.applyPronunciationRules ? applyPronunciationRules(rawSpeech, pron.rules) : rawSpeech;
    const chars = getCharacters();
    const charMeta = chars.find(c => c.id === speaker);
    const voiceId = cfg.voices?.[speaker] || (speaker === 'producer' ? cfg.voices?.producer : '') || 'none';
    const useVoicevox = activeMode !== 'mock' && isVoicevoxVoice(voiceId);
    const finalCaption = String(caption || charMeta?.defaultCaption || '').trim().slice(0, 160);

    const fingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify(useVoicevox
        ? { engine: 'voicevox', voiceId, spokenText, tone: voicevoxTone(cfg.voicevox) }
        : { activeMode, speaker, voiceId, spokenText, finalCaption, model: cfg.model }))
      .digest('hex')
      .slice(0, 16);

    const ttsDir = path.join(projectsDir, projectId, 'audio', 'tts');
    await fsp.mkdir(ttsDir, { recursive: true });
    const safeBeat = String(beatId || 'line').replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${safeBeat}-${fingerprint}.wav`;
    const filePath = path.join(ttsDir, fileName);
    const audioRelPath = `audio/tts/${fileName}`;
    const audioUrl = `/projects-files/${encodeURIComponent(projectId)}/${audioRelPath}`;

    // Reuse cached WAV if exact fingerprint matches and not forced
    if (!force && fs.existsSync(filePath)) {
      const existing = await fsp.readFile(filePath);
      const analysis = analyzeWavBuffer(existing);
      const mockMeta = activeMode === 'mock' ? generateMockSpeechWav(spokenText) : null;
      return {
        audioRelPath,
        audioUrl,
        durationSec: analysis.durationSec,
        lipCurve: activeMode === 'mock' ? mockMeta.lipCurve : analysis.lipCurve,
        fingerprint,
        mocked: activeMode === 'mock',
        spokenText,
        voiceId,
        caption: finalCaption,
        cached: true,
      };
    }

    let wavBuffer;
    let analysis;
    let mocked = false;

    if (activeMode === 'mock') {
      const mock = generateMockSpeechWav(spokenText);
      wavBuffer = mock.wav;
      analysis = { durationSec: mock.durationSec, lipCurve: mock.lipCurve };
      mocked = true;
    } else {
      const timeoutMs = Number(cfg.timeoutMs) || 60000;
      try {
        if (!useVoicevox) await ensureLocalIrodoriServer(cfg);
        wavBuffer = useVoicevox
          ? await callVoicevox({ config: cfg.voicevox, voice: voiceId, text: spokenText, timeoutMs })
          : cfg.protocol === 'gradio'
          ? await callGradioIrodori({ cfg, text: spokenText, voice: voiceId, caption: finalCaption })
          : await callOpenAiIrodori({ cfg, text: spokenText, voice: voiceId, caption: finalCaption });
        analysis = analyzeWavBuffer(wavBuffer);
      } catch (err) {
        if (cfg.fallbackToMockOnOffline) {
          const mock = generateMockSpeechWav(spokenText);
          wavBuffer = mock.wav;
          analysis = { durationSec: mock.durationSec, lipCurve: mock.lipCurve };
          mocked = true;
        } else {
          throw useVoicevox
            ? describeTtsFailure(err, voicevoxUrl(cfg.voicevox), timeoutMs, 'voicevox')
            : describeTtsFailure(err, cfg.baseUrl, timeoutMs);
        }
      }
    }

    await fsp.writeFile(filePath, wavBuffer);

    return {
      audioRelPath,
      audioUrl,
      durationSec: analysis.durationSec,
      lipCurve: analysis.lipCurve,
      fingerprint,
      mocked,
      spokenText,
      voiceId,
      caption: finalCaption,
      cached: false,
    };
  }

  async function listVoicevox(override = {}) {
    const config = { ...getConfig().voicevox, ...override };
    return listVoicevoxVoices(config).catch(error => {
      throw describeTtsFailure(error, voicevoxUrl(config), 8000, 'voicevox');
    });
  }

  return {
    listVoicevox,
    getConfig,
    saveConfig,
    getPronunciation,
    savePronunciation,
    getCharacters,
    testConnection,
    synthesizeLine,
  };
}
