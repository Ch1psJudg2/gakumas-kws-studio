import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCode2,
  Film,
  Mic,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Save,
  Settings,
  SkipBack,
  SkipForward,
  Subtitles,
  Undo2,
} from 'lucide-react';
import { api } from './lib/api';
import { composeStudioFrame, findBeatAtTime } from './lib/compositor';
import { UnityStageClient } from './lib/unity-stage-bridge';
import { BeatList } from './components/BeatList';
import { Inspector } from './components/Inspector';
import { Timeline } from './components/Timeline';
import { AssetBrowser } from './components/AssetBrowser';
import { SettingsModal } from './components/SettingsModal';
import { ExportModal } from './components/ExportModal';
import { ScriptImportModal } from './components/ScriptImportModal';
import type {
  CatalogData,
  KwsBeat,
  KwsProject,
  MediaLibrary,
  ProjectSummary,
  StageBridgeAPI,
  TtsConfig,
} from './types/project';

function localReflow(doc: KwsProject): KwsProject {
  const defaultPause = doc.meta?.defaultPauseSec ?? 0.35;
  let cursor = 0;
  const beats = (doc.beats || []).map((b, i) => {
    const transDur = b.transition && b.transition !== 'none' ? Math.max(0.25, b.transitionDurationSec || 0.55) : 0;
    const pause = Number.isFinite(Number(b.pauseAfterSec)) ? Math.max(0, Number(b.pauseAfterSec)) : defaultPause;
    const speechDur = b.voice?.durationSec && b.voice.durationSec > 0.1
      ? b.voice.durationSec
      : Math.round(Math.min(18, Math.max(1.2, Math.max(2, (b.ttsText || b.text || '').replace(/\s+/g, '').length) / 6 + 0.5)) * 100) / 100;
    const hold = b.manualDurationSec && b.manualDurationSec > 0.2 ? b.manualDurationSec : speechDur + pause;
    const duration = Math.round((transDur + hold) * 1000) / 1000;
    const startTime = Math.round(cursor * 1000) / 1000;
    const speechStart = Math.round((cursor + transDur) * 1000) / 1000;
    cursor += duration;
    return {
      ...b,
      id: b.id || `b${String(i + 1).padStart(3, '0')}`,
      transitionDurationSec: transDur,
      pauseAfterSec: pause,
      startTime,
      speechStart,
      speechDuration: Math.round(speechDur * 1000) / 1000,
      duration,
    };
  });
  return {
    ...doc,
    meta: { ...doc.meta, totalDuration: Math.round(cursor * 1000) / 1000 },
    beats,
  };
}

function buildPreloadPlan(project: KwsProject, activeBeatId: string) {
  const beats = project.beats || [];
  if (!beats.length) return { cast: [], scenes: [], cues: [] };

  const activeIdx = Math.max(0, beats.findIndex(b => b.id === activeBeatId));
  const indices = [activeIdx, activeIdx + 1, activeIdx - 1, activeIdx + 2].filter(
    (idx, pos, arr) => idx >= 0 && idx < beats.length && arr.indexOf(idx) === pos
  );

  const castMap = new Map<string, Set<string>>();
  const scenes: string[] = [];
  const sceneSet = new Set<string>();
  const cast: Array<{ idolId: string; costume?: string }> = [];
  let actorCount = 0;

  for (const idx of indices) {
    const b = beats[idx];
    if (b.background?.type === '3d' && b.background.value && !sceneSet.has(b.background.value) && scenes.length < 2) {
      sceneSet.add(b.background.value);
      scenes.push(b.background.value);
    }
    for (const a of b.actors || []) {
      if (a.kind !== '3d' || actorCount >= 5) continue;
      const costume = a.costume || 'Default';
      if (!castMap.has(a.id)) castMap.set(a.id, new Set());
      const set = castMap.get(a.id)!;
      if (!set.has(costume)) {
        set.add(costume);
        cast.push({ idolId: a.id, costume });
        actorCount += 1;
      }
    }
  }

  return { cast, scenes, cues: [] };
}

function formatTimecode(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec - Math.floor(sec)) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(cs).padStart(2, '0')}`;
}

export default function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<KwsProject | null>(null);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [media, setMedia] = useState<MediaLibrary | null>(null);
  const [ttsConfig, setTtsConfig] = useState<TtsConfig | null>(null);
  const [packInfo, setPackInfo] = useState<string>('');

  const [selectedBeatId, setSelectedBeatId] = useState('');
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [bottomTab, setBottomTab] = useState<'timeline' | 'assets'>('timeline');
  const [pxPerSec, setPxPerSec] = useState(56);

  const [undoStack, setUndoStack] = useState<KwsProject[]>([]);
  const [redoStack, setRedoStack] = useState<KwsProject[]>([]);
  const [dirty, setDirty] = useState(false);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [toast, setToast] = useState('');

  const [stageStatus, setStageStatus] = useState({ phase: 'init', message: '正在初始化 3D 渲染内核...' });
  const [unityActive, setUnityActive] = useState(false);
  const [stageBridge, setStageBridge] = useState<StageBridgeAPI | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [scriptOpen, setScriptOpen] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const unityClientRef = useRef<UnityStageClient | null>(null);
  const unityActiveRef = useRef(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const stageBridgeRef = useRef<StageBridgeAPI | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const timeDisplayRef = useRef<HTMLSpanElement>(null);
  const fpsDisplayRef = useRef<HTMLSpanElement>(null);
  const pxPerSecRef = useRef(pxPerSec);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const bgmPlayerRef = useRef<HTMLAudioElement | null>(null);
  const lastPlayedVoiceBeatRef = useRef<string>('');
  const playingRef = useRef(false);
  const timeRef = useRef(0);
  const projectRef = useRef<KwsProject | null>(null);
  const renderInFlightRef = useRef(false);
  const renderPendingRef = useRef(false);
  const pendingDeltaRef = useRef(0);
  const pendingSeekRef = useRef(false);
  const pendingScrubRef = useRef(false);
  const fpsWindowStartRef = useRef(0);
  const fpsFrameCountRef = useRef(0);

  playingRef.current = playing;
  unityActiveRef.current = unityActive;
  if (!playing) timeRef.current = currentTime;
  projectRef.current = project;
  pxPerSecRef.current = pxPerSec;

  const syncPlayheadDom = useCallback((t: number) => {
    if (playheadRef.current) {
      playheadRef.current.style.left = `${t * pxPerSecRef.current}px`;
    }
    if (timeDisplayRef.current) {
      timeDisplayRef.current.textContent = formatTimecode(t);
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2800);
  }, []);

  const refreshLists = useCallback(async () => {
    const [cat, med, plist, tts, health] = await Promise.all([
      api.getCatalog(),
      api.getMedia(),
      api.listProjects(),
      api.getTtsConfig(),
      api.health().catch(() => null),
    ]);
    setCatalog(cat);
    setMedia(med.media);
    setProjects(plist.projects);
    setTtsConfig(tts.config);
    if (health?.r2?.localPack?.enabled) {
      setPackInfo(`本地资源包直连 (${health.r2.localPack.idols.length}角色 / ${health.r2.localPack.motionCount}动作)`);
    } else {
      setPackInfo(`R2 缓存 (${health?.r2?.files ?? 0} 文件)`);
    }
    return plist.projects;
  }, []);

  const loadProjectById = useCallback(async (id: string) => {
    const { project: loaded } = await api.getProject(id);
    setProject(loaded);
    setSelectedBeatId(loaded.beats[0]?.id || '');
    setCurrentTime(loaded.beats[0]?.speechStart || 0);
    setUndoStack([]);
    setRedoStack([]);
    setDirty(false);
    setPlaying(false);
  }, []);

  useEffect(() => {
    refreshLists().then(list => {
      if (list.length > 0) loadProjectById(list[0].id);
    }).catch(e => showToast(`初始化失败：${e}`));
  }, [refreshLists, loadProjectById, showToast]);

  // Detect & attach native Unity 6 D3D11 host ONLY when explicitly opted in via KWS_ENABLE_UNITY=1
  useEffect(() => {
    if (!window.kwsDesktop?.isElectron || !window.kwsDesktop?.unityEnabled) return;
    let cancelled = false;
    const client = new UnityStageClient();
    unityClientRef.current = client;

    const poll = async () => {
      const st = await client.getStatus();
      if (cancelled || !st) return;
      if (st.ready && window.kwsDesktop?.isElectron) {
        setUnityActive(true);
        setStageStatus({ phase: 'ready', message: 'Unity 6 (D3D11) 原生渲染已就绪' });
      }
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Sync physical pixel bounds of .viewport to embedded Unity HWND (hide when modals open)
  useEffect(() => {
    if (!unityActive) return;
    const el = viewportRef.current;
    const client = unityClientRef.current;
    if (!el || !client) return;

    let metricInset = { x: 0, y: 0 };
    const sync = () => {
      const r = el.getBoundingClientRect();
      const d = window.devicePixelRatio || 1;
      const modalOpen = settingsOpen || exportOpen || scriptOpen;
      const x = Math.round(r.left * d);
      const y = Math.round(r.top * d);
      void client.syncBounds({
        x,
        y,
        width: Math.max(1, Math.round(r.right * d) - x),
        height: Math.max(1, Math.round(r.bottom * d) - y),
        insetX: Math.round(metricInset.x * d),
        insetY: Math.round(metricInset.y * d),
        visible: !document.hidden && !modalOpen && r.width > 1 && r.height > 1,
      });
    };

    const refreshMetrics = async () => {
      const m = await window.kwsDesktop?.getWindowMetrics?.().catch(() => null);
      if (m?.bounds && m?.contentBounds) {
        metricInset = { x: m.contentBounds.x - m.bounds.x, y: m.contentBounds.y - m.bounds.y };
        sync();
      }
    };

    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener('resize', () => { sync(); void refreshMetrics(); });
    document.addEventListener('visibilitychange', sync);
    void refreshMetrics();
    sync();

    return () => {
      ro.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [unityActive, settingsOpen, exportOpen, scriptOpen]);

  // Robust connection to same-origin 3D WebGL stage-host iframe (fallback when Unity inactive)
  useEffect(() => {
    if (unityActive) return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    let cancelled = false;
    let unsubStatus: (() => void) | null = null;
    let attachedBridge: StageBridgeAPI | null = null;
    let pollTimer = 0;

    const attach = (bridge: StageBridgeAPI) => {
      if (cancelled || attachedBridge === bridge) return;
      attachedBridge = bridge;
      window.clearInterval(pollTimer);
      stageBridgeRef.current = bridge;
      bridge.setFastPreview?.(false);
      setStageBridge(bridge);
      unsubStatus?.();
      unsubStatus = bridge.onStatus(st => {
        if (cancelled) return;
        setStageStatus(st);
        if (st.phase === 'ready' || st.readyTick) {
          setRenderTick(t => t + 1);
        }
      });
      bridge.readyPromise
        .then(() => {
          if (cancelled) return;
          setStageStatus(prev => (prev.phase === 'init' ? { phase: 'idle', message: '3D 渲染引擎已就绪' } : prev));
          setRenderTick(t => t + 1);
        })
        .catch(err => {
          if (!cancelled) setStageStatus({ phase: 'error', message: `3D 初始化失败: ${err?.message || err}` });
        });
    };

    const tryAttach = () => {
      const win = iframe.contentWindow as (Window & { __KWS_STAGE__?: StageBridgeAPI }) | null;
      if (!win) return false;
      if (win.__KWS_STAGE__) {
        attach(win.__KWS_STAGE__);
        return true;
      }
      win.addEventListener('kws-stage-ready', (ev: Event) => attach((ev as CustomEvent<StageBridgeAPI>).detail), { once: true });
      return false;
    };

    if (!tryAttach()) {
      iframe.addEventListener('load', tryAttach);
      let attempts = 0;
      pollTimer = window.setInterval(() => {
        attempts += 1;
        if (tryAttach() || attempts > 80) window.clearInterval(pollTimer);
      }, 150);
    }

    return () => {
      cancelled = true;
      window.clearInterval(pollTimer);
      iframe.removeEventListener('load', tryAttach);
      unsubStatus?.();
    };
  }, [unityActive]);

  const preloadPlan = useMemo(() => (project ? buildPreloadPlan(project, selectedBeatId) : null), [project, selectedBeatId]);
  const preloadKey = useMemo(() => (preloadPlan ? JSON.stringify(preloadPlan) : ''), [preloadPlan]);

  useEffect(() => {
    if (!stageBridge || !preloadPlan || !preloadKey) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      stageBridge
        .prepare(preloadPlan)
        .then(() => {
          if (!cancelled) setRenderTick(t => t + 1);
        })
        .catch(err => {
          console.warn('[KWS] 3D preload warning:', err);
          if (!cancelled) setStageStatus({ phase: 'error', message: `3D 资源加载异常: ${err?.message || err}` });
        });
    }, 25);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [stageBridge, preloadKey, preloadPlan]);

  const scheduleRender = useCallback((seek = false, deltaSec = 0, scrubbing = false) => {
    const doRender = async (reqSeek: boolean, reqDelta: number, reqScrub: boolean) => {
      if (renderInFlightRef.current) {
        pendingDeltaRef.current += reqDelta;
        pendingSeekRef.current = pendingSeekRef.current || reqSeek;
        pendingScrubRef.current = reqScrub;
        renderPendingRef.current = true;
        return;
      }
      const canvas = canvasRef.current;
      const proj = projectRef.current;
      if (!canvas || !proj) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      renderInFlightRef.current = true;
      try {
        if (unityActiveRef.current && unityClientRef.current) {
          await unityClientRef.current.renderFrame({
            project: proj,
            timeSec: timeRef.current,
            characters: catalog?.characters || [],
          });
        } else {
          const res = await composeStudioFrame({
            ctx,
            project: proj,
            timeSec: timeRef.current,
            characters: catalog?.characters || [],
            stageBridge: stageBridgeRef.current,
            playing: playingRef.current,
            seek: reqSeek,
            deterministic: false,
            deltaSec: reqDelta,
            fps: proj.meta.fps || 60,
            scrubbing: reqScrub,
            directWebglOverlay: true,
            bgCtx: bgCanvasRef.current?.getContext('2d') || null,
          });
          const cssFilter = res.directWebglActive && res.filter === 'memory-bw' ? 'grayscale(0.88) contrast(1.06)' : 'none';
          if (iframeRef.current) {
            iframeRef.current.style.opacity = res.directWebglActive ? '1' : '0.001';
            iframeRef.current.style.filter = cssFilter;
          }
          if (bgCanvasRef.current) {
            bgCanvasRef.current.style.filter = cssFilter;
          }
        }
        if (playingRef.current) {
          const now = performance.now();
          if (!fpsWindowStartRef.current) fpsWindowStartRef.current = now;
          fpsFrameCountRef.current += 1;
          const elapsed = now - fpsWindowStartRef.current;
          if (elapsed >= 500) {
            const fps = Math.round((fpsFrameCountRef.current * 1000) / elapsed);
            if (fpsDisplayRef.current) fpsDisplayRef.current.textContent = `· ${fps} FPS`;
            fpsWindowStartRef.current = now;
            fpsFrameCountRef.current = 0;
          }
        }
      } finally {
        renderInFlightRef.current = false;
        if (renderPendingRef.current) {
          const nextSeek = pendingSeekRef.current;
          const nextDelta = pendingDeltaRef.current;
          const nextScrub = pendingScrubRef.current;
          pendingSeekRef.current = false;
          pendingDeltaRef.current = 0;
          pendingScrubRef.current = false;
          renderPendingRef.current = false;
          void doRender(nextSeek, nextDelta, nextScrub);
        }
      }
    };
    void doRender(seek, deltaSec, scrubbing);
  }, [catalog]);

  useEffect(() => {
    if (!playing) scheduleRender(true, 0, false);
  }, [project, currentTime, playing, stageBridge, renderTick, scheduleRender]);

  useEffect(() => {
    syncPlayheadDom(timeRef.current);
  }, [pxPerSec, syncPlayheadDom]);

  useEffect(() => {
    if (!playing) {
      audioPlayerRef.current?.pause();
      bgmPlayerRef.current?.pause();
      lastPlayedVoiceBeatRef.current = '';
      fpsWindowStartRef.current = 0;
      fpsFrameCountRef.current = 0;
      if (fpsDisplayRef.current) fpsDisplayRef.current.textContent = '';
      return;
    }

    let raf = 0;
    let lastTs = performance.now();
    fpsWindowStartRef.current = lastTs;
    fpsFrameCountRef.current = 0;

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;
      const proj = projectRef.current;
      if (!proj) return;
      const next = timeRef.current + dt;
      const total = proj.meta.totalDuration || 1;

      if (next >= total) {
        timeRef.current = 0;
        syncPlayheadDom(0);
        setCurrentTime(0);
        setPlaying(false);
        return;
      }

      timeRef.current = next;
      syncPlayheadDom(next);

      const { beat } = findBeatAtTime(proj, next);
      if (beat) {
        setSelectedBeatId(prev => (prev === beat.id ? prev : beat.id));
        if (
          beat.voice?.audioUrl &&
          !beat.voice.mocked &&
          next >= (beat.speechStart ?? beat.startTime) &&
          lastPlayedVoiceBeatRef.current !== beat.id
        ) {
          lastPlayedVoiceBeatRef.current = beat.id;
          if (!audioPlayerRef.current) audioPlayerRef.current = new Audio();
          audioPlayerRef.current.src = beat.voice.audioUrl;
          audioPlayerRef.current.currentTime = Math.max(0, next - (beat.speechStart ?? beat.startTime));
          audioPlayerRef.current.play().catch(() => {});
        }
        if (beat.bgm?.action === 'play' && beat.bgm.file) {
          if (!bgmPlayerRef.current) {
            bgmPlayerRef.current = new Audio();
            bgmPlayerRef.current.loop = true;
          }
          if (!bgmPlayerRef.current.src.endsWith(beat.bgm.file)) bgmPlayerRef.current.src = beat.bgm.file;
          bgmPlayerRef.current.volume = Math.max(0, Math.min(1, beat.bgm.volume ?? 0.35));
          if (bgmPlayerRef.current.paused) bgmPlayerRef.current.play().catch(() => {});
        } else if (beat.bgm?.action === 'stop') {
          bgmPlayerRef.current?.pause();
        }
      }

      scheduleRender(false, dt, false);
      raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      setCurrentTime(timeRef.current);
    };
  }, [playing, scheduleRender, syncPlayheadDom]);

  const commitProject = useCallback((updater: (prev: KwsProject) => KwsProject) => {
    setProject(prev => {
      if (!prev) return prev;
      const next = localReflow(updater(prev));
      setUndoStack(u => [...u.slice(-60), prev]);
      setRedoStack([]);
      setDirty(true);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack(u => {
      if (!u.length || !project) return u;
      const prev = u[u.length - 1];
      setRedoStack(r => [...r, project]);
      setProject(prev);
      setDirty(true);
      return u.slice(0, -1);
    });
  }, [project]);

  const handleRedo = useCallback(() => {
    setRedoStack(r => {
      if (!r.length || !project) return r;
      const next = r[r.length - 1];
      setUndoStack(u => [...u, project]);
      setProject(next);
      setDirty(true);
      return r.slice(0, -1);
    });
  }, [project]);

  const handleSave = useCallback(async () => {
    if (!project) return;
    try {
      const { project: saved } = await api.saveProject(project.id, project);
      setProject(saved);
      setDirty(false);
      await refreshLists();
      showToast('工程已保存');
    } catch (e) {
      showToast(`保存失败：${e}`);
    }
  }, [project, refreshLists, showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !isEditing) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (isEditing) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying(p => !p);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCurrentTime(t => Math.max(0, t - 1 / (project?.meta.fps || 60)));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setCurrentTime(t => Math.min(project?.meta.totalDuration || 1, t + 1 / (project?.meta.fps || 60)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, handleUndo, handleRedo, project]);

  const selectedBeat = useMemo(
    () => project?.beats.find(b => b.id === selectedBeatId) || project?.beats[0] || null,
    [project, selectedBeatId]
  );

  const handleSelectBeat = (beat: KwsBeat) => {
    setSelectedBeatId(beat.id);
    setPlaying(false);
    setCurrentTime(beat.speechStart ?? beat.startTime);
  };

  const handleAddBeat = () => {
    if (!project) return;
    const idx = project.beats.findIndex(b => b.id === selectedBeatId);
    const ref = project.beats[idx] || project.beats[project.beats.length - 1];
    const newId = `b${String(Date.now()).slice(-5)}`;
    const newBeat: KwsBeat = {
      id: newId,
      speaker: ref?.speaker || 'fktn',
      text: '新台词内容……',
      ttsText: '',
      irodoriCaption: '',
      layout: ref?.layout === 'split' ? 'single' : (ref?.layout || 'single'),
      shot: ref?.shot || 'medium',
      background: ref?.background ? { ...ref.background } : { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' },
      actors: ref?.actors?.length ? ref.actors.map(a => ({ ...a })) : [{ id: 'fktn', kind: '3d', slot: 'center', costume: 'Default', cue: 'talk', face: 'neutral', effects: [], gaze: 'camera', dimmed: false }],
      props: [],
      transition: 'none',
      filter: 'none',
      bgm: { action: 'keep', file: '', volume: 0.45 },
      sfx: [],
      pauseAfterSec: project.meta.defaultPauseSec ?? 0.35,
      startTime: 0,
      speechStart: 0,
      speechDuration: 1.8,
      duration: 2.15,
    };
    commitProject(p => {
      const next = [...p.beats];
      next.splice(idx >= 0 ? idx + 1 : next.length, 0, newBeat);
      return { ...p, beats: next };
    });
    setSelectedBeatId(newId);
  };

  const handleDuplicateBeat = (beatId: string) => {
    commitProject(p => {
      const idx = p.beats.findIndex(b => b.id === beatId);
      if (idx < 0) return p;
      const copy = structuredClone(p.beats[idx]);
      copy.id = `b${String(Date.now()).slice(-5)}`;
      copy.voice = undefined;
      const next = [...p.beats];
      next.splice(idx + 1, 0, copy);
      return { ...p, beats: next };
    });
  };

  const handleDeleteBeat = (beatId: string) => {
    commitProject(p => {
      if (p.beats.length <= 1) return p;
      const next = p.beats.filter(b => b.id !== beatId);
      if (selectedBeatId === beatId) setSelectedBeatId(next[0]?.id || '');
      return { ...p, beats: next };
    });
  };

  const handleMoveBeat = (beatId: string, dir: -1 | 1) => {
    commitProject(p => {
      const idx = p.beats.findIndex(b => b.id === beatId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= p.beats.length) return p;
      const next = [...p.beats];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...p, beats: next };
    });
  };

  const handleSynthesizeLine = async (beat: KwsBeat, force = true) => {
    if (!project) return;
    setTtsBusy(true);
    try {
      const res = await api.synthesizeLine({
        projectId: project.id,
        beatId: beat.id,
        speaker: beat.speaker,
        displayText: beat.text,
        ttsText: beat.ttsText,
        caption: beat.irodoriCaption,
        force,
      });
      commitProject(p => ({
        ...p,
        beats: p.beats.map(b =>
          b.id === beat.id
            ? {
                ...b,
                voice: {
                  status: res.mocked ? 'mock' : 'ready',
                  audioRelPath: res.audioRelPath,
                  audioUrl: res.audioUrl,
                  durationSec: res.durationSec,
                  lipCurve: res.lipCurve,
                  fingerprint: res.fingerprint,
                  mocked: res.mocked,
                  spokenText: res.spokenText,
                  voiceId: res.voiceId,
                },
              }
            : b
        ),
      }));
      showToast(res.mocked ? `占位配音时长 ${res.durationSec}s` : `Irodori 配音成功 (${res.durationSec}s)`);
    } catch (e) {
      showToast(`配音失败：${e}`);
    } finally {
      setTtsBusy(false);
    }
  };

  const handleBatchTts = async () => {
    if (!project) return;
    setTtsBusy(true);
    try {
      const res = await api.batchSynthesize({ projectId: project.id, project });
      setProject(res.project);
      setDirty(false);
      const okCount = res.results.filter(r => r.ok).length;
      showToast(`批量配音完成：${okCount} 句已对齐时间轴`);
    } catch (e) {
      showToast(`批量配音失败：${e}`);
    } finally {
      setTtsBusy(false);
    }
  };

  const handleNewProject = async () => {
    const title = window.prompt('输入新怪文书工程名称：', '新的初星怪文书');
    if (!title?.trim()) return;
    const { project: created } = await api.compileScript({
      title: title.trim(),
      script: `[藤田琴音|mot_all_chr_cmmn_glad-b-001_in_f|mot_all_chr_fktn_koufun-001_in_b] 制作人！新剧本开拍啦！ || プロデューサー！新しい脚本の撮影開始だよ！ || 明るく元気な声。`,
      save: true,
    });
    await refreshLists();
    setProject(created);
    setSelectedBeatId(created.beats[0]?.id || '');
    setCurrentTime(0);
    setDirty(false);
    showToast(`已创建：${created.meta.title}`);
  };

  const handleUploadMedia = async (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', file: File) => {
    try {
      const up = await api.uploadMedia(group, file);
      const { media: nextMedia } = await api.getMedia();
      setMedia(nextMedia);
      showToast(`已导入：${up.name}`);
      return up.url;
    } catch (e) {
      showToast(`上传失败：${e}`);
      return null;
    }
  };

  const handlePreviewAudio = (url: string) => {
    if (!audioPlayerRef.current) audioPlayerRef.current = new Audio();
    audioPlayerRef.current.src = url;
    audioPlayerRef.current.currentTime = 0;
    audioPlayerRef.current.play().catch(() => {});
  };

  const handleCaptureCamera = () => {
    const pose = stageBridgeRef.current?.getCurrentCameraPose();
    if (!pose || !selectedBeat) {
      showToast('当前尚未激活 3D 机位');
      return;
    }
    commitProject(p => ({
      ...p,
      beats: p.beats.map(b =>
        b.id === selectedBeat.id
          ? { ...b, customCamera: pose, manualOverrides: { ...(b.manualOverrides || {}), camera: true } }
          : b
      ),
    }));
    showToast('已记录当前机位');
  };

  const handleResetCamera = () => {
    if (!selectedBeat) return;
    commitProject(p => ({
      ...p,
      beats: p.beats.map(b =>
        b.id === selectedBeat.id
          ? { ...b, customCamera: null, manualOverrides: { ...(b.manualOverrides || {}), camera: false } }
          : b
      ),
    }));
  };

  const toggleSubtitleStyle = () => {
    commitProject(p => ({
      ...p,
      meta: {
        ...p.meta,
        subtitleStyle: p.meta.subtitleStyle === 'bilibili-pill' ? 'game-adv' : 'bilibili-pill',
      },
    }));
  };

  return (
    <div className="kws-shell">
      {/* Clean GSS 48px Topbar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">✳</div>
          <span>初星怪文书工坊</span>
        </div>
        <div className="top-divider" />

        <select
          className="top-project-select"
          value={project?.id || ''}
          onChange={e => loadProjectById(e.target.value)}
        >
          {projects.map(p => (
            <option key={p.id} value={p.id}>{p.title} ({p.beatCount})</option>
          ))}
        </select>

        <button className="top-button" onClick={handleNewProject} title="新建工程">
          <Plus size={13} /> 新建
        </button>
        <button className="top-button" onClick={handleSave} title="保存 (Ctrl+S)">
          <Save size={13} /> 保存{dirty ? ' *' : ''}
        </button>

        <div className="top-actions">
          <button className="top-button" onClick={() => setScriptOpen(true)}>
            <FileCode2 size={13} /> 剧本
          </button>
          <button className="top-button" onClick={handleBatchTts} disabled={ttsBusy || !project}>
            <Mic size={13} /> {ttsBusy ? '配音中...' : `配音 (${ttsConfig?.mode === 'irodori' ? 'Irodori' : '占位'})`}
          </button>
          <button className="top-button" onClick={() => setSettingsOpen(true)}>
            <Settings size={13} /> 设置
          </button>
          <button className="top-button primary" onClick={() => setExportOpen(true)} disabled={!project}>
            <Film size={13} /> 导出 MP4
          </button>
        </div>
      </header>

      {/* Main 3-Column GSS Workspace */}
      <div className="workspace">
        <BeatList
          beats={project?.beats || []}
          selectedBeatId={selectedBeat?.id || ''}
          characters={catalog?.characters || []}
          onSelect={handleSelectBeat}
          onAdd={handleAddBeat}
          onDuplicate={handleDuplicateBeat}
          onDelete={handleDeleteBeat}
          onMove={handleMoveBeat}
          onOpenScriptImport={() => setScriptOpen(true)}
        />

        <main className="center">
          <div className="preview-head">
            <div className="preview-title">
              <span className="orange-dot" />
              <strong>场景预览</strong>
              <span>·</span>
              <span>{selectedBeat?.id || '-'} / {selectedBeat?.layout || '-'} / {selectedBeat?.shot || '-'}</span>
              <span ref={fpsDisplayRef} style={{ color: '#8fd1ac', fontVariantNumeric: 'tabular-nums', fontSize: 11 }} />
            </div>
            <div className="preview-tools">
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(project?.meta.showSpeakerTagOnPill)}
                  onChange={e => commitProject(p => ({ ...p, meta: { ...p.meta, showSpeakerTagOnPill: e.target.checked } }))}
                />
                名牌
              </label>
              <button className="text-button" onClick={toggleSubtitleStyle}>
                <Subtitles size={12} /> {project?.meta.subtitleStyle === 'game-adv' ? '游戏 ADV 框' : '视频圆角框'}
              </button>
              <button className="text-button" onClick={() => scheduleRender(true)}>
                <RefreshCw size={12} /> 刷新
              </button>
            </div>
          </div>

          <section className="preview-area">
            <div ref={viewportRef} className="viewport">
              {!unityActive && (
                <>
                  <canvas
                    ref={bgCanvasRef}
                    width={1280}
                    height={720}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      pointerEvents: 'none',
                      zIndex: 0,
                    }}
                  />
                  {/* Same-Origin 3D WebGL Engine Host (fallback when Unity is not active) */}
                  <iframe
                    ref={iframeRef}
                    src="/engine/stage-host.html"
                    title="Gakumas 3D Engine"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      border: 0,
                      opacity: 0.001,
                      pointerEvents: 'none',
                      zIndex: 1,
                    }}
                  />
                  <canvas
                    ref={canvasRef}
                    width={1280}
                    height={720}
                    className="stage-master-canvas"
                    style={{ position: 'relative', zIndex: 2, background: 'transparent' }}
                  />
                </>
              )}
              {unityActive && (
                <canvas
                  ref={canvasRef}
                  width={1280}
                  height={720}
                  style={{ display: 'none' }}
                />
              )}
              {stageStatus.phase !== 'ready' && (
                <div className="viewport-status">{stageStatus.message}</div>
              )}
            </div>
          </section>

          {/* GSS Bottom Dock: Timeline + Real VMD Asset Browser */}
          <div className="bottom-dock">
            <div className="bottom-head">
              <div className="bottom-tabs">
                <button
                  className={`bottom-tab ${bottomTab === 'timeline' ? 'active' : ''}`}
                  onClick={() => setBottomTab('timeline')}
                >
                  时间轴
                </button>
                <button
                  className={`bottom-tab ${bottomTab === 'assets' ? 'active' : ''}`}
                  onClick={() => setBottomTab('assets')}
                >
                  动作与素材库 ({(catalog?.bodyMotions?.length || 0) + (catalog?.faceMotions?.length || 0)})
                </button>
              </div>

              <div className="timeline-controls">
                <button className="icon-button" onClick={handleUndo} disabled={!undoStack.length} title="撤销 (Ctrl+Z)">
                  <Undo2 size={13} />
                </button>
                <button className="icon-button" onClick={handleRedo} disabled={!redoStack.length} title="重做 (Ctrl+Shift+Z)">
                  <Redo2 size={13} />
                </button>
                <div className="top-divider" style={{ height: 15 }} />
                <button className="icon-button" onClick={() => { setPlaying(false); setCurrentTime(0); }} title="回到开头">
                  <SkipBack size={13} />
                </button>
                <button className="play-button" onClick={() => setPlaying(p => !p)} title="播放 / 暂停 (Space)">
                  {playing ? <Pause size={12} /> : <Play size={12} />}
                </button>
                <button
                  className="icon-button"
                  onClick={() => {
                    if (!project) return;
                    const idx = project.beats.findIndex(b => b.id === selectedBeat?.id);
                    const next = project.beats[Math.min(project.beats.length - 1, idx + 1)];
                    if (next) handleSelectBeat(next);
                  }}
                  title="下一句"
                >
                  <SkipForward size={13} />
                </button>
                <span ref={timeDisplayRef} className="time-display">{formatTimecode(currentTime)}</span>
                <span className="time-total">/ {formatTimecode(project?.meta.totalDuration || 0)}</span>
                {bottomTab === 'timeline' && (
                  <>
                    <div className="top-divider" style={{ height: 15 }} />
                    <input
                      type="range"
                      min="18"
                      max="130"
                      value={pxPerSec}
                      onChange={e => setPxPerSec(Number(e.target.value))}
                      style={{ width: 84, accentColor: '#e99b80' }}
                      title="时间轴缩放"
                    />
                  </>
                )}
              </div>
            </div>

            {bottomTab === 'timeline' && project ? (
              <Timeline
                project={project}
                characters={catalog?.characters || []}
                currentTime={currentTime}
                selectedBeatId={selectedBeat?.id || ''}
                pxPerSec={pxPerSec}
                playheadRef={playheadRef}
                onSeek={t => {
                  setPlaying(false);
                  timeRef.current = t;
                  syncPlayheadDom(t);
                  setCurrentTime(t);
                  const { beat } = findBeatAtTime(project, t);
                  if (beat) setSelectedBeatId(beat.id);
                }}
                onScrubStart={() => setPlaying(false)}
                onScrubMove={t => {
                  timeRef.current = t;
                  syncPlayheadDom(t);
                  const { beat } = findBeatAtTime(project, t);
                  if (beat) setSelectedBeatId(prev => (prev === beat.id ? prev : beat.id));
                  scheduleRender(true, 0, true);
                }}
                onScrubEnd={t => {
                  timeRef.current = t;
                  syncPlayheadDom(t);
                  setCurrentTime(t);
                  const { beat } = findBeatAtTime(project, t);
                  if (beat) setSelectedBeatId(prev => (prev === beat.id ? prev : beat.id));
                  scheduleRender(true, 0, false);
                }}
                onSelectBeat={handleSelectBeat}
              />
            ) : (
              <AssetBrowser
                catalog={catalog}
                selectedBeat={selectedBeat}
                onApplyBodyMotion={motionId => {
                  if (!selectedBeat) return;
                  commitProject(p => ({
                    ...p,
                    beats: p.beats.map(b =>
                      b.id === selectedBeat.id
                        ? {
                            ...b,
                            actors: b.actors.map((a, idx) => (idx === 0 && a.kind === '3d' ? { ...a, cue: motionId } : a)),
                          }
                        : b
                    ),
                  }));
                  showToast('已应用身体动作');
                }}
                onApplyFaceMotion={faceId => {
                  if (!selectedBeat) return;
                  commitProject(p => ({
                    ...p,
                    beats: p.beats.map(b =>
                      b.id === selectedBeat.id
                        ? {
                            ...b,
                            actors: b.actors.map((a, idx) => (idx === 0 && a.kind === '3d' ? { ...a, face: faceId } : a)),
                          }
                        : b
                    ),
                  }));
                  showToast('已应用面部表情');
                }}
                onAddSticker={url => {
                  if (!selectedBeat) return;
                  commitProject(p => ({
                    ...p,
                    beats: p.beats.map(b =>
                      b.id === selectedBeat.id
                        ? { ...b, props: [...(b.props || []), { id: `stk-${Date.now()}`, src: url, x: 0.82, y: 0.30, scale: 0.78, anim: 'pop' }] }
                        : b
                    ),
                  }));
                  showToast('已添加贴纸');
                }}
              />
            )}
          </div>
        </main>

        <Inspector
          beat={selectedBeat}
          catalog={catalog}
          media={media}
          ttsBusy={ttsBusy}
          onChangeBeat={updater => {
            if (!selectedBeat) return;
            commitProject(p => ({
              ...p,
              beats: p.beats.map(b => (b.id === selectedBeat.id ? updater(b) : b)),
            }));
          }}
          onSynthesizeLine={handleSynthesizeLine}
          onPreviewAudio={handlePreviewAudio}
          onUploadMedia={handleUploadMedia}
          onCaptureCamera={handleCaptureCamera}
          onResetCamera={handleResetCamera}
          onOpenAssetBrowser={() => setBottomTab('assets')}
        />
      </div>

      {/* GSS 24px Statusbar */}
      <footer className="statusbar">
        <span>
          <span className={`status-dot ${stageStatus.phase !== 'ready' ? 'busy' : ''}`} />
          {stageStatus.message}
        </span>
        <span>{packInfo} · 空格播放/暂停 · Ctrl+S 保存</span>
        <span>1920×1080 · {project?.meta.fps || 60} FPS</span>
      </footer>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onConfigSaved={cfg => { setTtsConfig(cfg); refreshLists(); }}
        onMediaUpdated={() => api.getMedia().then(m => setMedia(m.media))}
      />
      {project && (
        <>
          <ExportModal
            open={exportOpen}
            onClose={() => setExportOpen(false)}
            project={project}
            characters={catalog?.characters || []}
            stageBridge={stageBridge}
            unityActive={unityActive}
            unityClient={unityClientRef.current}
          />
          <ScriptImportModal
            open={scriptOpen}
            onClose={() => setScriptOpen(false)}
            project={project}
            onApplyProject={next => {
              setProject(localReflow(next));
              setSelectedBeatId(next.beats[0]?.id || '');
              setDirty(false);
              showToast('已应用剧本');
            }}
          />
        </>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
