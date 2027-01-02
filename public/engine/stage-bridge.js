// Deterministic 3D Stage Bridge for Gakumas KWS Studio.
// Direct zero-blob local resource streaming + single persistent StageRenderer (no BeatPlayerApp / no PostPass)
// + serialized 1-at-a-time incremental LRU actor/scene pool (max 6 actors, max 2 scenes).

import * as THREE from 'three';
import { createSceneDirector, setLivePictureOptions } from './live-portrait.js?v=20270102-editor-polish';
import { BeatScenePool } from './beat-scene-pool.js?v=20270101-fast-gaze';
import { loadResourceLibrary, canonicalResourceKey } from './asset-runtime.js?v=20270102-editor-polish';
import { resourceCatalog } from './dialogue-asset-plan.js?v=20270102-editor-polish';
import { motionAvailability } from './library-client.js?v=20270102-editor-polish';
import { indexMotionFiles, seededRandom } from './core.js?v=20270102-editor-polish';
import { BEAT_PAIRED_CUE_IDS, BEAT_NAMED_FACES, BEAT_FACE_IDS, isBeatMotionFile } from './beat-cues.js?v=20270102-editor-polish';
import { BEAT_SCENE_ASSETS } from './beat-scene-assets.js';
import { BEAT_BACKGROUND_NAMES } from './beat-backgrounds.js';
import { BEAT_BACKGROUND_LABELS } from './beat-background-labels.js';
import { resolveBeatBackgroundAsset } from './beat-background-assets.js';
import { costumeEntryKey, resolveBeatCostume } from './beat-costumes.js';
import { resolveBeatCue } from './beat-protocol.js?v=20270102-editor-polish';
import { BEAT_SPEAKER_NAMES } from './beat-player-core.js?v=20270102-editor-polish';
import { SCENE_IDOLS } from './scene-protocol.js';
import { applyCameraFocal, applyCameraPose, cameraPoseFromObject } from './scene-free-look.js';

const NAME_BY_ID = Object.fromEntries(Object.entries(SCENE_IDOLS).map(([name, id]) => [id, name]));
const IDENTITY_FRAME = Object.freeze({ scale: 1, shiftX: 0, originY: 0.5 });

const MAX_LOADED_ACTORS = 6;
const MAX_LOADED_SCENES = 2;

// Shot framing presets calibrated to Gakumas GLB actor height (~19.5 units, chest ~14.5, head ~16.8)
// matching reference video waist-up / bust / close-up proportions.
const SHOT_CAMERA_PRESETS = Object.freeze({
  wide:     { x: 0, y: 12.6, z: 22.5, yaw: 0, pitch: -0.02, focal: 42 },
  medium:   { x: 0, y: 14.5, z: 16.5, yaw: 0, pitch: -0.015, focal: 46 },
  bust:     { x: 0, y: 15.6, z: 12.6, yaw: 0, pitch: -0.008, focal: 50 },
  close:    { x: 0, y: 16.6, z: 9.8,  yaw: 0, pitch: 0.0,   focal: 54 },
  reaction: { x: 0, y: 15.9, z: 11.4, yaw: 0, pitch: 0.0,   focal: 52 },
});

const SLOT_X = Object.freeze({
  left: -5.4,
  center: 0,
  right: 5.4,
});

// Facial effects that the game itself has
const FACIAL_EFFECT_OPTIONS = Object.freeze([
  { id: 'star-eyes', label: '星星眼 (Star Eyes)' },
  { id: 'no-highlight', label: '无高光眼' },
  { id: 'tears', label: '眼泪' },
  { id: 'black-face', label: '黑脸 (压迫感阴影)' },
  { id: 'black-lines', label: '黑线脸' },
  { id: 'unequal-eyes', label: '不等号眼 (><)' },
]);

/**
 * Lightweight zero-Blob resource resolver: streams directly via /engine/library/file/<key>
 * or frontend URLs without retaining GBs of Blob/ArrayBuffer copies in JS heap.
 */
class DirectLocalResources {
  constructor(library) {
    this.config = library.config;
    this.manifest = library.manifest;
    this.map = library.map;
    this.base = new URL('./', import.meta.url).href;
    this.disposed = false;
    // verifiedModelHash() checks resources.blobs.has(key) before reading manifest.assets[key].hash
    this.blobs = { has: key => Boolean(this.manifest?.assets?.[key]) };
  }

  key(input) {
    return canonicalResourceKey(input, this.config, this.base);
  }

  resolve(input) {
    if (!input) return '';
    if (/^(?:blob:|data:)/.test(String(input))) return String(input);
    const k = this.key(input);
    const row = k ? this.manifest?.assets?.[k] : null;
    if (!row) return String(input);
    if (row.delivery === 'frontend' && row.local) {
      const url = new URL(row.local, this.base);
      if (row.hash) url.searchParams.set('v', row.hash);
      return url.href;
    }
    return new URL(`library/file/${k.split('/').map(encodeURIComponent).join('/')}`, this.base).href;
  }

  fetch(input) {
    return fetch(this.resolve(input));
  }

  manager(THREE_NS, rewrite = value => value) {
    return new THREE_NS.LoadingManager().setURLModifier(value => this.resolve(rewrite(value)));
  }

  report() {}
}

// Fixed 1/60 s steps hair and cloth may take to come to rest after a jump in
// time. They run on the main thread at about 2 ms each per actor, so the
// budget follows how long the frame is looked at: six get most of the way
// without stalling playback or a drag, while a paused or exported frame is the
// final picture. settle() stops early once nothing moves.
const SETTLE_STEPS = Object.freeze({ still: 60, moving: 6 });

// How long a costume that failed to load waits before it is tried again.
const LOAD_RETRY_MS = Object.freeze([5000, 15000, 30000, 60000]);

class KwsStageBridge {
  constructor() {
    this.library = null;
    this.resources = null;
    this.catalog = null;
    this.director = null;
    this.scenePool = null;
    this.fallbackCamera = null;
    this.preloadToken = 0;
    this.loadChain = Promise.resolve();
    this.inFlightPlanSig = '';
    this.inFlightPlanPromise = null;
    this.actorLru = new Map();
    this.sceneLru = new Map();
    this.pendingCastSet = new Set();
    this.pendingSceneSet = new Set();
    this.requestedCast = new Set();
    this.castFailures = new Map();
    this.motionState = new Map();
    this.sceneKey = '';
    this.host = null;
    this.layoutCamera = null;
    this.playing = false;
    this.freeLookEnabled = false;
    this.customCameraOverride = null;
    this.splitBgCanvas = null;
    this.splitBgKey = '';
    this.fastPreview = false;
    this._lookTarget = new THREE.Vector3();
    this.statusListeners = new Set();
    this.readyPromise = this.init();
  }

  suppressAutoCompose() {
    const stage = this.director?.stage;
    if (!stage) return;
    if (!stage._kwsOrigInvalidate) stage._kwsOrigInvalidate = stage.invalidate.bind(stage);
    stage.invalidate = () => {};
    stage.pendingCompose = false;
  }

  async init() {
    try {
      const stageEl = document.getElementById('kwsStage');
      setLivePictureOptions({ aa: 'off', motionBlur: false });
      this.library = await loadResourceLibrary();
      this.resources = new DirectLocalResources(this.library);
      this.catalog = this.buildCatalog(this.library);

      this.director = createSceneDirector(stageEl, {
        sharedStage: true,
        skipPostPass: true,
        textureMaxDimension: 1024,
        shadowMapSize: 1024,
        cameraDistanceFactor: 1.6,
        cameraTargetY: 0.71,
        autoIdleAdditiveOnHold: true,
      });
      this.director.useShotFrame = true;
      this.director.resources = this.resources;

      const stage = this.director.stage;
      if (stage) {
        stage.pauseLoop?.();
        this.suppressAutoCompose();
        stage.setMaxRenderScale?.(1);
        stage.renderer?.setPixelRatio?.(1);
      }

      this.scenePool = new BeatScenePool(stageEl, { stage });
      this.scenePool.resources = this.resources;
      this.fallbackCamera = new THREE.PerspectiveCamera(36, 16 / 9, 0.1, 10000);

      this.emitStatus({ phase: 'idle', message: '3D 渲染引擎已就绪（按需增量模式）' });
    } catch (error) {
      this.emitStatus({ phase: 'error', message: `3D 引擎初始化失败: ${error?.message || error}` });
      throw error;
    }
    return this;
  }

  onStatus(fn) {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  emitStatus(status) {
    for (const fn of this.statusListeners) {
      try { fn(status); } catch { /* ignore listener errors */ }
    }
  }

  buildCatalog(library) {
    const idols = (library.config?.idols || []).map(idol => {
      const costumes = [
        { id: 'Default', name: `默认 (${idol.outfit || 'CASL'})` },
        ...Object.entries(idol.costumes || {})
          .filter(([, meta]) => !meta?.localOnly)
          .map(([cid, meta]) => ({ id: cid, name: meta?.name || cid })),
      ];
      return {
        id: idol.id,
        name: idol.name || NAME_BY_ID[idol.id] || idol.id,
        defaultOutfit: idol.outfit || '',
        costumes,
      };
    });

    const scenes3d = BEAT_SCENE_ASSETS.map(asset => ({
      id: asset.name,
      label: BEAT_BACKGROUND_LABELS?.[asset.name] || asset.label || asset.name.replace(/^env_3d_(adv|home|lesson)_/u, '3D '),
      kind: '3d',
      defaultLayout: asset.defaultLayout || '',
    }));

    const scenes2d = BEAT_BACKGROUND_NAMES.map(name => {
      const stem = name.replace(/\.png$/iu, '');
      return {
        id: stem,
        label: BEAT_BACKGROUND_LABELS?.[stem] || stem.replace(/^env_2d_adv_/u, '2D '),
        kind: '2d',
      };
    });

    const index = new Map(
      Object.entries(library.manifest?.status?.packs || {}).map(([id, pack]) => [id, indexMotionFiles(pack.files)])
    );
    const bucketLabels = new Map((library.map?.buckets || []).map(b => [b.id, b.label || b.id]));
    const familyLabels = new Map(
      (library.map?.buckets || []).flatMap(b => (b.families || []).map(f => [`${b.id}/${f.id}`, f.label || f.id]))
    );
    const motions = [];
    for (const item of resourceCatalog(library.map)) {
      if (!item.label || !motionAvailability(item, index).ready) continue;
      const bucket = item.catalog?.bucket || 'other';
      motions.push({
        label: item.label,
        title: item.title || item.label,
        character: item.character || 'cmmn',
        bucket,
        bucketLabel: bucketLabels.get(bucket) || bucket,
        familyLabel: familyLabels.get(`${bucket}/${item.catalog?.family}`) || '',
        faceOnly: !item.body && Boolean(item.face),
        hasFace: Boolean(item.body && item.face),
        additive: Boolean(item.additive),
      });
    }

    const faces = [
      { id: 'neutral', label: '自然 (neutral)' },
      { id: 'happy', label: '开心 (happy)' },
      { id: 'angry', label: '生气 (angry)' },
      { id: 'sad', label: '难过/困扰 (sad)' },
      { id: 'surprised', label: '惊讶 (surprised)' },
      { id: 'shy', label: '害羞 (shy)' },
      ...Object.entries(BEAT_NAMED_FACES || {}).map(([id, info]) => ({
        id,
        label: info?.label ? `${info.label} (${id})` : id,
        character: info?.character || 'all',
      })),
    ];

    return {
      idols,
      scenes: [...scenes3d, ...scenes2d],
      cues: [...BEAT_PAIRED_CUE_IDS],
      motions,
      faces,
      faceIds: [...BEAT_FACE_IDS],
      effects: [...FACIAL_EFFECT_OPTIONS],
    };
  }

  setFastPreview(enabled) {
    this.fastPreview = Boolean(enabled);
  }

  getFastPreview() {
    return this.fastPreview;
  }

  getCatalog() {
    return this.catalog;
  }

  getCanvas() {
    return this.director?.stage?.canvas || document.querySelector('#kwsStage canvas');
  }

  setStageSize(width, height) {
    const el = document.getElementById('kwsStage');
    if (el) {
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
    }
    this.splitBgKey = '';
    for (const entry of this.director?.allEntries?.() || []) {
      if (entry.player) {
        entry.player.shadowMapSize = 1024;
        entry.player.crowdShadowMap = 1024;
      }
    }
    const stage = this.director?.stage;
    if (stage) {
      stage.setMaxRenderScale?.(1);
      stage.renderer?.setPixelRatio(1);
      stage.syncSize?.();
    }
  }

  resetStageSize() {
    const el = document.getElementById('kwsStage');
    if (el) {
      el.style.width = '100%';
      el.style.height = '100%';
    }
    this.splitBgKey = '';
    for (const entry of this.director?.allEntries?.() || []) {
      if (entry.player) {
        entry.player.shadowMapSize = 1024;
        entry.player.crowdShadowMap = 1024;
      }
    }
    const stage = this.director?.stage;
    if (stage) {
      stage.setMaxRenderScale?.(1);
      stage.renderer?.setPixelRatio(1);
      stage.syncSize?.();
    }
  }

  evictActorsIfNeeded(protectedKeys) {
    const director = this.director;
    if (!director) return;
    while (director.costumeEntries.size >= MAX_LOADED_ACTORS) {
      let oldestKey = null;
      let oldestTime = Infinity;
      for (const [key, entry] of director.costumeEntries) {
        if (protectedKeys.has(key)) continue;
        if (entry?.present || entry?.view?.visible) continue;
        const ts = this.actorLru.get(key) ?? 0;
        if (ts < oldestTime) {
          oldestTime = ts;
          oldestKey = key;
        }
      }
      if (!oldestKey) {
        for (const key of director.costumeEntries.keys()) {
          if (protectedKeys.has(key)) continue;
          const ts = this.actorLru.get(key) ?? 0;
          if (ts < oldestTime) {
            oldestTime = ts;
            oldestKey = key;
          }
        }
      }
      if (!oldestKey) break;

      const entry = director.costumeEntries.get(oldestKey);
      director.costumeEntries.delete(oldestKey);
      this.actorLru.delete(oldestKey);
      this.motionState.delete(oldestKey);

      if (entry) {
        const idolId = entry.view?.idolId;
        entry.present = false;
        entry.view?.hide?.();
        entry.player?.setMergedHost?.(null);
        entry.player?.setStageScene?.(null);
        try { entry.player?.dispose?.(); } catch (e) { console.warn('[KwsStageBridge] actor dispose warn:', e); }
        try { entry.view?.dispose?.(); } catch { /* ignore */ }
        if (idolId && director.entries.get(idolId) === entry) {
          director.entries.delete(idolId);
          for (const [k, other] of director.costumeEntries) {
            if (other?.view?.idolId === idolId) {
              director.entries.set(idolId, other);
              break;
            }
          }
        }
      }
      if (this.host === entry) this.host = null;
    }
    director.stage?.renderer?.renderLists?.dispose?.();
  }

  evictScenesIfNeeded(protectedScenes) {
    const pool = this.scenePool;
    if (!pool) return;
    while (pool.entries.size >= MAX_LOADED_SCENES) {
      let oldestName = null;
      let oldestTime = Infinity;
      for (const name of pool.entries.keys()) {
        if (protectedScenes.has(name)) continue;
        const ts = this.sceneLru.get(name) ?? 0;
        if (ts < oldestTime) {
          oldestTime = ts;
          oldestName = name;
        }
      }
      if (!oldestName) break;
      const old = pool.entries.get(oldestName);
      pool.entries.delete(oldestName);
      this.sceneLru.delete(oldestName);
      if (old?.stage) {
        for (const entry of this.director?.allEntries?.() || []) {
          if (entry.player?.stageScene === old.stage) entry.player.setStageScene?.(null);
        }
        try { old.stage.attachTo(); old.stage.unload(); } catch { /* ignore */ }
      }
      this.sceneKey = '';
      this.splitBgKey = '';
    }
  }

  async ensureActorSingle(idolId, costume = 'Default', protectedKeys = new Set()) {
    const resolved = resolveBeatCostume(costume || 'Default', idolId) || 'Default';
    const ekey = costumeEntryKey(idolId, resolved);
    const existing = this.director?.costumeEntries.get(ekey);
    if (existing?.player?.ready) {
      this.actorLru.set(ekey, Date.now());
      return true;
    }
    const keepSet = new Set(protectedKeys);
    keepSet.add(ekey);
    this.evictActorsIfNeeded(keepSet);

    await this.director.preload([idolId], {
      prewarm: false,
      costumesById: { [idolId]: [resolved] },
      resources: this.resources,
    });
    const entry = this.director.costumeEntries.get(ekey);
    if (entry?.player?.ready) this.castFailures.delete(ekey);
    else await this.handleCastFailure(idolId, resolved, ekey, keepSet);
    if (entry?.player) {
      entry.player.autoIdleAdditiveOnHold = true;
      entry.player.shadowMapSize = 1024;
      entry.player.crowdShadowMap = 1024;
      entry.player.setMergedHost?.(null);
      this.actorLru.set(ekey, Date.now());
    }
    this.suppressAutoCompose();
    return Boolean(entry?.player?.ready);
  }

  async handleCastFailure(idolId, costume, ekey, keepSet) {
    const previous = this.castFailures.get(ekey);
    // A manual attempt (export, project load) between two retries must not push
    // the next one back.
    if (!previous || previous.retryAt <= Date.now()) {
      const count = (previous?.count || 0) + 1;
      const delay = LOAD_RETRY_MS[Math.min(count, LOAD_RETRY_MS.length) - 1];
      const failure = { count, retryAt: Date.now() + delay };
      this.castFailures.set(ekey, failure);
      // A paused preview draws no frames by itself, so ask for the one that retries.
      setTimeout(() => {
        if (this.castFailures.get(ekey) !== failure || !this.requestedCast.has(ekey)) return;
        this.emitStatus({
          phase: 'loading',
          message: `正在重新下载 ${this.castLabel(idolId, costume)}...`,
          readyTick: Date.now(),
        });
      }, delay + 50);
    }
    // Nobody of this idol is on stage yet: the default outfit beats an empty spot.
    if (costume !== 'Default' && !this.standInFor(idolId)) {
      await this.ensureActorSingle(idolId, 'Default', keepSet);
    }
  }

  castLabel(idolId, costume = 'Default') {
    const name = NAME_BY_ID[idolId] || idolId;
    if (costume === 'Default') return name;
    const label = this.catalog?.idols.find(idol => idol.id === idolId)?.costumes.find(item => item.id === costume)?.name;
    return `${name}「${label || costume}」`;
  }

  castFailureMessage(items) {
    const names = items.map(item => this.castLabel(item.idolId, item.costume)).join('、');
    return `${names} 下载失败，稍后自动重试（暂时显示已加载的服装），请检查网络`;
  }

  async ensureSceneSingle(sceneName, protectedScenes = new Set()) {
    const scene = this.resolveScene(sceneName);
    if (scene.kind !== '3d') return true;
    const existing = this.scenePool?.entries.get(scene.name);
    if (existing?.loaded) {
      this.sceneLru.set(scene.name, Date.now());
      return true;
    }
    const keepSet = new Set(protectedScenes);
    keepSet.add(scene.name);
    this.evictScenesIfNeeded(keepSet);

    await this.scenePool.preload([scene.name]);
    this.suppressAutoCompose();
    if (this.scenePool.entries.get(scene.name)?.loaded) {
      this.sceneLru.set(scene.name, Date.now());
    }
    return Boolean(this.scenePool.entries.get(scene.name)?.loaded);
  }

  async prepare(plan) {
    await this.readyPromise;

    const rawCast = Array.isArray(plan?.cast) ? plan.cast : [];
    const castList = [];
    const castKeySet = new Set();
    for (const member of rawCast) {
      if (!member?.idolId || !NAME_BY_ID[member.idolId]) continue;
      const resolved = resolveBeatCostume(member.costume || 'Default', member.idolId) || 'Default';
      const ekey = costumeEntryKey(member.idolId, resolved);
      if (castKeySet.has(ekey)) continue;
      castKeySet.add(ekey);
      castList.push({ idolId: member.idolId, costume: resolved, ekey });
      if (castList.length >= MAX_LOADED_ACTORS) break;
    }

    const sceneList = [];
    const sceneSet = new Set();
    for (const bg of plan?.scenes || []) {
      const s = this.resolveScene(bg);
      if (s.kind !== '3d' || sceneSet.has(s.name)) continue;
      sceneSet.add(s.name);
      sceneList.push(s.name);
      if (sceneList.length >= MAX_LOADED_SCENES) break;
    }

    if (!castList.length && !sceneList.length) {
      this.emitStatus({ phase: 'ready', message: '无 3D 角色需要加载', percent: 100 });
      return true;
    }

    const allCastReady = castList.every(item => this.director?.costumeEntries.get(item.ekey)?.player?.ready);
    const allScenesReady = sceneList.every(name => this.scenePool?.entries.get(name)?.loaded);
    if (allCastReady && allScenesReady) {
      const now = Date.now();
      castList.forEach(item => this.actorLru.set(item.ekey, now));
      sceneList.forEach(name => this.sceneLru.set(name, now));
      this.emitStatus({ phase: 'ready', message: '3D 模型与动作资源已就绪', percent: 100 });
      return true;
    }

    const planSig = JSON.stringify({ c: castList.map(x => x.ekey), s: sceneList });
    if (this.inFlightPlanSig === planSig && this.inFlightPlanPromise) {
      return this.inFlightPlanPromise;
    }

    const token = ++this.preloadToken;
    const total = castList.length + sceneList.length;

    this.inFlightPlanSig = planSig;
    this.loadChain = this.loadChain.catch(() => {}).then(async () => {
      let step = 0;
      let ok = true;
      const failedCast = [];

      try {
        for (const sName of sceneList) {
          if (token !== this.preloadToken) return false;
          step += 1;
          if (!this.scenePool?.entries.get(sName)?.loaded) {
            this.emitStatus({
              phase: 'loading',
              message: `正在按需加载 3D 场景 (${step}/${total})...`,
              percent: Math.round((step / total) * 85),
            });
            const sOk = await this.ensureSceneSingle(sName, sceneSet);
            ok &&= sOk;
            if (sOk) {
              this.emitStatus({
                phase: 'loading',
                message: `场景已就绪 (${step}/${total})`,
                percent: Math.round((step / total) * 85),
                readyTick: Date.now(),
              });
            }
          } else {
            this.sceneLru.set(sName, Date.now());
          }
        }

        for (const item of castList) {
          if (token !== this.preloadToken) return false;
          step += 1;
          if (!this.director?.costumeEntries.get(item.ekey)?.player?.ready) {
            const name = this.castLabel(item.idolId, item.costume);
            this.emitStatus({
              phase: 'loading',
              message: `正在加载角色 (${step}/${total}): ${name}...`,
              percent: Math.round((step / total) * 90),
            });
            const aOk = await this.ensureActorSingle(item.idolId, item.costume, castKeySet);
            ok &&= aOk;
            if (!aOk) failedCast.push(item);
            if (aOk) {
              this.emitStatus({
                phase: 'loading',
                message: `角色已就绪 (${step}/${total}): ${name}`,
                percent: Math.round((step / total) * 92),
                readyTick: Date.now(),
              });
            }
          } else {
            this.actorLru.set(item.ekey, Date.now());
          }
        }

        if (token !== this.preloadToken) return false;
        this.emitStatus({
          phase: ok ? 'ready' : 'error',
          message: ok ? '3D 模型与动作资源已就绪'
            : failedCast.length ? this.castFailureMessage(failedCast)
              : '部分 3D 资源加载失败，请检查网络或本地资源包',
          percent: ok ? 100 : 0,
          ...(ok ? {} : { readyTick: Date.now() }),
        });
        return ok;
      } finally {
        if (this.inFlightPlanSig === planSig) {
          this.inFlightPlanSig = '';
          this.inFlightPlanPromise = null;
        }
      }
    });

    this.inFlightPlanPromise = this.loadChain;
    return this.loadChain;
  }

  triggerBackgroundPrepare(missingCast = [], missingScene = []) {
    const castQueue = [];
    const castKeys = new Set();
    for (const member of missingCast) {
      if (!member?.idolId || !NAME_BY_ID[member.idolId]) continue;
      const resolved = resolveBeatCostume(member.costume || 'Default', member.idolId) || 'Default';
      const ekey = costumeEntryKey(member.idolId, resolved);
      if (this.pendingCastSet.has(ekey) || this.director?.costumeEntries.get(ekey)?.player?.ready) continue;
      if ((this.castFailures.get(ekey)?.retryAt || 0) > Date.now()) continue;
      this.pendingCastSet.add(ekey);
      castKeys.add(ekey);
      castQueue.push({ idolId: member.idolId, costume: resolved, ekey });
    }

    const sceneQueue = [];
    const sceneKeys = new Set();
    for (const bg of missingScene) {
      const s = this.resolveScene(bg);
      if (s.kind !== '3d' || this.pendingSceneSet.has(s.name) || this.scenePool?.entries.get(s.name)?.loaded) continue;
      this.pendingSceneSet.add(s.name);
      sceneKeys.add(s.name);
      sceneQueue.push(s.name);
    }

    if (!castQueue.length && !sceneQueue.length) return;

    this.loadChain = this.loadChain.catch(() => {}).then(async () => {
      const failedCast = [];
      try {
        for (const sName of sceneQueue) {
          if (!this.scenePool?.entries.get(sName)?.loaded) {
            await this.ensureSceneSingle(sName, sceneKeys);
          }
        }
        for (const item of castQueue) {
          if (this.director?.costumeEntries.get(item.ekey)?.player?.ready) continue;
          // Someone flicking through costumes only wants the last one.
          if (!this.requestedCast.has(item.ekey)) continue;
          // prepare() may have tried and failed while this waited its turn.
          if ((this.castFailures.get(item.ekey)?.retryAt || 0) > Date.now()) {
            failedCast.push(item);
            continue;
          }
          this.emitStatus({ phase: 'loading', message: `正在加载 ${this.castLabel(item.idolId, item.costume)}...` });
          if (!await this.ensureActorSingle(item.idolId, item.costume, castKeys)) failedCast.push(item);
        }
        const wanted = failedCast.filter(item => this.requestedCast.has(item.ekey));
        this.emitStatus(wanted.length
          ? { phase: 'error', message: this.castFailureMessage(wanted), percent: 0, readyTick: Date.now() }
          : { phase: 'ready', message: '3D 模型与动作资源已就绪', percent: 100, readyTick: Date.now() });
      } finally {
        for (const k of castKeys) this.pendingCastSet.delete(k);
        for (const s of sceneKeys) this.pendingSceneSet.delete(s);
      }
    });
  }

  applyActorGaze(player, gaze) {
    if (!player?.setAttentionTarget) return;
    if (gaze === 'left') {
      player.setAttentionTarget('custom', { x: -0.45, y: 0 }, 0);
    } else if (gaze === 'right') {
      player.setAttentionTarget('custom', { x: 0.45, y: 0 }, 0);
    } else {
      player.setAttentionTarget('camera', null, 0);
    }
    player.updateAttention?.(0);
  }

  entryFor(idolId, costume = 'Default') {
    const director = this.director;
    if (!director) return null;
    const ekey = costumeEntryKey(idolId, costume || 'Default');
    return director.costumeEntries.get(ekey) || null;
  }

  // Someone already loaded to show in place of a costume that is not: whoever
  // is on stage now, so a costume change never empties the frame.
  standInFor(idolId, used = new Set()) {
    const ready = (this.director?.allEntries() || [])
      .filter(entry => entry.view?.idolId === idolId && entry.player?.ready && !used.has(entry));
    return ready.find(entry => entry.present || entry.view.visible)
      || ready.find(entry => entry.view.costume === 'Default')
      || ready[0]
      || null;
  }

  // The loaded entry that plays each actor of this frame.
  castFrame(actors, deterministic) {
    this.requestedCast = new Set(actors.map(actor => costumeEntryKey(actor.idolId, actor.costume || 'Default')));
    const cast = new Map();
    const used = new Set();
    const waiting = [];
    for (const actor of actors) {
      const entry = this.entryFor(actor.idolId, actor.costume || 'Default');
      if (entry?.player?.ready) {
        cast.set(actor, entry);
        used.add(entry);
      } else {
        waiting.push(actor);
      }
    }
    if (deterministic && waiting.length) {
      const names = waiting.map(actor => this.castLabel(actor.idolId, resolveBeatCostume(actor.costume || 'Default', actor.idolId) || 'Default'));
      throw new Error(`${names.join('、')} 没有加载成功，已停止导出以免视频里缺人或穿错衣服，请检查网络后重试`);
    }
    for (const actor of waiting) {
      const entry = this.standInFor(actor.idolId, used);
      if (!entry) continue;
      cast.set(actor, entry);
      used.add(entry);
    }
    return cast;
  }

  resolveScene(bgId) {
    const raw = String(bgId || '').trim();
    if (!raw) return { name: '', kind: '' };
    const asset = resolveBeatBackgroundAsset(raw);
    if (asset.kind === '3d' && asset.matched) {
      return { name: asset.name, kind: '3d', layout: asset.defaultLayout || '' };
    }
    return { name: '', kind: '' };
  }

  presentSceneDirect(sceneName, hostPlayer, sceneShot, opts = {}) {
    if (!sceneName) {
      if (hostPlayer) hostPlayer.setStageScene?.(null);
      return false;
    }
    const roomEntry = this.scenePool?.entries?.get(sceneName);
    if (!roomEntry?.loaded || !roomEntry.stage) return false;
    const roomStage = roomEntry.stage;
    this.sceneLru.set(sceneName, Date.now());
    if (hostPlayer) {
      hostPlayer.setStageScene(roomStage, sceneShot, 'center', opts);
    } else if (this.fallbackCamera) {
      roomStage.applyBeatLayout(sceneShot, 'center', opts);
      roomStage.attachTo();
      const view = roomStage.cameraView(roomStage.layoutId, null, 1);
      if (view) {
        this.fallbackCamera.position.fromArray(view.position);
        this.fallbackCamera.up.fromArray(view.up);
        this.fallbackCamera.lookAt(this._lookTarget.fromArray(view.target));
        this.fallbackCamera.fov = view.fov;
        this.fallbackCamera.near = view.near;
        this.fallbackCamera.far = view.far;
        roomStage.ensureCameraRange?.(this.fallbackCamera);
        this.fallbackCamera.updateProjectionMatrix();
      }
    }
    return true;
  }

  async getSplitBackground(spec) {
    await this.readyPromise;
    const director = this.director;
    const stage = director?.stage;
    if (!director || !stage?.shared) return null;
    const scene = this.resolveScene(spec?.scene3d);
    if (scene.kind !== '3d') return null;

    if (!this.scenePool?.entries.get(scene.name)?.loaded) {
      await this.prepare({ cast: [], scenes: [scene.name] });
    }
    const roomEntry = this.scenePool?.entries?.get(scene.name);
    const roomStage = roomEntry?.loaded ? roomEntry.stage : null;
    if (!roomStage) return null;

    const requestedShot = spec?.shot || 'bust';
    const sceneShot = requestedShot === 'bust' ? 'reaction' : requestedShot;
    stage.pauseLoop?.();
    this.suppressAutoCompose();
    stage.syncSize?.();
    const w = stage.canvas?.width || 1280;
    const h = stage.canvas?.height || 720;
    const key = `${scene.name}|${sceneShot}|${JSON.stringify(spec?.customCamera || null)}|${w}x${h}`;

    if (this.splitBgKey === key && this.splitBgCanvas && this.splitBgCanvas.width === w && this.splitBgCanvas.height === h) {
      return this.splitBgCanvas;
    }

    for (const entry of director.allEntries()) {
      entry.present = false;
      entry.view?.hide?.();
      entry.player?.setPresentationActive?.(false);
      entry.player?.setMergedHost?.(null);
      entry.player?.setStageScene?.(null);
    }

    const opts = scene.layout ? { layout: scene.layout } : {};
    this.presentSceneDirect(scene.name, null, sceneShot, opts);

    const prevClearAlpha = stage.renderer.getClearAlpha?.() ?? 0;
    stage.renderer.setRenderTarget(null);
    stage.resetCanvasViewport?.();
    stage.renderer.setClearAlpha?.(0);
    stage.renderer.clear(true, true, true);
    stage.renderer.setClearAlpha?.(prevClearAlpha);
    this.drawDirectViewport({
      stage,
      roomStage,
      roomView: null,
      hostEntry: null,
      guestEntries: [],
      cameraPose: spec?.customCamera || null,
      focal: spec?.customCamera?.focal || null,
      defaultFov: null,
      viewport: { x: 0, y: 0, w, h },
      enableShadowAndOutline: true,
    });

    const srcCanvas = this.getCanvas();
    if (!srcCanvas || srcCanvas.width <= 0 || srcCanvas.height <= 0) return null;

    if (!this.splitBgCanvas) this.splitBgCanvas = document.createElement('canvas');
    if (this.splitBgCanvas.width !== srcCanvas.width || this.splitBgCanvas.height !== srcCanvas.height) {
      this.splitBgCanvas.width = srcCanvas.width;
      this.splitBgCanvas.height = srcCanvas.height;
    }
    const bgCtx = this.splitBgCanvas.getContext('2d');
    bgCtx.clearRect(0, 0, this.splitBgCanvas.width, this.splitBgCanvas.height);
    bgCtx.drawImage(srcCanvas, 0, 0);
    this.splitBgKey = key;

    roomStage.attachTo?.();
    this.sceneKey = '||';
    this.host = null;
    this.layoutCamera = null;

    return this.splitBgCanvas;
  }

  async renderFrame(spec) {
    await this.readyPromise;
    const director = this.director;
    if (!director) return null;

    const actors = Array.isArray(spec?.actors) ? spec.actors.filter(a => a && NAME_BY_ID[a.idolId]) : [];
    const scene = this.resolveScene(spec?.scene3d);
    const deterministic = Boolean(spec.deterministic);

    const missingCast = [];
    for (const actor of actors) {
      const entry = this.entryFor(actor.idolId, actor.costume || 'Default');
      if (!entry?.player?.ready) {
        missingCast.push({ idolId: actor.idolId, costume: actor.costume || 'Default' });
      }
    }
    const missingScene = scene.kind === '3d' && !this.scenePool?.entries.get(scene.name)?.loaded ? [scene.name] : [];
    if (missingCast.length || missingScene.length) {
      if (deterministic) await this.prepare({ cast: missingCast, scenes: missingScene });
      else this.triggerBackgroundPrepare(missingCast, missingScene);
    }

    const activeEntries = this.castFrame(actors, deterministic);
    const now = Date.now();
    for (const entry of activeEntries.values()) {
      this.actorLru.set(costumeEntryKey(entry.view.idolId, entry.view.costume), now);
    }

    const activeSet = new Set(activeEntries.values());
    for (const entry of director.allEntries()) {
      if (activeSet.has(entry)) continue;
      if (entry.present || entry.view?.visible) {
        entry.present = false;
        entry.view?.hide?.();
        entry.player?.setPresentationActive?.(false);
        entry.player?.setMergedHost?.(null);
        entry.player?.setTalkLevel?.(0, { active: false });
        entry.player?.setStageScene?.(null);
      } else {
        entry.player?.setMergedHost?.(null);
      }
    }

    const visiblePairs = [];
    const count = actors.length;
    const playing = Boolean(spec.playing);
    const seek = Boolean(spec.seek);
    const scrubbing = Boolean(spec.scrubbing);
    const deltaSec = Number(spec.deltaSec) || 0;
    const fps = Number(spec.fps) || 60;
    const pausedPreview = !playing && !deterministic && !scrubbing;

    if (director.stage) {
      director.stage.pauseLoop?.();
      this.suppressAutoCompose();
    }

    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i];
      const entry = activeEntries.get(actor);
      if (!entry) continue;
      const player = entry.player;

      if (!entry.present || !entry.view?.visible) {
        entry.present = true;
        entry.view.show(true);
        player.setPresentationActive?.(true);
      }
      if (player.paused) player.resume();
      director.stage?.pauseLoop?.();
      player.setShotFrame?.(IDENTITY_FRAME);

      let defaultX = 0;
      if (count >= 2) {
        if (actor.slot === 'left') defaultX = SLOT_X.left;
        else if (actor.slot === 'right') defaultX = SLOT_X.right;
        else if (count === 2) defaultX = i === 0 ? -4.8 : 4.8;
        else defaultX = (i - 1) * 6.4;
      }

      const pose = {
        x: defaultX + (Number(actor.offsetX) || 0),
        y: Number(actor.offsetY) || 0,
        z: Number(actor.offsetZ) || 0,
        yaw: Number(actor.yaw) || 0,
      };
      if (player.model) player.setActorPose(pose);
      this.applyActorGaze(player, actor.gaze);

      const talkLevel = Math.max(0, Math.min(1, Number(actor.talkLevel) || 0));
      if (player.setTalkLevel) {
        if (talkLevel > 0.015) {
          player.setTalkLevel(talkLevel, { active: true, isTalk: true, profileHint: actor.face || '' });
        } else {
          player.setTalkLevel(0, { active: false });
        }
      }

      await this.applyActorMotion(actor, entry, {
        seek,
        pausedPreview,
        playing,
        deterministic,
        deltaSec,
        fps,
        scrubbing,
        isBackground: count >= 2 && talkLevel <= 0.015,
      });

      const effects = Array.isArray(actor.effects) ? actor.effects : [];
      const effectSig = effects.join('|');
      if (entry._lastEffectSig !== effectSig && player.facialEffects?.setState) {
        entry._lastEffectSig = effectSig;
        const valSet = new Set(effects);
        await player.facialEffects.setState({
          starEyes: valSet.has('star-eyes'),
          noHighlight: valSet.has('no-highlight'),
          tears: valSet.has('tears') ? 'basic' : 'off',
          blackFace: valSet.has('black-face'),
          blackLines: valSet.has('black-lines'),
          futougou: valSet.has('unequal-eyes') || valSet.has('futougou'),
        }).catch(() => {});
      }

      visiblePairs.push({ actor, entry });
    }

    const host = visiblePairs[0]?.entry || null;
    const requestedShot = spec?.shot || 'medium';
    const sceneShot = requestedShot === 'bust' ? 'reaction' : requestedShot;
    const nextSceneKey = scene.kind === '3d' ? `${scene.name}|${sceneShot}|${host?.view?.idolId || ''}` : '||';
    let sceneReady = scene.kind !== '3d';

    if (scene.kind === '3d' && visiblePairs.length >= 2 && host?.player) {
      host.player.setMergedHost?.(null);
      for (const p of visiblePairs) {
        if (p.entry !== host) p.entry.player.setMergedHost?.(host.player);
      }
    } else {
      for (const p of visiblePairs) {
        p.entry.player.setMergedHost?.(null);
      }
    }

    if (nextSceneKey !== this.sceneKey) {
      for (const entry of director.allEntries()) {
        if (entry.player && entry !== host) entry.player.setStageScene?.(null);
      }
      if (scene.kind === '3d') {
        const opts = scene.layout ? { layout: scene.layout } : {};
        sceneReady = this.presentSceneDirect(scene.name, host?.player || null, sceneShot, opts);
        if (sceneReady) {
          this.sceneKey = nextSceneKey;
          this.host = host;
        }
      } else {
        if (host?.player) host.player.setStageScene?.(null);
        this.sceneKey = nextSceneKey;
        this.host = host;
      }
      this.layoutCamera = null;
      const cam = host?.player?.camera || this.fallbackCamera;
      if (cam && scene.kind === '3d' && sceneReady) {
        this.layoutCamera = { pose: cameraPoseFromObject(cam), fov: cam.fov };
      }
    } else if (scene.kind === '3d') {
      sceneReady = Boolean(this.scenePool?.entries?.get(scene.name)?.loaded);
      if (sceneReady) this.sceneLru.set(scene.name, now);
    }

    if (visiblePairs.length === 0 && (!sceneReady || scene.kind !== '3d')) {
      return null;
    }

    const shotPreset = SHOT_CAMERA_PRESETS[requestedShot] || SHOT_CAMERA_PRESETS.medium;
    let cameraPose = this.customCameraOverride?.pose || spec?.customCamera || null;
    let focal = this.customCameraOverride?.focal || spec?.customCamera?.focal || null;

    if (!cameraPose) {
      if (scene.kind === '3d' && this.layoutCamera?.pose) {
        cameraPose = { ...this.layoutCamera.pose };
        if (count >= 2) {
          cameraPose.z += count >= 3 ? 6.5 : 3.5;
        }
        focal = focal || null;
      } else {
        const zBoost = count >= 3 ? 8.5 : count === 2 ? 4.8 : 0;
        const yAdj = count >= 2 ? -0.45 : 0;
        cameraPose = {
          x: shotPreset.x,
          y: shotPreset.y + yAdj,
          z: shotPreset.z + zBoost,
          yaw: shotPreset.yaw,
          pitch: shotPreset.pitch,
        };
        focal = shotPreset.focal;
      }
    }

    const cameras = visiblePairs.map(p => p.entry.player?.camera).filter(Boolean);
    if (this.fallbackCamera && !host) cameras.push(this.fallbackCamera);
    for (const camera of cameras) {
      if (cameraPose) applyCameraPose(camera, cameraPose);
      if (focal) applyCameraFocal(camera, focal);
      else if (this.layoutCamera?.fov) {
        camera.fov = this.layoutCamera.fov;
        camera.updateProjectionMatrix();
      }
      if (host?.player?.stageScene?.ensureCameraRange) {
        host.player.stageScene.ensureCameraRange(camera);
      }
    }

    if (host) host.view.setOrder?.(1);
    const others = visiblePairs.filter(p => p.entry !== host);
    others.forEach((p, idx) => p.entry.view.setOrder?.(idx + 2));

    const stage = director.stage;
    if (stage?.shared) {
      if (!stage.canvas?.width || !stage.canvas?.height) {
        stage.syncSize?.();
      }
      stage.pauseLoop?.();
      this.suppressAutoCompose();
      const roomEntry = scene.kind === '3d' ? this.scenePool?.entries?.get(scene.name) : null;
      const roomStage = roomEntry?.loaded ? roomEntry.stage : null;
      const prevClearAlpha = stage.renderer.getClearAlpha?.() ?? 0;
      stage.renderer.setRenderTarget(null);
      stage.resetCanvasViewport();
      stage.renderer.setClearAlpha?.(0);
      stage.renderer.clear(true, true, true);
      stage.renderer.setClearAlpha?.(prevClearAlpha);
      this.drawDirectViewport({
        stage,
        roomStage,
        roomView: null,
        hostEntry: host,
        guestEntries: others.map(p => p.entry),
        cameraPose,
        focal,
        defaultFov: this.layoutCamera?.fov || null,
        viewport: { x: 0, y: 0, w: stage.canvas.width, h: stage.canvas.height },
        enableShadowAndOutline: true,
      });
    } else {
      for (const { entry } of visiblePairs) entry.player.renderFrame?.();
    }

    const canvas = this.getCanvas();
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return null;
    return canvas;
  }

  drawDirectViewport({
    stage,
    roomStage = null,
    roomView = null,
    hostEntry = null,
    guestEntries = [],
    cameraPose = null,
    focal = null,
    defaultFov = null,
    viewport,
    enableShadowAndOutline = true,
  }) {
    const renderer = stage.renderer;
    if (!renderer || !viewport || viewport.w <= 0 || viewport.h <= 0) return;
    const useShadowAndOutline = enableShadowAndOutline !== false;
    const prevShadowEnabled = renderer.shadowMap.enabled;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevOutline = stage.outlineEffect ? stage.outlineEffect.enabled : false;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = useShadowAndOutline;
    if (stage.outlineEffect) stage.outlineEffect.enabled = useShadowAndOutline;

    const camera = hostEntry?.player?.camera || this.fallbackCamera;
    if (!camera) {
      renderer.shadowMap.enabled = prevShadowEnabled;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      if (stage.outlineEffect) stage.outlineEffect.enabled = prevOutline;
      return;
    }

    const prevAspect = camera.aspect;
    const restoreFaces = [hostEntry, ...guestEntries].map(entry => entry?.player?.facialEffects?.applyDrawMorphs?.());
    try {
      if (roomView) {
        camera.position.fromArray(roomView.position);
        camera.up.fromArray(roomView.up);
        camera.lookAt(this._lookTarget.fromArray(roomView.target));
        camera.fov = roomView.fov;
        camera.near = roomView.near;
        camera.far = roomView.far;
      } else {
        camera.up.set(0, 1, 0);
      }
      if (cameraPose) applyCameraPose(camera, cameraPose);
      if (focal) applyCameraFocal(camera, focal);
      else if (defaultFov) camera.fov = defaultFov;
      camera.aspect = viewport.w / Math.max(1, viewport.h);
      if (roomStage?.ensureCameraRange) roomStage.ensureCameraRange(camera);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);

      renderer.setRenderTarget(null);
      renderer.setViewport(viewport.x, viewport.y, viewport.w, viewport.h);
      renderer.setScissor(viewport.x, viewport.y, viewport.w, viewport.h);
      renderer.setScissorTest(true);

      if (!hostEntry?.player) {
        if (roomStage) {
          const prevDefer = roomStage.shared?.gkDeferGrade ? roomStage.shared.gkDeferGrade.value : 0;
          if (roomStage.shared?.gkDeferGrade) roomStage.shared.gkDeferGrade.value = 0;
          roomStage.attachTo();
          try {
            renderer.render(roomStage.scene, camera);
          } finally {
            if (roomStage.shared?.gkDeferGrade) roomStage.shared.gkDeferGrade.value = prevDefer;
          }
        }
        return;
      }

      const hostPlayer = hostEntry.player;
      const prevHostStage = hostPlayer.stageScene;
      const prevHostShadow = hostPlayer.gakumasPasses.characterShadow;
      const prevDefer = roomStage?.shared?.gkDeferGrade ? roomStage.shared.gkDeferGrade.value : 0;
      const guestPrevShadows = guestEntries.map(g => ({
        player: g.player,
        shadow: g.player.gakumasPasses.characterShadow,
      }));

      try {
        if (roomStage) {
          if (roomStage.shared?.gkDeferGrade) roomStage.shared.gkDeferGrade.value = 0;
          roomStage.attachTo(hostPlayer.scene);
          hostPlayer.stageScene = roomStage;
        }
        hostPlayer.gakumasPasses.characterShadow = useShadowAndOutline;
        for (const g of guestEntries) {
          g.player.gakumasPasses.characterShadow = useShadowAndOutline;
          if (roomStage) g.player.setMergedHost?.(hostPlayer);
        }
        hostPlayer.updateGakumasUniforms?.();
        const merged = hostPlayer.beginMergedGuests?.();
        try {
          hostPlayer.withMergedGuestCover(() =>
            hostPlayer.hairCoverStage.renderFrame(
              renderer,
              stage.outlineEffect,
              hostPlayer.scene,
              camera,
              hostPlayer.gakumasPasses?.hairCover,
            )
          );
        } finally {
          hostPlayer.endMergedGuests?.(merged);
        }
        if (!roomStage && guestEntries.length > 0) {
          for (const g of guestEntries) {
            const gPlayer = g.player;
            if (!gPlayer?.scene || !gPlayer.camera || !gPlayer.hairCoverStage) continue;
            const gCam = gPlayer.camera;
            gCam.position.copy(camera.position);
            gCam.quaternion.copy(camera.quaternion);
            gCam.up.copy(camera.up);
            gCam.fov = camera.fov;
            gCam.near = camera.near;
            gCam.far = camera.far;
            gCam.aspect = camera.aspect;
            gCam.updateProjectionMatrix();
            gCam.updateMatrixWorld(true);
            gPlayer.setMergedHost?.(null);
            gPlayer.shadowMapSlot = 0;
            gPlayer.updateGakumasUniforms?.();
            renderer.clear(false, false, true);
            gPlayer.hairCoverStage.renderFrame(
              renderer,
              stage.outlineEffect,
              gPlayer.scene,
              gCam,
              gPlayer.gakumasPasses?.hairCover,
            );
          }
        }
      } finally {
        hostPlayer.gakumasPasses.characterShadow = prevHostShadow;
        for (const item of guestPrevShadows) {
          item.player.gakumasPasses.characterShadow = item.shadow;
        }
        if (roomStage?.shared?.gkDeferGrade) roomStage.shared.gkDeferGrade.value = prevDefer;
        if (roomStage && prevHostStage !== roomStage) {
          hostPlayer.stageScene = prevHostStage;
          if (prevHostStage) prevHostStage.attachTo(hostPlayer.scene);
          else roomStage.attachTo();
        }
      }
    } finally {
      for (const restore of restoreFaces) restore?.();
      camera.aspect = prevAspect;
      camera.updateProjectionMatrix();
      renderer.shadowMap.enabled = prevShadowEnabled;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      if (stage.outlineEffect) stage.outlineEffect.enabled = prevOutline;
      renderer.setScissorTest(false);
      stage.resetCanvasViewport?.();
    }
  }

  async renderSplitFrame(spec) {
    await this.readyPromise;
    const director = this.director;
    const stage = director?.stage;
    if (!director || !stage?.shared) return null;

    stage.pauseLoop?.();
    this.suppressAutoCompose();
    stage.syncSize?.();
    const cw = stage.canvas?.width || 0;
    const ch = stage.canvas?.height || 0;
    if (cw <= 0 || ch <= 0) return null;

    if (this.sceneKey) {
      for (const entry of director.allEntries()) entry.player?.setStageScene?.(null);
      this.sceneKey = '';
      this.host = null;
      this.layoutCamera = null;
    }

    const halvesSpec = Array.isArray(spec?.halves) ? spec.halves.slice(0, 2) : [null, null];
    const scene = this.resolveScene(spec?.scene3d);
    const deterministic = Boolean(spec?.deterministic);

    const missingCast = halvesSpec
      .filter(a => a && NAME_BY_ID[a.idolId] && !this.entryFor(a.idolId, a.costume || 'Default')?.player?.ready)
      .map(a => ({ idolId: a.idolId, costume: a.costume || 'Default' }));
    const missingScene = scene.kind === '3d' && !this.scenePool?.entries.get(scene.name)?.loaded ? [scene.name] : [];
    if (missingCast.length || missingScene.length) {
      if (deterministic) await this.prepare({ cast: missingCast, scenes: missingScene });
      else this.triggerBackgroundPrepare(missingCast, missingScene);
    }

    const halfEntries = [null, null];
    const activeSet = new Set();
    const now = Date.now();
    const cast = this.castFrame(halvesSpec.filter(actor => actor && NAME_BY_ID[actor.idolId]), deterministic);

    for (let i = 0; i < 2; i++) {
      const actor = halvesSpec[i];
      const entry = cast.get(actor);
      if (!entry) continue;
      halfEntries[i] = { actor, entry };
      activeSet.add(entry);
      this.actorLru.set(costumeEntryKey(entry.view.idolId, entry.view.costume), now);
    }

    for (const entry of director.allEntries()) {
      entry.player?.setMergedHost?.(null);
      if (activeSet.has(entry)) continue;
      if (entry.present || entry.view?.visible) {
        entry.present = false;
        entry.view?.hide?.();
        entry.player?.setPresentationActive?.(false);
        entry.player?.setTalkLevel?.(0, { active: false });
        entry.player?.setStageScene?.(null);
      }
    }

    const playing = Boolean(spec?.playing);
    const seek = Boolean(spec?.seek);
    const scrubbing = Boolean(spec?.scrubbing);
    const deltaSec = Number(spec?.deltaSec) || 0;
    const fps = Number(spec?.fps) || 60;
    const pausedPreview = !playing && !scrubbing && !deterministic;

    for (let i = 0; i < 2; i++) {
      const item = halfEntries[i];
      if (!item) continue;
      const { actor, entry } = item;
      const player = entry.player;

      if (!entry.present || !entry.view?.visible) {
        entry.present = true;
        entry.view.show(true);
        player.setPresentationActive?.(true);
      }
      if (player.paused) player.resume();
      director.stage?.pauseLoop?.();
      player.setShotFrame?.(IDENTITY_FRAME);
      player.setMergedHost?.(null);
      player.setStageScene?.(null);

      const pose = {
        x: Number(actor.offsetX) || 0,
        y: Number(actor.offsetY) || 0,
        z: Number(actor.offsetZ) || 0,
        yaw: Number(actor.yaw) || 0,
      };
      if (player.model) player.setActorPose(pose);
      this.applyActorGaze(player, actor.gaze);

      const talkLevel = Math.max(0, Math.min(1, Number(actor.talkLevel) || 0));
      if (player.setTalkLevel) {
        if (talkLevel > 0.015) {
          player.setTalkLevel(talkLevel, { active: true, isTalk: true, profileHint: actor.face || '' });
        } else {
          player.setTalkLevel(0, { active: false });
        }
      }

      await this.applyActorMotion(actor, entry, {
        seek,
        pausedPreview,
        playing,
        deterministic,
        deltaSec,
        fps,
        scrubbing,
        isBackground: talkLevel <= 0.015,
      });

      const effects = Array.isArray(actor.effects) ? actor.effects : [];
      const effectSig = effects.join('|');
      if (entry._lastEffectSig !== effectSig && player.facialEffects?.setState) {
        entry._lastEffectSig = effectSig;
        const valSet = new Set(effects);
        await player.facialEffects.setState({
          starEyes: valSet.has('star-eyes'),
          noHighlight: valSet.has('no-highlight'),
          tears: valSet.has('tears') ? 'basic' : 'off',
          blackFace: valSet.has('black-face'),
          blackLines: valSet.has('black-lines'),
          futougou: valSet.has('unequal-eyes') || valSet.has('futougou'),
        }).catch(() => {});
      }
    }

    const requestedShot = spec?.shot || 'bust';
    const sceneShot = requestedShot === 'bust' ? 'reaction' : requestedShot;
    const roomEntry = scene.kind === '3d' ? this.scenePool?.entries?.get(scene.name) : null;
    const roomStage = roomEntry?.loaded ? roomEntry.stage : null;
    if (scene.kind === '3d' && !roomStage) return null;

    let roomView = null;
    if (roomStage) {
      this.sceneLru.set(scene.name, now);
      roomStage.applyBeatLayout(sceneShot, 'center', scene.layout ? { layout: scene.layout } : {});
      roomView = roomStage.cameraView(roomStage.layoutId, null, 1);
    }

    const shotPreset = SHOT_CAMERA_PRESETS[requestedShot] || SHOT_CAMERA_PRESETS.bust;
    const cameraPose = this.customCameraOverride?.pose || spec?.customCamera || (roomView ? null : {
      x: shotPreset.x,
      y: shotPreset.y,
      z: shotPreset.z,
      yaw: shotPreset.yaw,
      pitch: shotPreset.pitch,
    });
    const focal = this.customCameraOverride?.focal || spec?.customCamera?.focal || (roomView ? null : shotPreset.focal);

    const prevClearAlpha = stage.renderer.getClearAlpha?.() ?? 0;
    stage.renderer.setRenderTarget(null);
    stage.resetCanvasViewport();
    stage.renderer.setClearAlpha?.(0);
    stage.renderer.clear(true, true, true);
    stage.renderer.setClearAlpha?.(prevClearAlpha);

    const leftW = Math.floor(cw * (958 / 1920));
    const rightX = Math.ceil(cw * (962 / 1920));
    const viewports = [
      { x: 0, y: 0, w: leftW, h: ch },
      { x: rightX, y: 0, w: cw - rightX, h: ch },
    ];
    const enableShadowAndOutline = true;

    for (let i = 0; i < 2; i++) {
      const halfEntry = halfEntries[i]?.entry || null;
      if (!halfEntry && !roomStage) continue;
      this.drawDirectViewport({
        stage,
        roomStage,
        roomView,
        hostEntry: halfEntry,
        guestEntries: [],
        cameraPose,
        focal,
        defaultFov: roomView?.fov || null,
        viewport: viewports[i],
        enableShadowAndOutline,
      });
    }

    return stage.canvas;
  }

  async applyActorMotion(actor, entry, { seek = false, pausedPreview = false, playing = false, deterministic = false, deltaSec = 0, fps = 60, scrubbing = false, isBackground = false } = {}) {
    const player = entry.player;
    const settleSteps = scrubbing || playing ? SETTLE_STEPS.moving : SETTLE_STEPS.still;
    // Keyed by who actually plays it, which may be a stand-in costume.
    const key = costumeEntryKey(entry.view.idolId, entry.view.costume);
    const cueName = actor.cue || 'idle';
    const faceName = actor.face || 'neutral';
    const clipSig = `${actor.beatId || ''}|${cueName}|${faceName}`;
    const localTime = Math.max(0, Number(actor.localTime) || 0);

    let state = this.motionState.get(key);
    if (!state) {
      state = { clipSig: '', token: 0, lastLocalTime: null, wasPausedPreview: false, settled: null };
      this.motionState.set(key, state);
    }

    if (state.clipSig !== clipSig) {
      state.clipSig = clipSig;
      state.settled = null;
      const token = ++state.token;
      const speakerName = BEAT_SPEAKER_NAMES[actor.idolId] || NAME_BY_ID[actor.idolId] || actor.idolId;
      const resolvedCue = resolveBeatCue(cueName, faceName);
      const cueSpec = `${speakerName}(${resolvedCue})`;
      try {
        // An exported clip this actor cannot play falls back to idle. krnh and
        // nasr have no idle of their own: as in dialogue-asset-plan.js, they hold
        // the neutral talking pose rather than the bind pose.
        const cues = [resolvedCue];
        if (isBeatMotionFile(cueName)) cues.push(resolveBeatCue('idle', 'neutral'));
        cues.push(resolveBeatCue('talk', 'neutral'));
        // One action stands for several clips. Which one plays depends on the line,
        // the actor and the action only: never on the face, the layout or chance.
        const line = String(actor.beatId || '').replace(/-(?:left|center|right)$/, '');
        for (const cue of cues) {
          const played = await player.playSpeakerCue(`${speakerName}(${cue})`, {
            firstFrame: true,
            random: seededRandom(`${line}|${actor.idolId}|${cueName}`),
            isCurrent: () => token === state.token,
          });
          if (token !== state.token) return;
          if (!played) continue;
          this.seekPlayerMotion(player, localTime, { pausedPreview, settleSteps, state });
          state.wasPausedPreview = Boolean(pausedPreview && localTime < 0.08);
          break;
        }
        state.lastLocalTime = localTime;
      } catch (error) {
        console.warn('[KwsStageBridge] motion cue failed:', cueSpec, error);
      }
      return;
    }

    if (playing && !seek && !deterministic) {
      if (state.wasPausedPreview) {
        state.wasPausedPreview = false;
        this.seekPlayerMotion(player, localTime, { pausedPreview: false, settleSteps, state });
      }
      const dt = Math.min(0.05, Math.max(0.001, deltaSec || (1 / 60)));
      const mixer = player.animationMixer;
      if (mixer) mixer.timeScale = 1;
      state.settled = null;
      player.updateFrame?.(dt, { background: Boolean(isBackground) });
      state.lastLocalTime = localTime;
      return;
    }

    if (deterministic) {
      state.wasPausedPreview = false;
      if (state.lastLocalTime != null && localTime > state.lastLocalTime && (localTime - state.lastLocalTime) <= 0.1) {
        const dt = localTime - state.lastLocalTime;
        const mixer = player.animationMixer;
        if (mixer) mixer.timeScale = 1;
        state.settled = null;
        player.updateFrame?.(dt, { syncPhysics: true });
      } else {
        this.seekPlayerMotion(player, localTime, { pausedPreview: false, settleSteps, state });
        player.updateTalkingMorph?.(1 / (fps || 60));
        player.facialEffects?.update?.();
      }
      state.lastLocalTime = localTime;
      return;
    }

    if (seek) {
      this.seekPlayerMotion(player, localTime, { pausedPreview, settleSteps, state });
      state.wasPausedPreview = Boolean(pausedPreview && localTime < 0.08);
      player.updateTalkingMorph?.(1 / 60);
      player.facialEffects?.update?.();
      state.lastLocalTime = localTime;
    }
  }

  seekPlayerMotion(player, localTime, { pausedPreview = false, settleSteps = SETTLE_STEPS.still, state = null } = {}) {
    const mixer = player.animationMixer;
    if (!mixer) return;
    // While paused every inspector edit asks for the same frame again. Hair
    // that already came to rest in this pose does not have to fall twice.
    const poseKey = `${localTime.toFixed(4)}|${pausedPreview}`;
    const settled = state?.settled;
    const alreadySettled = Boolean(settled && settled.player === player && settled.poseKey === poseKey
      && settled.steps >= settleSteps && !player.fadingActions?.length);
    if (!alreadySettled) player.restorePhysicsPose?.();
    for (const action of player.liveActions || []) {
      const clip = action.getClip();
      const length = clip?.duration || 0;
      const looping = action.loop !== 2200; // THREE.LoopOnce
      action.enabled = true;
      action.setEffectiveWeight?.(1);
      let sampleTime = localTime;
      if (pausedPreview && localTime < 0.08 && length > 0.25) {
        sampleTime = looping ? Math.min(0.45, length * 0.25) : Math.min(length * 0.72, 1.15);
      }
      action.time = length > 0 ? (looping ? sampleTime % length : Math.min(sampleTime, length)) : 0;
      action.paused = false;
    }
    for (const action of player.fadingActions || []) action.stop?.();
    if (player.fadingActions) player.fadingActions.length = 0;
    const prevScale = mixer.timeScale;
    mixer.timeScale = 1;
    mixer.update(0);
    mixer.timeScale = prevScale;
    if (alreadySettled) return;
    player.settlePhysics?.(settleSteps);
    if (state) state.settled = { player, poseKey, steps: settleSteps };
  }

  getCurrentCameraPose() {
    const cam = this.host?.player?.camera || this.fallbackCamera;
    if (!cam) return null;
    const pose = cameraPoseFromObject(cam);
    return { ...pose, focal: Math.round(cam.getFocalLength?.() || 46) };
  }

  setCameraOverride(pose) {
    this.customCameraOverride = pose ? { pose, focal: pose.focal || 46 } : null;
  }
}

const bridge = new KwsStageBridge();
window.__KWS_STAGE__ = bridge;
window.dispatchEvent(new CustomEvent('kws-stage-ready', { detail: bridge }));
