// Streaming Deterministic 1080p MP4 Exporter using FFmpeg (NVENC RTX GPU / libx264 fallback)
// + Full Multi-Track Audio Mixing (Voice WAVs + BGM with fade + SFX with precise adelay).

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { layClips } from '../shared/clips.mjs';
import { exportQuality } from '../shared/export-quality.mjs';
import { TRANSITION_SOUND, transitionSounds } from '../shared/transition.mjs';

const execFileAsync = promisify(execFile);
// Inputs of one ffmpeg call. More are mixed in several passes.
const MIX_INPUTS = 40;
const ABANDONED_MS = 120000;
const STUDIO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The ffmpeg filters that cut, level and place one sound. */
export function clipFilter(clip) {
  const chain = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo'];
  if (clip.maxDur) {
    const from = clip.trimSec || 0;
    chain.push(`atrim=${from.toFixed(3)}:${(from + clip.maxDur).toFixed(3)}`, 'asetpts=PTS-STARTPTS');
    if (clip.fade && clip.maxDur > 1.2) {
      chain.push('afade=t=in:st=0:d=0.4', `afade=t=out:st=${Math.max(0, clip.maxDur - 0.6).toFixed(3)}:d=0.6`);
    }
  }
  chain.push(`volume=${clip.volume.toFixed(3)}`);
  if (clip.delayMs > 0) chain.push(`adelay=${clip.delayMs}|${clip.delayMs}`);
  return chain.join(',');
}

// Asking ffmpeg about a file without an output ends with an error; the answer is in the log.
async function hasAudio(ffmpegPath, file) {
  const log = await execFileAsync(ffmpegPath, ['-hide_banner', '-i', file]).then(r => r.stderr, e => String(e?.stderr || ''));
  return /Stream #.*Audio:/.test(log);
}

/** Mixes sounds in groups until they fit into one call, so that none is left out of a long project. */
async function premix(session, clips) {
  if (clips.length <= MIX_INPUTS) return clips;
  const mixed = [];
  for (let i = 0; i < clips.length; i += MIX_INPUTS) {
    const group = clips.slice(i, i + MIX_INPUTS);
    const file = path.join(session.tmpDir, `mix-${clips.length}-${i}.wav`);
    const filters = group.map((clip, k) => `[${k}:a]${clipFilter(clip)}[m${k}]`);
    filters.push(`${group.map((_, k) => `[m${k}]`).join('')}amix=inputs=${group.length}:duration=longest:dropout_transition=0:normalize=0[out]`);
    await execFileAsync(session.ffmpegPath, [
      '-y',
      ...group.flatMap(clip => [...(clip.loop ? ['-stream_loop', '-1'] : []), '-i', clip.file]),
      '-filter_complex', filters.join(';'),
      // Float samples: the sum may be louder than full scale until the limiter of the last pass.
      '-map', '[out]', '-c:a', 'pcm_f32le', file,
    ], { timeout: 900000, maxBuffer: 8 * 1024 * 1024 });
    mixed.push({ file, delayMs: 0, volume: 1, loop: false, maxDur: null });
  }
  return premix(session, mixed);
}

/**
 * Resolve ffmpeg.exe reliably even before a fresh Windows shell picks up updated PATH after winget install.
 */
export async function resolveFfmpegPath(configured = 'ffmpeg') {
  const candidates = [];
  if (configured && configured !== 'ffmpeg') candidates.push(configured);
  candidates.push(path.join(STUDIO_ROOT, 'tools', 'ffmpeg', 'ffmpeg.exe'));
  candidates.push('ffmpeg');

  // Check common WinGet / Scoop / Chocolatey install paths on Windows
  const localAppData = process.env.LOCALAPPDATA || '';
  if (localAppData) {
    const wingetLinks = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe');
    candidates.push(wingetLinks);
    const wingetPkgs = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    try {
      const dirs = await fsp.readdir(wingetPkgs);
      for (const d of dirs) {
        if (!/ffmpeg/i.test(d)) continue;
        const base = path.join(wingetPkgs, d);
        const sub = await fsp.readdir(base).catch(() => []);
        for (const s of sub) {
          const p1 = path.join(base, s, 'bin', 'ffmpeg.exe');
          if (fs.existsSync(p1)) candidates.push(p1);
        }
        const p0 = path.join(base, 'bin', 'ffmpeg.exe');
        if (fs.existsSync(p0)) candidates.push(p0);
      }
    } catch { /* ignore */ }
  }

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['-version'], { timeout: 5000 });
      const firstLine = (stdout || '').split(/\r?\n/)[0] || '';
      return { found: true, path: bin, version: firstLine.trim() };
    } catch { /* try next */ }
  }
  return { found: false, path: '', version: '' };
}

export async function probeNvenc(ffmpegPath) {
  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'], { timeout: 5000 });
    return /\bh264_nvenc\b/.test(stdout || '');
  } catch {
    return false;
  }
}

/**
 * The ffmpeg arguments that turn what the page sends into the silent video. H.264 is
 * only put into a file; pictures are encoded here.
 */
export function videoArgs({ source, fps, width, height, nvenc, quality, output }) {
  const { cq, crf } = exportQuality(quality);
  const tags = ['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
  if (source === 'h264') {
    return ['-y', '-f', 'h264', '-framerate', String(fps), '-i', 'pipe:0', '-c:v', 'copy',
      '-bsf:v', 'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
      '-video_track_timescale', String(fps * 256), '-movflags', '+faststart', output];
  }
  // Colours of a JPEG use another matrix and range than those of an HD video.
  const from = source === 'png' ? '' : ':in_range=full:in_color_matrix=bt601';
  return [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', source === 'png' ? 'png' : 'mjpeg',
    '-framerate', String(fps),
    '-i', 'pipe:0',
    '-vf', `scale=${width}:${height}:flags=lanczos${from}:out_range=tv:out_color_matrix=bt709,format=yuv420p`,
    ...(nvenc
      ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(cq), '-b:v', '0', '-bf', '3', '-spatial-aq', '1', '-rc-lookahead', '20']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf)]),
    ...tags,
    '-movflags', '+faststart',
    output,
  ];
}

export function createExportService({ exportsDir, projectsDir, mediaDir, getTtsConfig }) {
  fs.mkdirSync(exportsDir, { recursive: true });
  const sessions = new Map();

  async function getCapabilities() {
    const cfg = getTtsConfig();
    const info = await resolveFfmpegPath(cfg.ffmpegPath || 'ffmpeg');
    const nvenc = info.found ? await probeNvenc(info.path) : false;
    return { ...info, nvenc };
  }

  async function startSession({ projectId, project, fps = 30, width = 1920, height = 1080, encoder = 'auto', imageFormat = 'mjpeg', quality = 'standard' }) {
    const cap = await getCapabilities();
    if (!cap.found) {
      throw new Error('未检测到 ffmpeg。请确认 ffmpeg 已安装并在系统 PATH 中（或在「设置」里填写 ffmpeg.exe 路径）。');
    }

    // A page that was closed while it exported never says so.
    for (const old of [...sessions.values()]) {
      if (!old.finishing && Date.now() - old.lastFrameAt > ABANDONED_MS) await cancelSession(old.id);
    }

    const id = crypto.randomUUID();
    const tmpDir = path.join(os.tmpdir(), `kws-export-${id}`);
    await fsp.mkdir(tmpDir, { recursive: true });
    const rawVideoPath = path.join(tmpDir, 'video-only.mp4');

    const useNvenc = encoder === 'nvenc' || (encoder === 'auto' && cap.nvenc);
    const args = videoArgs({ source: imageFormat, fps, width, height, nvenc: useNvenc, quality, output: rawVideoPath });

    const proc = spawn(cap.path, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    const stderrChunks = [];
    proc.stderr.on('data', chunk => {
      stderrChunks.push(chunk.toString('utf8'));
      if (stderrChunks.length > 40) stderrChunks.shift();
    });

    const exitPromise = new Promise((resolve, reject) => {
      proc.on('error', reject);
      proc.on('close', code => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg 视频编码退出码 ${code}: ${stderrChunks.join('').slice(-400)}`));
      });
    });
    // Both are reported by the next frame or by the end of the export.
    exitPromise.catch(() => {});
    proc.stdin.on('error', () => {});

    const session = {
      id,
      projectId,
      project,
      fps,
      width,
      height,
      encoder: imageFormat === 'h264' ? 'webcodecs' : useNvenc ? 'h264_nvenc' : 'libx264',
      ffmpegPath: cap.path,
      tmpDir,
      rawVideoPath,
      proc,
      exitPromise,
      framesWritten: 0,
      aborted: false,
      startedAt: Date.now(),
      lastFrameAt: Date.now(),
      finishing: false,
    };
    sessions.set(id, session);
    return { sessionId: id, encoder: session.encoder };
  }

  /** Takes the next piece of the video: one picture, or some frames of H.264. */
  async function writeFrame(sessionId, data, frames = 1) {
    const session = sessions.get(sessionId);
    if (!session || session.aborted) throw new Error('导出会话不存在或已取消');
    const ok = session.proc.stdin.write(data);
    session.framesWritten += frames;
    session.lastFrameAt = Date.now();
    if (!ok) {
      await Promise.race([
        new Promise(resolve => session.proc.stdin.once('drain', resolve)),
        session.exitPromise.then(() => { throw new Error('FFmpeg 提前结束了'); }),
      ]);
    }
    return { framesWritten: session.framesWritten };
  }

  function resolveMediaFile(ref, kind, projectId) {
    if (!ref) return '';
    const clean = String(ref).replace(/^\/+/, '');
    if (clean.startsWith('projects-files/')) {
      const p = path.resolve(projectsDir, ...clean.slice('projects-files/'.length).split('/').map(decodeURIComponent));
      if (fs.existsSync(p)) return p;
    }
    if (clean.startsWith('media/')) {
      const p = path.resolve(mediaDir, ...clean.slice('media/'.length).split('/').map(decodeURIComponent));
      if (fs.existsSync(p)) return p;
    }
    const inProject = path.resolve(projectsDir, projectId, clean);
    if (fs.existsSync(inProject)) return inProject;
    const inKind = path.resolve(mediaDir, kind, clean);
    if (fs.existsSync(inKind)) return inKind;
    return '';
  }

  async function finishSession(sessionId) {
    const session = sessions.get(sessionId);
    if (!session) throw new Error('导出会话不存在');
    session.finishing = true;

    try {
      session.proc.stdin.end();
      await session.exitPromise;

      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const safeName = String(session.projectId || 'kws').replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_');
      const finalFileName = `${safeName}-${stamp}.mp4`;
      const finalPath = path.join(exportsDir, finalFileName);

      // Collect all real audio events (voice WAVs, BGM spans, SFX)
      const beats = session.project?.beats || [];
      const totalDur = Math.max(0.5, Number(session.project?.meta?.totalDuration) || (session.framesWritten / session.fps));
      const audioClips = [];

      // 1. Dialogue voices
      for (const b of beats) {
        const ref = b.voice?.audioRelPath || b.voice?.audioUrl;
        if (!ref) continue;
        const file = resolveMediaFile(ref, 'audio', session.projectId);
        if (!file) continue;
        audioClips.push({
          file,
          delayMs: Math.max(0, Math.round((Number(b.speechStart ?? b.startTime) || 0) * 1000)),
          volume: Number.isFinite(Number(b.voiceVolume ?? 1)) ? Number(b.voiceVolume ?? 1) : 1,
          loop: false,
          maxDur: null,
        });
      }

      // 2. SFX events
      for (const b of beats) {
        for (const sfx of b.sfx || []) {
          const file = resolveMediaFile(sfx.file, 'sfx', session.projectId);
          if (!file) continue;
          audioClips.push({
            file,
            delayMs: Math.max(0, Math.round(((Number(b.startTime) || 0) + (Number(sfx.offsetSec) || 0)) * 1000)),
            volume: Number.isFinite(Number(sfx.volume)) ? Number(sfx.volume) : 0.85,
            loop: false,
            maxDur: null,
          });
        }
      }

      // 3. BGM spans
      let activeBgm = null;
      const flushBgm = endSec => {
        if (!activeBgm) return;
        const dur = Math.max(0.2, endSec - activeBgm.startSec);
        audioClips.push({
          file: activeBgm.file,
          delayMs: Math.max(0, Math.round(activeBgm.startSec * 1000)),
          volume: activeBgm.volume,
          loop: true,
          fade: true,
          maxDur: dur,
        });
        activeBgm = null;
      };
      for (const b of beats) {
        const action = b.bgm?.action || 'keep';
        if (action === 'stop') {
          flushBgm(Number(b.startTime) || 0);
        } else if (action === 'play' && b.bgm?.file) {
          const file = resolveMediaFile(b.bgm.file, 'bgm', session.projectId);
          if (file) {
            if (!activeBgm || activeBgm.file !== file) {
              flushBgm(Number(b.startTime) || 0);
              activeBgm = {
                file,
                startSec: Number(b.startTime) || 0,
                volume: Number.isFinite(Number(b.bgm.volume)) ? Number(b.bgm.volume) : 0.35,
              };
            }
          }
        }
      }
      flushBgm(totalDur);

      // 4. Imported sounds, and the sound of imported videos
      for (const clip of layClips(session.project?.clips, beats)) {
        if (clip.kind !== 'audio' && clip.kind !== 'video') continue;
        const file = resolveMediaFile(clip.src, 'external', session.projectId);
        const volume = Number(clip.volume ?? 1);
        const maxDur = Math.min(clip.length, totalDur - clip.startTime);
        if (!file || !(volume > 0) || maxDur <= 0 || !(await hasAudio(session.ffmpegPath, file))) continue;
        audioClips.push({
          file,
          delayMs: Math.round(clip.startTime * 1000),
          volume,
          loop: false,
          trimSec: Math.max(0, Number(clip.trimSec) || 0),
          maxDur,
        });
      }

      // 5. Transition sound: one input, repeated at every transition
      const soundTimes = transitionSounds(beats);
      const soundFile = path.join(STUDIO_ROOT, 'public', ...TRANSITION_SOUND.url.split('/').filter(Boolean));
      const withSounds = soundTimes.length > 0 && fs.existsSync(soundFile);

      if (audioClips.length === 0 && !withSounds) {
        // Add silent stereo AAC track so Bilibili/players always see valid A+V MP4
        await execFileAsync(session.ffmpegPath, [
          '-y',
          '-i', session.rawVideoPath,
          '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
          '-c:v', 'copy',
          '-c:a', 'aac', '-b:a', '192k',
          '-shortest',
          '-movflags', '+faststart',
          finalPath,
        ], { timeout: 600000 });
      } else {
        const limited = await premix(session, audioClips);
        const muxArgs = ['-y', '-i', session.rawVideoPath];
        const filterParts = [];
        const mixLabels = [];

        limited.forEach((clip, idx) => {
          const inputIndex = idx + 1;
          if (clip.loop) muxArgs.push('-stream_loop', '-1');
          muxArgs.push('-i', clip.file);

          const label = `a${idx}`;
          filterParts.push(`[${inputIndex}:a]${clipFilter(clip)}[${label}]`);
          mixLabels.push(`[${label}]`);
        });

        if (withSounds) {
          muxArgs.push('-i', soundFile);
          const split = soundTimes.map((_, i) => `[s${i}]`).join('');
          filterParts.push(`[${limited.length + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${TRANSITION_SOUND.volume},asplit=${soundTimes.length}${split}`);
          soundTimes.forEach(({ time }, i) => {
            const delayMs = Math.max(0, Math.round(time * 1000));
            filterParts.push(`[s${i}]adelay=${delayMs}|${delayMs}[t${i}]`);
            mixLabels.push(`[t${i}]`);
          });
        }

        filterParts.push(
          `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
        );

        muxArgs.push(
          '-filter_complex', filterParts.join(';'),
          '-map', '0:v:0',
          '-map', '[aout]',
          '-c:v', 'copy',
          '-c:a', 'aac', '-b:a', '256k', '-ar', '48000',
          '-t', totalDur.toFixed(3),
          '-movflags', '+faststart',
          finalPath,
        );

        await execFileAsync(session.ffmpegPath, muxArgs, { timeout: 900000, maxBuffer: 8 * 1024 * 1024 });
      }

      const stat = await fsp.stat(finalPath);
      return {
        fileName: finalFileName,
        filePath: finalPath,
        url: `/exports/${encodeURIComponent(finalFileName)}`,
        sizeBytes: stat.size,
        sizeMB: Math.round((stat.size / 1024 / 1024) * 100) / 100,
        frames: session.framesWritten,
        encoder: session.encoder,
        elapsedSec: Math.round((Date.now() - session.startedAt) / 100) / 10,
      };
    } finally {
      sessions.delete(sessionId);
      await fsp.rm(session.tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function cancelSession(sessionId) {
    const session = sessions.get(sessionId);
    if (!session) return { ok: true };
    session.aborted = true;
    try { session.proc.kill('SIGKILL'); } catch { /* ignore */ }
    sessions.delete(sessionId);
    await fsp.rm(session.tmpDir, { recursive: true, force: true }).catch(() => {});
    return { ok: true };
  }

  return { getCapabilities, startSession, writeFrame, finishSession, cancelSession };
}
