// Native Unity 6 (Direct3D 11) Host Lifecycle & KWS->Unity State Bridge Service.
// Manages native-engine/services/host/host.py + CreatorPlayer.exe inside the workspace
// while keeping KWS Studio's .kws.json schema, Irodori-TTS lip-sync, and 2D overlays intact.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';

const DEFAULT_SCENE_MAP = {
  classroom: 'classroom',
  trainingroom: 'trainingroom',
  courtyard: 'courtyard',
  dormitory: 'dormitory',
  rooftop: 'rooftop',
};

const SHOT_CAMERA_UNITY = {
  wide:     { pos: [0, 1.32, 3.35], rot: [3, 180, 0], fov: 38 },
  medium:   { pos: [0, 1.36, 2.35], rot: [2, 180, 0], fov: 34 },
  bust:     { pos: [0, 1.44, 1.72], rot: [1, 180, 0], fov: 31 },
  close:    { pos: [0, 1.49, 1.28], rot: [0.5, 180, 0], fov: 28 },
  reaction: { pos: [0, 1.46, 1.50], rot: [0.8, 180, 0], fov: 30 },
};

const SEMANTIC_CUE_HINTS = {
  idle: ['stand-idle', 'idle-001', 'idle'],
  talk: ['talk-001', 'talk', 'aisatsu'],
  greet: ['aisatsu', 'ojigi', 'hello', 'talk-001'],
  happy: ['glad', 'happy', 'yorokobu', 'egao', 'koufun'],
  glad: ['glad', 'happy', 'yorokobu', 'koufun'],
  angry: ['angry', 'ikari', 'oko'],
  sad: ['sad', 'kanasii', 'down', 'komaru'],
  cry: ['cry', 'naku', 'sad'],
  surprised: ['odoroku', 'surprise', 'bikkuri'],
  odoroku: ['odoroku', 'surprise'],
  shy: ['tereru', 'shy', 'hazukasii'],
  tereru: ['tereru', 'shy'],
  'tereru-happy': ['tereru', 'glad'],
  think: ['think', 'kangae', 'nayamu'],
  ask: ['ask', 'kubikasige', 'think'],
  yes: ['yes', 'unazuku'],
  no: ['no', 'kubifuri'],
  doya: ['doya', 'kime'],
  koufun: ['koufun', 'glad'],
  yubisasi: ['yubisasi', 'point'],
  watasu: ['watasu'],
  ojigi: ['ojigi'],
  sit: ['sit-001', 'sit'],
  walk: ['walk'],
  running: ['run'],
};

const EFFECT_MAP = {
  'star-eyes': 'eyeMaterial.Sparkle',
  'no-highlight': 'eyeMaterial.NoHighlight',
  'black-lines': 'effect.Gloom',
  'drool': 'effect.Drool',
  'round-eyes': 'effect.RoundEyes',
};

const SLOT_OFFSET_X = {
  left: -0.52,
  center: 0,
  right: 0.52,
};

function sampleFaceChannels(clip, t) {
  if (!clip?.channels?.length) return [];
  const out = [];
  const time = Math.max(0, Number(t) || 0);
  for (const ch of clip.channels) {
    const keys = ch.keys || ch.keyframes || [];
    if (!ch.name || !keys.length) continue;
    let val = Number(keys[0].value ?? keys[0][1] ?? 0);
    if (keys.length >= 2) {
      const k0 = keys[0];
      const t0 = Number(k0.time ?? k0[0] ?? 0);
      if (time <= t0) {
        val = Number(k0.value ?? k0[1] ?? 0);
      } else {
        let found = false;
        for (let i = 1; i < keys.length; i++) {
          const kp = keys[i - 1];
          const kc = keys[i];
          const tp = Number(kp.time ?? kp[0] ?? 0);
          const tc = Number(kc.time ?? kc[0] ?? 0);
          if (time <= tc) {
            const vp = Number(kp.value ?? kp[1] ?? 0);
            const vc = Number(kc.value ?? kc[1] ?? 0);
            const span = Math.max(1e-5, tc - tp);
            const u = (time - tp) / span;
            val = vp + (vc - vp) * u;
            found = true;
            break;
          }
        }
        if (!found) {
          const last = keys[keys.length - 1];
          val = Number(last.value ?? last[1] ?? 0);
        }
      }
    }
    if (val > 0.002) {
      out.push({ name: ch.name, weight: Math.max(0, Math.min(1, val)), time });
    }
  }
  return out.slice(0, 90);
}

export function createUnityHostService({ rootDir }) {
  const nativeRoot = path.join(rootDir, 'native-engine');
  const pythonExe = path.join(rootDir, 'tools', 'python-venv', 'Scripts', 'python.exe');
  const hostScript = path.join(nativeRoot, 'services', 'host', 'host.py');
  const playerExe = path.join(nativeRoot, 'player', 'CreatorPlayer.exe');
  const catalogRoot = path.join(rootDir, 'cache', 'unity-assets', 'runs', 'local-001', 'catalog');
  const libraryDir = path.join(rootDir, 'cache', 'unity-library');

  const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });

  let proc = null;
  let state = 'idle'; // idle | starting | ready | error | stopped
  let errorMsg = '';
  let sessionUrl = '';
  let sessionOrigin = '';
  let sessionToken = '';
  let attachedHwnd = '';
  let startPromise = null;

  // Catalog caches fetched from host.py once ready
  let bodyMotions = [];
  let bodyByName = new Map();
  let bodyById = new Map();
  let faceMotions = [];
  let faceByName = new Map();
  let faceClipCache = new Map();
  let costumes = [];
  let costumeByKey = new Map();
  let availableActors = new Set();
  let availableScenes = new Set();
  let sceneCatalog = [];

  function checkAvailability() {
    return {
      pythonReady: fs.existsSync(pythonExe),
      hostScriptReady: fs.existsSync(hostScript),
      playerBuilt: fs.existsSync(playerExe),
      catalogReady: fs.existsSync(path.join(catalogRoot, 'player-view', 'manifest.json')),
      unityEditorInstalled: fs.existsSync(path.join(rootDir, 'tools', 'unity', '6000.3.24f1', 'Editor', 'Unity.exe')),
    };
  }

  function getStatus() {
    const avail = checkAvailability();
    return {
      state,
      ready: state === 'ready',
      error: errorMsg,
      hwnd: attachedHwnd || null,
      availableActors: [...availableActors],
      availableScenes: [...availableScenes],
      counts: {
        bodyMotions: bodyMotions.length,
        faceMotions: faceMotions.length,
        costumes: costumes.length,
      },
      ...avail,
    };
  }

  function httpJson(method, endpoint, bodyObj = null, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!sessionOrigin || !sessionToken) return reject(new Error('Unity 宿主未就绪'));
      const url = new URL(`/${sessionToken}${endpoint}`, sessionOrigin);
      const payload = bodyObj != null ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
      const headers = {
        Origin: sessionOrigin,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      };
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method,
          headers,
          agent,
          timeout: timeoutMs,
        },
        res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode && res.statusCode >= 400) {
              return reject(new Error(`Unity host HTTP ${res.statusCode}: ${text.slice(0, 300)}`));
            }
            try {
              resolve(JSON.parse(text));
            } catch {
              resolve(text);
            }
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy(new Error('Unity host request timeout'));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function loadHostCatalogs() {
    const [bList, fList, cList] = await Promise.all([
      httpJson('GET', '/film-motions').catch(() => []),
      httpJson('GET', '/face-motions').catch(() => []),
      httpJson('GET', '/costumes').catch(() => []),
    ]);

    bodyMotions = Array.isArray(bList) ? bList : [];
    bodyByName = new Map();
    bodyById = new Map();
    for (const m of bodyMotions) {
      if (m?.name) bodyByName.set(m.name.toLowerCase(), m);
      if (m?.id) bodyById.set(m.id, m);
    }

    faceMotions = Array.isArray(fList) ? fList : [];
    faceByName = new Map();
    for (const f of faceMotions) {
      if (f?.name) faceByName.set(f.name.toLowerCase(), f);
      if (f?.originalName) faceByName.set(f.originalName.toLowerCase(), f);
    }

    costumes = Array.isArray(cList) ? cList.filter(c => c.playerAvailable) : [];
    costumeByKey = new Map();
    for (const c of costumes) {
      const assetId = c.id.startsWith('asset-') ? c.id : `asset-${c.id}`;
      const m = String(c.name || '').match(/^mdl_chr_([a-z0-9]+-[a-z0-9]+-\d+)_body$/i);
      if (m) costumeByKey.set(m[1].toLowerCase(), assetId);
      costumeByKey.set(c.id, assetId);
      costumeByKey.set(assetId, assetId);
    }

    // Load scenes-catalog.json if present
    const sceneCatPath = path.join(catalogRoot, 'player-view', 'scenes-catalog.json');
    if (fs.existsSync(sceneCatPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(sceneCatPath, 'utf8'));
        sceneCatalog = parsed.entries || [];
        for (const s of sceneCatalog) {
          if (s.sceneId) availableScenes.add(s.sceneId);
        }
      } catch { /* ignore */ }
    }
  }

  function parseSessionFromUrl(urlStr) {
    const u = new URL(urlStr);
    const parts = u.pathname.split('/').filter(Boolean);
    sessionUrl = urlStr;
    sessionOrigin = u.origin;
    sessionToken = parts[0] || '';
    const actors = u.searchParams.get('actors') || '';
    availableActors = new Set(['ttmr', ...actors.split(',').filter(Boolean)]);
    const scenes = u.searchParams.get('scenes') || '';
    availableScenes = new Set(scenes.split(',').filter(Boolean));
  }

  async function start({ hwnd = '' } = {}) {
    const avail = checkAvailability();
    if (!avail.pythonReady || !avail.hostScriptReady || !avail.playerBuilt || !avail.catalogReady) {
      state = 'error';
      errorMsg = 'Unity 原生渲染环境尚未就绪（缺少 CreatorPlayer.exe 或资源缓存）';
      return getStatus();
    }

    const nextHwnd = String(hwnd || '').trim();
    if (state === 'ready' && proc && proc.exitCode === null && (!nextHwnd || nextHwnd === attachedHwnd)) {
      return getStatus();
    }
    if (startPromise) return startPromise;

    startPromise = (async () => {
      await stop();
      fs.mkdirSync(libraryDir, { recursive: true });
      state = 'starting';
      errorMsg = '';
      attachedHwnd = nextHwnd;

      const args = [
        '-u',
        hostScript,
        '--player', playerExe,
        '--catalog-root', catalogRoot,
        '--no-browser',
      ];
      if (nextHwnd) args.push('--parent-hwnd', nextHwnd);

      const child = spawn(pythonExe, args, {
        cwd: path.dirname(hostScript),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CREATOR_APP_ROOT: nativeRoot,
          CREATOR_LIBRARY_DIR: libraryDir,
          PYTHONIOENCODING: 'utf-8',
        },
      });
      proc = child;

      let stderrTail = '';
      child.stderr.on('data', chunk => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
      });

      const foundUrl = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Unity Player 启动超时 (90s)')), 90000);
        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', line => {
          const m = line.match(/^Editor:\s+(http:\/\/127\.0\.0\.1:\d+\/[^\s]+)/);
          if (m) {
            clearTimeout(timer);
            resolve(m[1]);
          }
        });
        child.once('error', err => {
          clearTimeout(timer);
          reject(err);
        });
        child.once('exit', code => {
          clearTimeout(timer);
          if (state !== 'ready') {
            reject(new Error(`Unity host 退出 (${code}): ${stderrTail.slice(-500)}`));
          }
        });
      });

      parseSessionFromUrl(foundUrl);
      await loadHostCatalogs();
      state = 'ready';

      child.once('exit', () => {
        if (proc === child) {
          proc = null;
          if (state !== 'stopped') {
            state = 'error';
            errorMsg = stderrTail.trim().split(/\r?\n/).at(-1) || 'Unity Player 已退出';
          }
        }
      });

      return getStatus();
    })()
      .catch(err => {
        state = 'error';
        errorMsg = err?.message || String(err);
        return getStatus();
      })
      .finally(() => {
        startPromise = null;
      });

    return startPromise;
  }

  async function stop() {
    state = 'stopped';
    if (sessionOrigin && sessionToken) {
      await httpJson('POST', '/shutdown', {}, 2000).catch(() => {});
    }
    const old = proc;
    proc = null;
    sessionUrl = '';
    sessionOrigin = '';
    sessionToken = '';
    if (old && old.exitCode === null) {
      old.kill('SIGTERM');
      await new Promise(resolve => {
        const t = setTimeout(() => { try { old.kill('SIGKILL'); } catch {} resolve(); }, 3000);
        old.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
  }

  function resolveBodyMotionId(cue, idolId) {
    const raw = String(cue || 'idle').trim();
    if (!raw || raw === 'idle') return 'idle';
    if (bodyById.has(raw)) return raw;
    const low = raw.toLowerCase();
    if (bodyByName.has(low)) return bodyByName.get(low).id;
    // Try prefix match for exact VMD name without extension
    const stem = low.replace(/\.vmd$/i, '');
    if (bodyByName.has(stem)) return bodyByName.get(stem).id;
    if (['idle', 'angry', 'yes', 'shy'].includes(low)) return low;
    const hints = SEMANTIC_CUE_HINTS[low] || [stem];
    for (const h of hints) {
      const idolHit = bodyMotions.find(m => m.name.toLowerCase().includes(`_${idolId}_`) && m.name.toLowerCase().includes(h));
      if (idolHit) return idolHit.id;
    }
    for (const h of hints) {
      const cmmnHit = bodyMotions.find(m => m.name.toLowerCase().includes('_cmmn_') && m.name.toLowerCase().includes(h));
      if (cmmnHit) return cmmnHit.id;
    }
    return 'idle';
  }

  async function getFaceClip(faceName) {
    const raw = String(faceName || '').trim().toLowerCase().replace(/\.vmd$/i, '');
    if (!raw || raw === 'neutral') return null;
    if (faceClipCache.has(raw)) return faceClipCache.get(raw);
    const meta = faceByName.get(raw) || faceMotions.find(f => String(f.name || '').toLowerCase().includes(raw));
    if (!meta?.id) {
      faceClipCache.set(raw, null);
      return null;
    }
    try {
      const clip = await httpJson('GET', `/face-motion/${encodeURIComponent(meta.id)}`, null, 5000);
      faceClipCache.set(raw, clip);
      return clip;
    } catch {
      faceClipCache.set(raw, null);
      return null;
    }
  }

  function resolveCostumeId(costume, idolId) {
    const raw = String(costume || 'Default').trim();
    if (!raw || raw === 'Default') return '';
    const low = raw.toLowerCase();
    if (costumeByKey.has(low)) return costumeByKey.get(low);
    if (low === 'solo1') {
      const hit = costumes.find(c => c.character === idolId && String(c.name).includes('-cstm-'));
      if (hit) return hit.id;
    }
    return '';
  }

  function resolveSceneId(bg) {
    if (!bg || !bg.value) return { sceneId: 'classroom', sceneImageFile: null };
    if (bg.type === '2d') {
      const val = String(bg.value);
      const stem = path.basename(val).replace(/\.[^.]+$/, '');
      if (stem.startsWith('env_2d_')) return { sceneId: `2d-${stem}`, sceneImageFile: null };
      // Uploaded 2D image
      return { sceneId: '', sceneImageFile: val };
    }
    const raw = String(bg.value).toLowerCase();
    const exact = sceneCatalog.find(s => {
      const src = String(s.source || '').toLowerCase();
      const sid = String(s.sceneId || '').toLowerCase();
      return src === raw || src === `env_3d_adv_${raw}` || sid === raw || sid === `3d-env_3d_adv_${raw}`;
    });
    if (exact) return { sceneId: exact.sceneId, sceneImageFile: null };
    for (const [k, v] of Object.entries(DEFAULT_SCENE_MAP)) {
      if (raw.includes(k) && availableScenes.has(v)) return { sceneId: v, sceneImageFile: null };
    }
    return { sceneId: availableScenes.has('classroom') ? 'classroom' : (availableScenes.values().next().value || 'classroom'), sceneImageFile: null };
  }

  function buildCamera(shot, customCamera, actorCount = 1) {
    const preset = SHOT_CAMERA_UNITY[shot] || SHOT_CAMERA_UNITY.medium;
    if (customCamera && Number.isFinite(Number(customCamera.x))) {
      const z = Math.max(0.8, Math.min(6, Number(customCamera.z) / 7 || preset.pos[2]));
      const y = Math.max(0.8, Math.min(2.2, Number(customCamera.y) / 10.5 || preset.pos[1]));
      return {
        pos: [Number(customCamera.x) / 10, y, z],
        rot: [preset.rot[0], 180, 0],
        fov: Math.max(15, Math.min(90, Number(customCamera.focal ? 46 / customCamera.focal * 34 : preset.fov))),
      };
    }
    const zBoost = actorCount >= 3 ? 0.9 : actorCount === 2 ? 0.45 : 0;
    return { pos: [preset.pos[0], preset.pos[1], preset.pos[2] + zBoost], rot: [...preset.rot], fov: preset.fov };
  }

  async function buildUnityState(payload) {
    const {
      beat = null,
      localTime = 0,
      talkLevel = 0,
      timeSec = 0,
      fps = 60,
      frameIndex = -1,
      overlayPng = '',
      filter = 'none',
    } = payload || {};

    const actors = (beat?.actors || []).filter(a => a && a.kind === '3d' && availableActors.has(a.id));
    const isSplit = beat?.layout === 'split' && (beat?.actors || []).length >= 2;
    const { sceneId } = resolveSceneId(beat?.background);
    const cam = buildCamera(beat?.shot || 'medium', beat?.customCamera, isSplit ? 1 : Math.max(1, actors.length));

    const actorInstances = [];
    const seenIds = new Set();
    const slotInstanceIds = [];
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      const instanceId = seenIds.has(a.id) ? `${a.id}#${i}` : a.id;
      seenIds.add(instanceId);
      slotInstanceIds.push(instanceId);
      const slotX = isSplit ? 0 : (actors.length === 1 ? 0 : (SLOT_OFFSET_X[a.slot] ?? (i === 0 ? -0.52 : 0.52)));
      const motionId = resolveBodyMotionId(a.cue, a.id);
      const faceClip = await getFaceClip(a.face);
      const faceShapes = sampleFaceChannels(faceClip, localTime);

      // Apply Irodori-TTS lip-sync envelope on speaking character
      const isSpeaking = a.id === beat?.speaker && talkLevel > 0.02;
      if (isSpeaking) {
        const existingIdx = faceShapes.findIndex(s => s.name === 'b_mouth.mouth_001');
        if (existingIdx >= 0) faceShapes[existingIdx].weight = Math.max(faceShapes[existingIdx].weight, talkLevel);
        else faceShapes.push({ name: 'b_mouth.mouth_001', weight: Math.max(0, Math.min(1, talkLevel)), time: localTime });
      }

      // Authentic Unity facial effects
      for (const ef of a.effects || []) {
        const mapped = EFFECT_MAP[ef];
        if (mapped) faceShapes.push({ name: mapped, weight: 1, time: localTime });
      }

      actorInstances.push({
        id: instanceId,
        characterId: a.id,
        costumeId: resolveCostumeId(a.costume, a.id),
        position: [slotX + (Number(a.offsetX) || 0) * 0.1, Number(a.offsetY) || 0, Number(a.offsetZ) || 0],
        rotation: [0, Number(a.yaw) || 0, 0],
        scale: [1, 1, 1],
        visible: true,
        motionId,
        idleMotionId: 'idle',
        motionActive: motionId !== 'idle',
        motionLoop: true,
        motionTime: Math.max(0, Number(localTime) || 0),
        idleMotionTime: Math.max(0, Number(timeSec) || 0),
        faceWeight: isSpeaking ? Math.max(0, Math.min(1, talkLevel)) : 0,
        faceShapes,
      });
    }

    const mainTtmr = actorInstances.find(a => a.id === 'ttmr' && !a.costumeId);
    const sceneEffects = [];
    if (filter === 'memory-bw') {
      sceneEffects.push({
        effectVersion: 2,
        effectType: 'memory',
        weight: 1,
        strength: 0.9,
        seed: 0,
        parameters: { tone: 0.85, bloom: 0.15, threshold: 0.9, radius: 1.0 },
      });
    } else if (filter === 'thought-vignette') {
      sceneEffects.push({
        effectVersion: 2,
        effectType: 'thought',
        weight: 1,
        strength: 0.72,
        seed: 0,
        parameters: { radius: 0.52, softness: 0.42, darkness: 0.68 },
      });
    }

    const nodes = [];
    if (isSplit) {
      const leftA = beat.actors[0];
      const rightA = beat.actors[1];
      const leftIdx = actors.indexOf(leftA);
      const rightIdx = actors.indexOf(rightA);
      nodes.push({
        kind: 'splitWorld',
        id: 'world-split',
        leftActorId: leftIdx >= 0 ? slotInstanceIds[leftIdx] : '',
        rightActorId: rightIdx >= 0 ? slotInstanceIds[rightIdx] : '',
        leftCameraPosition: cam.pos,
        leftCameraRotation: cam.rot,
        leftFov: cam.fov,
        rightCameraPosition: cam.pos,
        rightCameraRotation: cam.rot,
        rightFov: cam.fov,
        effects: sceneEffects,
      });
    } else {
      nodes.push({
        kind: 'world',
        id: 'world-main',
        effects: sceneEffects,
      });
    }

    if (overlayPng) {
      nodes.push({
        kind: 'codeUI',
        id: 'kws-overlay',
        png: overlayPng,
      });
    }

    return {
      id: Date.now() & 0x7fffffff,
      kind: 'state',
      hasArrangement: true,
      sceneVisible: Boolean(sceneId),
      sceneId: sceneId || '',
      cameraEnabled: true,
      cameraPosition: cam.pos,
      cameraRotation: cam.rot,
      fov: cam.fov,
      actorPosition: mainTtmr ? mainTtmr.position : [0, 0, 0],
      actorRotation: mainTtmr ? mainTtmr.rotation : [0, 0, 0],
      actorScale: [1, 1, 1],
      motionId: mainTtmr ? mainTtmr.motionId : 'idle',
      idleMotionId: 'idle',
      motionActive: mainTtmr ? mainTtmr.motionActive : false,
      motionLoop: true,
      motionTime: Math.max(0, Number(localTime) || 0),
      idleMotionTime: Math.max(0, Number(timeSec) || 0),
      physicsMode: 'hybrid',
      physicsEnabled: true,
      physicsFrameRate: [24, 25, 30, 60].includes(fps) ? fps : 60,
      physicsFrame: frameIndex >= 0 ? frameIndex : -1,
      actorInstances,
      composition: {
        version: 1,
        time: Math.max(0, Math.min(3600, Number(timeSec) || 0)),
        nodes,
      },
      subtitleText: '',
      subtitleSpeaker: '',
      subtitleStyle: 'box',
    };
  }

  async function setBounds(bounds) {
    if (state !== 'ready') return { ok: false, error: 'Unity 未就绪' };
    return httpJson('POST', '/bounds', bounds, 5000);
  }

  async function sendFrame(payload) {
    if (state !== 'ready') return { ok: false, error: 'Unity 未就绪' };
    const unityState = await buildUnityState(payload);
    return httpJson('POST', '/state', unityState, 10000);
  }

  async function captureFrame(payload, width = 1920, height = 1080) {
    if (state !== 'ready') throw new Error('Unity 未就绪');
    await sendFrame(payload);
    const cap = await httpJson(
      'POST',
      '/capture',
      { id: Date.now() & 0x7fffffff, width, height, fileOnly: true },
      30000
    );
    if (!cap?.ok || !cap?.pngPath) {
      throw new Error(cap?.error || 'Unity 截图捕获失败');
    }
    return fsp.readFile(cap.pngPath);
  }

  return {
    getStatus,
    start,
    stop,
    setBounds,
    sendFrame,
    captureFrame,
    checkAvailability,
  };
}
