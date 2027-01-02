import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Film,
  Languages,
  Mic,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Save,
  Settings,
  SkipBack,
  Subtitles,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { anchorAt, backgroundStart, isClipActive, mediaKind } from '../shared/clips.mjs';
import { TRANSITION_SOUND, transitionSounds } from '../shared/transition.mjs';
import { orderBeatsForBatchSynthesis } from '../shared/voice-order.mjs';
import { droppedFiles, type FolderFile } from './lib/dropped-files';
import { ApiError, api } from './lib/api';
import { pauseMedia, playMedia, prepareMedia, readDuration, releaseMedia, setVolume } from './lib/clip-media';
import { DEFAULT_TEXT_Y, clipAtPoint, composeStudioFrame, findBeatAtTime } from './lib/compositor';
import { bgmSpans, formatTimecode, localReflow } from './lib/timeline';
import { UnityStageClient } from './lib/unity-stage-bridge';
import { AssetBrowser, type AssetKind } from './components/AssetBrowser';
import { BackgroundPanel } from './components/BackgroundPanel';
import { BeatList } from './components/BeatList';
import { ClipInspector } from './components/ClipInspector';
import { flushDrafts } from './components/DraftField';
import { ExportModal } from './components/ExportModal';
import { Inspector, type InspectorTab } from './components/Inspector';
import { JobProgress, type Job } from './components/JobProgress';
import { ASSET_DRAG_TYPE, MediaPanel } from './components/MediaPanel';
import { NoticeDialog, type Notice } from './components/NoticeDialog';
import { ScriptImportModal } from './components/ScriptImportModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { Timeline } from './components/Timeline';
import { trackPointer } from './components/VolumeControl';
import type {
  CatalogData,
  FilterKind,
  KwsBeat,
  KwsClip,
  KwsProject,
  MediaAsset,
  MediaLibrary,
  ProjectSummary,
  StageBridgeAPI,
  TtsConfig,
} from './types/project';

type LibraryTab = 'beats' | 'media' | 'background' | AssetKind;
const LIBRARY_TABS: Array<{ id: LibraryTab; label: string }> = [
  { id: 'beats', label: '分镜' },
  { id: 'background', label: '背景' },
  { id: 'body', label: '动作' },
  { id: 'face', label: '表情' },
  { id: 'sticker', label: '贴纸' },
  { id: 'media', label: '素材' },
];
const NEW_IMAGE_SEC = 3;
// Clips are loaded this long before they are due.
const CLIP_LEAD_SEC = 3;
const TIMELINE_HEIGHT_KEY = 'kws-timeline-height';
const MIN_ZOOM = 18;
const MAX_ZOOM = 160;
const UNDO_STEPS = 60;
// Edits with the same tag within this time are one undo step.
const SAME_EDIT_MS = 900;

// Lines per translation request: small enough for the progress bar to move.
const TRANSLATE_STEP = 10;

const NO_ASSETS: MediaAsset[] = [];
const newClipId = () => `c${crypto.randomUUID().slice(0, 8)}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const insertAt = <T,>(list: T[], index: number, item: T) => [...list.slice(0, index), item, ...list.slice(index)];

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

export default function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProjectState] = useState<KwsProject | null>(null);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [media, setMedia] = useState<MediaLibrary | null>(null);
  const [ttsConfig, setTtsConfig] = useState<TtsConfig | null>(null);
  const [packInfo, setPackInfo] = useState('');

  const [selectedBeatId, setSelectedBeatId] = useState('');
  const [playing, setPlaying] = useState(false);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('beats');
  const [selectedClipId, setSelectedClipId] = useState('');
  const [receiving, setReceiving] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('line');
  const [pxPerSec, setPxPerSec] = useState(56);
  const [timelineHeight, setTimelineHeight] = useState(() => Number(localStorage.getItem(TIMELINE_HEIGHT_KEY)) || 276);

  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const [dirty, setDirty] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [toast, setToast] = useState('');

  const [stageStatus, setStageStatus] = useState({ phase: 'init', message: '正在初始化 3D 渲染内核...' });
  const [unityActive, setUnityActive] = useState(false);
  const [stageBridge, setStageBridge] = useState<StageBridgeAPI | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('tts');
  const [pronunciation, setPronunciation] = useState<Array<{ from: string; to: string }>>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [scriptOpen, setScriptOpen] = useState(false);

  const jobAbortRef = useRef<AbortController | null>(null);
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
  const transitionPlayerRef = useRef<HTMLAudioElement | null>(null);
  const renderInFlightRef = useRef(false);
  const renderPendingRef = useRef(false);
  const pendingDeltaRef = useRef(0);
  const pendingSeekRef = useRef(false);
  const pendingScrubRef = useRef(false);
  const stillFrameRef = useRef(0);
  const fpsWindowStartRef = useRef(0);
  const fpsFrameCountRef = useRef(0);
  const undoRef = useRef<KwsProject[]>([]);
  const redoRef = useRef<KwsProject[]>([]);
  const lastEditRef = useRef({ tag: '', at: 0 });

  // The one place that knows where the playhead is. It is deliberately not React
  // state: a render must never be able to put an older position back.
  const timeRef = useRef(0);
  const playingRef = useRef(false);
  const projectRef = useRef<KwsProject | null>(null);
  const selectedRef = useRef('');
  // Read by the render loop, which must stay the same function: everything that
  // loads a project hangs on it.
  const charactersRef = useRef<CatalogData['characters']>([]);

  unityActiveRef.current = unityActive;
  pxPerSecRef.current = pxPerSec;
  charactersRef.current = catalog?.characters || [];

  const setProject = useCallback((next: KwsProject) => {
    projectRef.current = next;
    setProjectState(next);
  }, []);

  const selectBeat = useCallback((beatId: string, { background = false } = {}) => {
    if (selectedRef.current === beatId) return;
    selectedRef.current = beatId;
    // While the picture is moving, redrawing the panels must not hold it up.
    if (background) startTransition(() => setSelectedBeatId(beatId));
    else setSelectedBeatId(beatId);
  }, []);

  const showPlayhead = useCallback((follow = false) => {
    const time = timeRef.current;
    if (timeDisplayRef.current) timeDisplayRef.current.textContent = formatTimecode(time);
    const playhead = playheadRef.current;
    if (!playhead) return;
    const x = time * pxPerSecRef.current;
    playhead.style.transform = `translateX(${x}px)`;
    const scroller = follow ? playhead.closest<HTMLElement>('.tl-scroll') : null;
    if (scroller && (x < scroller.scrollLeft || x > scroller.scrollLeft + scroller.clientWidth - 40)) {
      scroller.scrollLeft = Math.max(0, x - 80);
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2800);
  }, []);

  const openSettings = useCallback((tab: SettingsTab) => {
    setNotice(null);
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);
  const closeNotice = useCallback(() => setNotice(null), []);

  const speakerName = useCallback((beat: KwsBeat) => beat.speakerDisplayName
    || catalog?.characters.find(c => c.id === beat.speaker)?.name || beat.speaker, [catalog]);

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

  const preloadKey = useMemo(
    () => (project ? JSON.stringify(buildPreloadPlan(project, selectedBeatId)) : ''),
    [project, selectedBeatId]
  );

  useEffect(() => {
    if (!stageBridge || !preloadKey) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      stageBridge
        .prepare(JSON.parse(preloadKey))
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
  }, [stageBridge, preloadKey]);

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
            characters: charactersRef.current,
          });
        } else {
          const res = await composeStudioFrame({
            ctx,
            project: proj,
            timeSec: timeRef.current,
            characters: charactersRef.current,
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
  }, []);

  // Redraws the still picture once per screen refresh, however many edits or
  // pointer moves ask for it.
  const renderStill = useCallback((scrubbing = false) => {
    pendingScrubRef.current = scrubbing;
    if (stillFrameRef.current) return;
    const draw = () => {
      stillFrameRef.current = 0;
      if (!playingRef.current) scheduleRender(true, 0, pendingScrubRef.current);
    };
    if (document.hidden) draw();
    else stillFrameRef.current = requestAnimationFrame(draw);
  }, [scheduleRender]);

  const pause = useCallback(() => {
    if (!playingRef.current) return;
    playingRef.current = false;
    setPlaying(false);
  }, []);

  const seekTo = useCallback((timeSec: number, { scrubbing = false, beatId = '' } = {}) => {
    const proj = projectRef.current;
    if (!proj) return;
    pause();
    timeRef.current = Math.max(0, Math.min(proj.meta.totalDuration || 0, timeSec));
    showPlayhead();
    const id = beatId || findBeatAtTime(proj, timeRef.current).beat?.id || '';
    selectBeat(id, { background: scrubbing });
    renderStill(scrubbing);
  }, [pause, renderStill, selectBeat, showPlayhead]);

  const seekToBeat = useCallback((beatId: string) => {
    setSelectedClipId('');
    const beat = projectRef.current?.beats.find(b => b.id === beatId);
    if (beat) seekTo(beat.speechStart ?? beat.startTime, { beatId });
  }, [seekTo]);

  const togglePlay = useCallback(() => {
    if (playingRef.current) {
      pause();
      return;
    }
    flushDrafts();
    const proj = projectRef.current;
    if (!proj) return;
    if (timeRef.current >= (proj.meta.totalDuration || 0) - 0.02) timeRef.current = 0;
    playingRef.current = true;
    setPlaying(true);
  }, [pause]);

  // Shows a freshly loaded project from its first line.
  const openProject = useCallback((next: KwsProject) => {
    releaseMedia();
    setSelectedClipId('');
    undoRef.current = [];
    redoRef.current = [];
    lastEditRef.current = { tag: '', at: 0 };
    setHistory({ undo: 0, redo: 0 });
    setDirty(false);
    setProject(next);
    selectedRef.current = '';
    const first = next.beats[0];
    seekTo(first?.speechStart || 0, { beatId: first?.id || '' });
  }, [seekTo, setProject]);

  const loadProjectById = useCallback(async (id: string) => {
    openProject((await api.getProject(id)).project);
  }, [openProject]);

  useEffect(() => {
    api.getPronunciation().then(res => setPronunciation(res.rules || [])).catch(() => {});
  }, []);

  useEffect(() => {
    refreshLists().then(list => {
      if (list.length > 0) return loadProjectById(list[0].id);
    }).catch(e => showToast(`初始化失败：${e}`));
  }, [refreshLists, loadProjectById, showToast]);

  useEffect(() => {
    if (project) timeRef.current = Math.min(timeRef.current, project.meta.totalDuration || 0);
    showPlayhead();
    renderStill();
  }, [project, catalog, stageBridge, renderTick, renderStill, showPlayhead]);

  useEffect(() => {
    showPlayhead(true);
  }, [pxPerSec, showPlayhead]);

  useEffect(() => {
    if (!playing) return;
    const voice = (audioPlayerRef.current ??= new Audio());
    const bgm = (bgmPlayerRef.current ??= Object.assign(new Audio(), { loop: true }));
    const swoosh = (transitionPlayerRef.current ??= Object.assign(new Audio(TRANSITION_SOUND.url), { preload: 'auto', volume: TRANSITION_SOUND.volume }));
    let voiceBeatId = '';
    let bgmStart = -1;
    let bgmFile = '';
    let soundsOf: KwsBeat[] | null = null;
    let sounds: Array<{ time: number }> = [];
    let spans: ReturnType<typeof bgmSpans> = [];
    let raf = 0;
    let lastTs = performance.now();
    fpsWindowStartRef.current = lastTs;
    fpsFrameCountRef.current = 0;

    const step = (now: number) => {
      const proj = projectRef.current;
      if (!proj || !playingRef.current) return;
      // Real time even when frames are slow, or the picture would fall behind the sound.
      const elapsed = Math.max(0, Math.min(0.5, (now - lastTs) / 1000));
      // Hair and clothes take smaller steps, which keeps them calm.
      const dt = Math.min(0.1, elapsed);
      lastTs = now;
      const from = timeRef.current;
      const time = from + elapsed;
      const total = proj.meta.totalDuration || 0;
      if (time >= total) {
        timeRef.current = total;
        showPlayhead();
        pause();
        return;
      }
      timeRef.current = time;
      showPlayhead(true);

      if (soundsOf !== proj.beats) {
        soundsOf = proj.beats;
        sounds = transitionSounds(proj.beats);
        spans = bgmSpans(proj);
      }

      const { beat, index } = findBeatAtTime(proj, time);
      if (beat) {
        setVolume(voice, beat.voiceVolume ?? 1);
        if (beat.background?.type === '2d' && mediaKind(beat.background.value) === 'video') {
          playMedia('video', 'background', beat.background.value, time - backgroundStart(proj.beats, index), 0, true);
        }
        selectBeat(beat.id, { background: true });
        const speech = beat.speechStart ?? beat.startTime;
        if (beat.voice?.audioUrl && !beat.voice.mocked && time >= speech && voiceBeatId !== beat.id) {
          voiceBeatId = beat.id;
          const offset = time - speech;
          if (offset < (beat.voice.durationSec || Infinity)) {
            voice.src = beat.voice.audioUrl;
            voice.currentTime = offset;
            voice.play().catch(() => {});
          }
        }
      }

      for (const clip of proj.clips || []) {
        if (!clip.src || (clip.kind !== 'audio' && clip.kind !== 'video')) continue;
        if (isClipActive(clip, time)) playMedia(clip.kind, clip.id, clip.src, time - clip.startTime + (clip.trimSec || 0), clip.volume ?? 1);
        else if (time < clip.startTime && clip.startTime - time < CLIP_LEAD_SEC) prepareMedia(clip.kind, clip.id, clip.src, clip.trimSec || 0);
      }
      pauseMedia();

      if (sounds.some(sound => sound.time >= from && sound.time < time)) {
        swoosh.currentTime = 0;
        swoosh.play().catch(() => {});
      }

      const span = spans.find(s => time >= s.start && time < s.end);
      if (!span) {
        if (!bgm.paused) bgm.pause();
        bgmStart = -1;
      } else {
        setVolume(bgm, span.volume);
        if (bgmStart !== span.start || bgmFile !== span.file) {
          bgmStart = span.start;
          bgmFile = span.file;
          const offset = time - span.start;
          const begin = () => {
            bgm.currentTime = bgm.duration > 0 ? offset % bgm.duration : 0;
            if (playingRef.current) bgm.play().catch(() => {});
          };
          if (bgm.getAttribute('src') !== span.file) {
            bgm.onloadedmetadata = begin;
            bgm.src = span.file;
          } else if (bgm.readyState > 0) begin();
        }
      }

      scheduleRender(false, dt, false);
      raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      for (const player of [voice, bgm, swoosh]) player.pause();
      pauseMedia(true);
      fpsWindowStartRef.current = 0;
      fpsFrameCountRef.current = 0;
      if (fpsDisplayRef.current) fpsDisplayRef.current.textContent = '';
      renderStill();
    };
  }, [playing, pause, renderStill, scheduleRender, selectBeat, showPlayhead]);

  const noteHistory = useCallback(() => {
    setHistory({ undo: undoRef.current.length, redo: redoRef.current.length });
    setDirty(true);
  }, []);

  const commitProject = useCallback((updater: (prev: KwsProject) => KwsProject, tag = '') => {
    const prev = projectRef.current;
    if (!prev) return;
    const changed = updater(prev);
    if (changed === prev) return;
    const now = performance.now();
    const last = lastEditRef.current;
    if (!tag || last.tag !== tag || now - last.at > SAME_EDIT_MS) {
      undoRef.current = [...undoRef.current.slice(1 - UNDO_STEPS), prev];
    }
    lastEditRef.current = { tag, at: now };
    redoRef.current = [];
    setProject(localReflow(changed));
    noteHistory();
  }, [noteHistory, setProject]);

  const changeBeat = useCallback((beatId: string, updater: (beat: KwsBeat) => KwsBeat, tag?: string) => {
    commitProject(p => ({ ...p, beats: p.beats.map(b => (b.id === beatId ? updater(b) : b)) }), tag);
  }, [commitProject]);

  const changeClip = useCallback((id: string, patch: Partial<KwsClip>, tag?: string) => {
    commitProject(p => ({
      ...p,
      clips: (p.clips || []).map(c => (c.id !== id ? c : {
        ...c, ...patch, ...(patch.startTime === undefined ? {} : anchorAt(p.beats, patch.startTime)),
      })),
    }), tag);
  }, [commitProject]);

  const handleMoveClip = useCallback((id: string, startSec: number) => {
    const clip = projectRef.current?.clips?.find(c => c.id === id);
    const last = (projectRef.current?.meta.totalDuration || 0) - 0.1;
    // The length is fixed from now on: it must not follow the line it lands in.
    if (clip) changeClip(id, { startTime: Math.max(0, Math.min(last, startSec)), durationSec: clip.length }, `${id}-move`);
  }, [changeClip]);

  const handleDeleteClip = useCallback((id: string) => {
    commitProject(p => ({ ...p, clips: (p.clips || []).filter(c => c.id !== id) }));
    setSelectedClipId(prev => (prev === id ? '' : prev));
  }, [commitProject]);

  const handleRaiseClip = useCallback((id: string) => {
    commitProject(p => ({ ...p, clips: [...(p.clips || [])].sort((a, b) => Number(a.id === id) - Number(b.id === id)) }));
  }, [commitProject]);

  const handlePickClip = useCallback((clip: KwsClip, seek: boolean) => {
    setSelectedClipId(clip.id);
    if (seek && !isClipActive(clip, timeRef.current)) seekTo(clip.startTime);
  }, [seekTo]);

  const handleAddSubtitle = useCallback(() => {
    const beat = projectRef.current?.beats.find(b => b.id === selectedRef.current);
    if (!beat) return;
    commitProject(p => {
      const above = (p.clips || []).filter(c => c.kind === 'text' && c.beatId === beat.id).length;
      const clip: KwsClip = {
        id: newClipId(), kind: 'text', beatId: beat.id, offsetSec: 0, startTime: 0, length: 0,
        text: '新字幕', speaker: beat.speaker, x: 0.5, y: Math.max(0.1, DEFAULT_TEXT_Y - above * 0.1), scale: 1,
      };
      return { ...p, clips: [...(p.clips || []), clip] };
    });
    setInspectorTab('line');
    seekToBeat(beat.id);
  }, [commitProject, seekToBeat]);

  const handleVoiceVolume = useCallback((beatId: string, voiceVolume: number) => {
    changeBeat(beatId, b => ({ ...b, voiceVolume }), `${beatId}:voice-volume`);
  }, [changeBeat]);
  const handleMusicVolume = useCallback((beatId: string, volume: number) => {
    changeBeat(beatId, b => ({ ...b, bgm: { ...b.bgm, volume } }), `${beatId}:bgm-volume`);
  }, [changeBeat]);
  const handleShareVoiceVolume = useCallback((voiceVolume: number) => {
    commitProject(p => ({ ...p, beats: p.beats.map(b => ({ ...b, voiceVolume })) }));
    showToast('所有句子的配音音量已统一');
  }, [commitProject, showToast]);
  const handleShareFilterStrength = useCallback((filter: FilterKind, filterStrength: number) => {
    commitProject(p => ({ ...p, beats: p.beats.map(b => (b.filter === filter ? { ...b, filterStrength } : b)) }));
    showToast('暗角强度已统一');
  }, [commitProject, showToast]);

  const handleShareBackground = useCallback(() => {
    flushDrafts();
    const beats = projectRef.current?.beats || [];
    const background = (beats.find(b => b.id === selectedRef.current) || beats[0])?.background;
    if (!background?.value) return;
    commitProject(p => ({ ...p, beats: p.beats.map(b => ({ ...b, background: { ...b.background, type: background.type, value: background.value } })) }));
    showToast('全部句子已换成当前背景，可以撤销');
  }, [commitProject, showToast]);

  const travel = useCallback((from: React.RefObject<KwsProject[]>, to: React.RefObject<KwsProject[]>) => {
    flushDrafts();
    const current = projectRef.current;
    const next = from.current.at(-1);
    if (!current || !next) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, current];
    lastEditRef.current = { tag: '', at: 0 };
    setProject(next);
    noteHistory();
    if (!next.beats.some(b => b.id === selectedRef.current)) seekTo(timeRef.current);
  }, [noteHistory, seekTo, setProject]);

  const handleUndo = useCallback(() => travel(undoRef, redoRef), [travel]);
  const handleRedo = useCallback(() => travel(redoRef, undoRef), [travel]);

  const handleSave = useCallback(async () => {
    flushDrafts();
    const sent = projectRef.current;
    if (!sent) return;
    try {
      const { project: saved } = await api.saveProject(sent.id, sent);
      // Keep what was edited while the file was being written.
      if (projectRef.current === sent) {
        setProject(saved);
        setDirty(false);
      }
      await refreshLists();
      showToast('工程已保存');
    } catch (e) {
      showToast(`保存失败：${e}`);
    }
  }, [refreshLists, setProject, showToast]);

  const stepBeat = useCallback((dir: -1 | 1) => {
    const beats = projectRef.current?.beats || [];
    const next = beats[beats.findIndex(b => b.id === selectedRef.current) + dir];
    if (next) seekToBeat(next.id);
  }, [seekToBeat]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const isSlider = el instanceof HTMLInputElement && el.type === 'range';
      const isTyping = el.isContentEditable || ['TEXTAREA', 'SELECT'].includes(el.tagName)
        || (el instanceof HTMLInputElement && !['range', 'checkbox', 'button'].includes(el.type));
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 's') {
          e.preventDefault();
          void handleSave();
        } else if ((key === 'z' || key === 'y') && !isTyping) {
          e.preventDefault();
          if (key === 'y' || e.shiftKey) handleRedo();
          else handleUndo();
        }
        return;
      }
      if (isTyping || settingsOpen || exportOpen || scriptOpen || notice) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) togglePlay();
      } else if (selectedClipId && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        handleDeleteClip(selectedClipId);
      } else if (selectedClipId && e.key === 'Escape') {
        setSelectedClipId('');
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !isSlider) {
        e.preventDefault();
        const frame = 1 / (projectRef.current?.meta.fps || 60);
        seekTo(timeRef.current + (e.key === 'ArrowLeft' ? -frame : frame));
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (isSlider) return;
        e.preventDefault();
        stepBeat(e.key === 'ArrowUp' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exportOpen, handleDeleteClip, selectedClipId, handleRedo, handleSave, handleUndo, notice, scriptOpen, seekTo, settingsOpen, stepBeat, togglePlay]);

  const selectedBeat = useMemo(
    () => project?.beats.find(b => b.id === selectedBeatId) || project?.beats[0] || null,
    [project, selectedBeatId]
  );

  const handleAddBeat = useCallback(() => {
    const proj = projectRef.current;
    if (!proj) return;
    const idx = proj.beats.findIndex(b => b.id === selectedRef.current);
    const ref = proj.beats[idx] || proj.beats[proj.beats.length - 1];
    const newBeat: KwsBeat = {
      id: `b${String(Date.now()).slice(-8)}`,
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
      pauseAfterSec: proj.meta.defaultPauseSec ?? 0.35,
      startTime: 0,
      speechStart: 0,
      speechDuration: 1.8,
      duration: 2.15,
    };
    commitProject(p => ({ ...p, beats: insertAt(p.beats, idx >= 0 ? idx + 1 : p.beats.length, newBeat) }));
    seekToBeat(newBeat.id);
  }, [commitProject, seekToBeat]);

  const handleDuplicateBeat = useCallback((beatId: string) => {
    const source = projectRef.current?.beats.find(b => b.id === beatId);
    if (!source) return;
    const copy = { ...structuredClone(source), id: `b${String(Date.now()).slice(-8)}`, voice: undefined };
    commitProject(p => ({
      ...p,
      beats: insertAt(p.beats, p.beats.indexOf(source) + 1, copy),
      clips: (p.clips || []).flatMap(c => (c.kind === 'text' && c.beatId === beatId ? [c, { ...c, id: newClipId(), beatId: copy.id }] : [c])),
    }));
    seekToBeat(copy.id);
  }, [commitProject, seekToBeat]);

  const handleDeleteBeat = useCallback((beatId: string) => {
    const beats = projectRef.current?.beats || [];
    const idx = beats.findIndex(b => b.id === beatId);
    if (idx < 0 || beats.length <= 1) return;
    const neighbour = beats[idx + 1] || beats[idx - 1];
    commitProject(p => ({
      ...p,
      beats: p.beats.filter(b => b.id !== beatId),
      // Imported files stay where they are; the subtitles belong to the line.
      clips: (p.clips || []).filter(c => c.kind !== 'text' || c.beatId !== beatId),
    }));
    seekToBeat(neighbour.id);
  }, [commitProject, seekToBeat]);

  const handleMoveBeat = useCallback((beatId: string, dir: -1 | 1) => {
    commitProject(p => {
      const idx = p.beats.findIndex(b => b.id === beatId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= p.beats.length) return p;
      const next = [...p.beats];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...p, beats: next };
    });
    seekToBeat(beatId);
  }, [commitProject, seekToBeat]);

  // One job at a time. `run` reports progress and ends early once the signal is aborted.
  const startJob = useCallback(async (
    kind: Job['kind'],
    total: number,
    run: (report: (patch: Partial<Job>) => void, signal: AbortSignal) => Promise<void>,
  ) => {
    if (jobAbortRef.current) return;
    const abort = new AbortController();
    jobAbortRef.current = abort;
    setJob({ kind, total, done: 0, step: 1, detail: '', startedAt: Date.now() });
    try {
      await run(patch => setJob(prev => prev && { ...prev, ...patch }), abort.signal);
    } finally {
      jobAbortRef.current = null;
      setJob(null);
    }
  }, []);

  // Voices the given lines, or the whole script. Only a single line is made anew when it already has this voice.
  const handleVoice = useCallback(async (beatId = '') => {
    flushDrafts();
    const proj = projectRef.current;
    if (!proj) return;
    const speechOf = (b: KwsBeat) => (b.ttsText || b.text).trim();
    const wanted = orderBeatsForBatchSynthesis(proj.beats.filter(b => speechOf(b) && (beatId
      ? b.id === beatId
      : b.speaker !== 'narrator' || b.ttsText)));
    if (!wanted.length) {
      showToast('还没有可以配音的台词');
      return;
    }
    await startJob('voice', wanted.length, async (report, signal) => {
      const voices = new Map<string, { of: KwsBeat; voice: KwsBeat['voice'] }>();
      const failed: string[] = [];
      let stoppedBy: unknown = null;
      for (const [index, beat] of wanted.entries()) {
        if (signal.aborted || projectRef.current?.id !== proj.id) break;
        const number = proj.beats.indexOf(beat) + 1;
        report({ done: index, detail: `第 ${number} 句 · ${speakerName(beat)}` });
        try {
          const res = await api.synthesizeLine({
            projectId: proj.id,
            beatId: beat.id,
            speaker: beat.speaker,
            displayText: beat.text,
            ttsText: beat.ttsText,
            caption: beat.irodoriCaption,
            force: Boolean(beatId),
          }, signal);
          // A new take has the same file name, so the address must change for the browser to load it.
          const known = beat.voice?.audioUrl || '';
          const audioUrl = !res.cached ? `${res.audioUrl}?take=${Date.now()}` : known.startsWith(res.audioUrl) ? known : res.audioUrl;
          voices.set(beat.id, {
            of: beat,
            voice: {
              status: res.mocked ? 'mock' : 'ready',
              audioRelPath: res.audioRelPath,
              audioUrl,
              durationSec: res.durationSec,
              lipCurve: res.lipCurve,
              fingerprint: res.fingerprint,
              mocked: res.mocked,
              spokenText: res.spokenText,
              voiceId: res.voiceId,
            },
          });
        } catch (e) {
          if (signal.aborted) break;
          const code = e instanceof ApiError ? e.code : '';
          // The next line would fail the same way, after the same wait.
          if (code !== 'tts-failed') {
            stoppedBy = e;
            break;
          }
          failed.push(`第 ${number} 句（${speakerName(beat)}）：${errorText(e)}`);
        }
      }

      if (projectRef.current?.id !== proj.id) {
        showToast('切换了工程，配音已停止');
        return;
      }
      if (voices.size) {
        commitProject(p => ({
          ...p,
          beats: p.beats.map(b => {
            const made = voices.get(b.id);
            // The line may have been rewritten while its voice was being made.
            return made && speechOf(b) === speechOf(made.of) && b.speaker === made.of.speaker ? { ...b, voice: made.voice } : b;
          }),
        }));
        if (!beatId) await handleSave();
      }

      const made = [...voices.values()];
      const mocked = made.filter(v => v.voice?.mocked).length;
      if (stoppedBy || failed.length) {
        const code = stoppedBy instanceof ApiError ? stoppedBy.code : '';
        const kept = made.length ? `\n\n已完成的 ${made.length} 句已经保留，再点一次会接着配剩下的。` : '';
        if (code === 'voicevox-offline' || code === 'voicevox-timeout') {
          setNotice({
            title: code === 'voicevox-offline' ? 'VOICEVOX 没有打开' : 'VOICEVOX 超时了',
            message: `${errorText(stoppedBy)}\n请先打开 VOICEVOX 软件，等它启动完再回来配音。${kept}`,
            settings: { tab: 'tts', label: '去设置检查' },
          });
        } else if (code === 'tts-offline' || code === 'tts-timeout') {
          setNotice({
            title: code === 'tts-offline' ? '本地 TTS 服务没有启动' : '本地 TTS 服务超时了',
            message: errorText(stoppedBy)
              + (code === 'tts-offline' ? '\n请到设置里启动服务，再回来配音。' : '\n第一次配音要加载模型，会比较慢，可以稍等再试。还是不行的话，请到设置里检查服务。')
              + kept,
            settings: { tab: 'tts', label: code === 'tts-offline' ? '去设置启动' : '去设置检查' },
          });
        } else if (stoppedBy) {
          setNotice({ title: '配音失败', message: errorText(stoppedBy) + kept });
        } else {
          setNotice({
            title: `${failed.length} 句配音失败`,
            message: `${failed.slice(0, 6).join('\n')}${failed.length > 6 ? `\n……另有 ${failed.length - 6} 句` : ''}\n\n请检查设置里的服务和角色 Voice ID。`,
            settings: { tab: 'tts', label: '去设置检查' },
          });
        }
      } else if (signal.aborted) {
        showToast(made.length ? `已停止，完成的 ${made.length} 句已保留` : '已停止配音');
      } else if (mocked) {
        showToast(ttsConfig?.mode === 'irodori'
          ? `${mocked} 句没连上 TTS 服务，先用了没有声音的占位`
          : `占位配音完成 ${made.length} 句，没有声音；要出声请在设置里切换配音模式`);
      } else {
        showToast(`配音完成：${made.length} 句`);
      }
    });
  }, [commitProject, handleSave, showToast, speakerName, startJob, ttsConfig?.mode]);

  // Translates one line, or every line whose Japanese is missing or out of date.
  const handleTranslate = useCallback(async (beatId = '') => {
    flushDrafts();
    const proj = projectRef.current;
    if (!proj) return;
    const wanted = proj.beats.filter(b => b.text.trim() && (beatId
      ? b.id === beatId
      : b.speaker !== 'narrator' && (!b.ttsText.trim() || (b.ttsSourceText !== undefined && b.ttsSourceText !== b.text))));
    if (!wanted.length) {
      showToast('每句都已有日语台词；要重译某一句，请在右侧“对白”里操作');
      return;
    }
    await startJob('translate', wanted.length, async (report, signal) => {
      const done = new Map<string, { text: string; ja: string; notes: string[] }>();
      let asked = 0;
      let failure = '';
      try {
        if (!(await api.getTranslateConfig()).config.ready) {
          openSettings('translate');
          showToast('请先设置翻译服务');
          return;
        }
        while (asked < wanted.length && !signal.aborted && projectRef.current?.id === proj.id) {
          const part = wanted.slice(asked, asked + TRANSLATE_STEP);
          const first = proj.beats.indexOf(part[0]) + 1;
          const last = proj.beats.indexOf(part[part.length - 1]) + 1;
          report({ done: asked, step: part.length, detail: first === last ? `第 ${first} 句 · ${speakerName(part[0])}` : `第 ${first}–${last} 句` });
          const res = await api.translate({
            beats: proj.beats.map(b => ({ ...b, ttsText: done.get(b.id)?.ja ?? b.ttsText })),
            beatIds: part.map(b => b.id),
          }, signal);
          for (const line of res.results) done.set(line.beatId, line);
          asked += part.length;
        }
      } catch (e) {
        if (!signal.aborted) failure = errorText(e);
      }

      if (projectRef.current?.id !== proj.id) {
        showToast('切换了工程，翻译已停止');
        return;
      }
      if (done.size) {
        const before = new Map(wanted.map(b => [b.id, b.ttsText]));
        commitProject(p => ({
          ...p,
          beats: p.beats.map(b => {
            const line = done.get(b.id);
            // Japanese typed in the meantime wins.
            return line && b.ttsText === before.get(b.id) ? { ...b, ttsText: line.ja, ttsSourceText: line.text } : b;
          }),
        }));
      }
      if (failure) {
        setNotice({
          title: '翻译失败',
          message: failure + (done.size ? `\n\n已译好的 ${done.size} 句已经保留，再点一次会接着翻译剩下的。` : ''),
          settings: { tab: 'translate', label: '去设置检查' },
        });
        return;
      }
      const missing = asked - done.size;
      const odd = [...done].filter(([, line]) => line.notes.length);
      showToast([
        signal.aborted ? `已停止，译好的 ${done.size} 句已保留` : beatId ? '已译成日语' : `已翻译 ${done.size} 句`,
        missing > 0 ? `${missing} 句没有译出` : '',
        odd.length ? (beatId ? `请检查：${odd[0][1].notes.join('；')}` : `请检查第 ${odd.map(([id]) => proj.beats.findIndex(b => b.id === id) + 1).join('、')} 句的口吻`) : '',
      ].filter(Boolean).join('，'));
    });
  }, [commitProject, openSettings, showToast, speakerName, startJob]);

  const handleNewProject = async () => {
    const title = window.prompt('输入新怪文书工程名称：', '新的初星怪文书');
    if (!title?.trim()) return;
    const { project: created } = await api.compileScript({
      title: title.trim(),
      script: `[藤田琴音|mot_all_chr_cmmn_glad-b-001_in_f|mot_all_chr_fktn_koufun-001_in_b] 制作人！新剧本开拍啦！ || プロデューサー！新しい脚本の撮影開始だよ！ || 明るく元気な声。`,
      save: true,
    });
    await refreshLists();
    openProject(created);
    showToast(`已创建：${created.meta.title}`);
  };

  const handleUploadMedia = useCallback(async (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', file: File) => {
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
  }, [showToast]);


  // Puts assets on the timeline, one after the other.
  const addAssets = useCallback(async (assets: MediaAsset[], timeSec: number, point?: { x: number; y: number }) => {
    const beats = projectRef.current?.beats;
    if (!beats?.length) return;
    const total = projectRef.current?.meta.totalDuration || 0;
    let start = Math.max(0, Math.min(total - 0.1, timeSec));
    const added: KwsClip[] = [];
    for (const { kind, url, name } of assets) {
      const sourceSec = kind === 'image' ? 0 : await readDuration(kind, url);
      if (kind !== 'image' && !sourceSec) {
        setNotice({ title: '这个文件播放不了', message: `${name}\n编码格式不受支持。请先转成 H.264 的 MP4（视频）或 MP3 / WAV（音频）再导入。` });
        continue;
      }
      const clip: KwsClip = {
        id: newClipId(), kind, src: url, name, ...anchorAt(beats, start), startTime: start, length: 0, durationSec: sourceSec || NEW_IMAGE_SEC,
        ...(sourceSec ? { sourceSec, trimSec: 0, volume: 1 } : {}),
        ...(kind === 'audio' ? {} : { fit: kind === 'video' ? 'cover' as const : 'free' as const, x: point?.x ?? 0.5, y: point?.y ?? 0.5, scale: 1 }),
      };
      added.push(clip);
      start += clip.durationSec!;
    }
    if (!added.length) return;
    commitProject(p => ({ ...p, clips: [...(p.clips || []), ...added] }));
    setSelectedClipId(added[0].id);
  }, [commitProject]);

  const handleImport = useCallback(async (files: File[]): Promise<MediaAsset[]> => {
    const wanted = files.filter(file => mediaKind(file.name));
    if (files.length && !wanted.length) {
      showToast('只能导入视频、图片和音频文件');
      return [];
    }
    if (!wanted.length) return [];
    setLibraryTab('media');
    showToast(`正在导入 ${wanted.length} 个文件…`);
    const assets: MediaAsset[] = [];
    try {
      for (const file of wanted) assets.push(await api.importMedia(file));
      showToast(`已导入 ${assets.length} 个素材`);
    } catch (e) {
      setNotice({ title: '导入失败', message: errorText(e) });
    }
    setMedia((await api.getMedia()).media);
    return assets;
  }, [showToast]);

  const handleAddAsset = useCallback((asset: MediaAsset) => void addAssets([asset], timeRef.current), [addAssets]);
  const handleAssetBackground = useCallback((asset: MediaAsset) => {
    changeBeat(selectedRef.current, b => ({ ...b, background: { ...b.background, type: '2d', value: asset.url } }));
    showToast('已设为当前句的背景');
  }, [changeBeat, showToast]);
  const handleApplyBackground = useCallback((type: '2d' | '3d', value: string, name: string) => {
    changeBeat(selectedRef.current, b => ({ ...b, background: { ...b.background, type, value } }));
    showToast(`当前句的背景：${name}`);
  }, [changeBeat, showToast]);
  // Copies pictures into the library. A single one is used right away.
  const handleImportBackgrounds = useCallback(async (picked: FolderFile[]) => {
    const wanted = picked.filter(({ file }) => mediaKind(file.name) === 'image');
    if (!wanted.length) {
      if (picked.length) setNotice({ title: '没有可导入的图片', message: '背景支持 PNG、JPG、WebP、GIF、BMP 和 AVIF。' });
      return;
    }
    if (jobAbortRef.current) {
      showToast('请等当前任务完成后再导入');
      return;
    }
    await startJob('import', wanted.length, async (report, signal) => {
      let added = 0;
      let known = 0;
      let single: { url: string; name: string } | null = null;
      const failed: string[] = [];
      for (const [index, { file, folder }] of wanted.entries()) {
        if (signal.aborted) break;
        report({ done: index, detail: file.name });
        try {
          const asset = await api.importBackground(file, folder);
          if (asset.known) known += 1;
          else added += 1;
          single = asset;
        } catch (e) {
          failed.push(`${file.name}：${errorText(e)}`);
        }
      }
      setMedia((await api.getMedia()).media);
      if (single && wanted.length === 1) handleApplyBackground('2d', single.url, single.name);
      const other = picked.length - wanted.length;
      const summary = [`导入了 ${added} 张背景`, known && `${known} 张已经在库里`, other && `跳过 ${other} 个非图片文件`].filter(Boolean).join('，');
      if (failed.length) setNotice({ title: '有图片没有导入', message: `${summary}。${failed.length} 张失败：\n${failed.slice(0, 8).join('\n')}` });
      else showToast(summary);
    });
  }, [handleApplyBackground, showToast, startJob]);

  /** Removes imported backgrounds. Those that a project uses stay. */
  const handleDeleteBackgrounds = useCallback(async (items: Array<{ url: string; name: string }>, label: string) => {
    const doc = JSON.stringify(projectRef.current);
    const free = items.filter(item => !doc.includes(JSON.stringify(item.url)));
    const used = items.length - free.length;
    if (!free.length) {
      setNotice({ title: '背景正在使用', message: `“${label}”还在当前工程里，请先给那一句换一张背景。` });
      return;
    }
    if (!window.confirm(`从背景库删除${items.length > 1 ? `“${label}”里的 ${free.length} 张图片` : `“${label}”`}？你电脑上的原文件不受影响。`)) return;
    let kept = used;
    for (const item of free) await api.deleteMedia(item.url).catch(() => { kept += 1; });
    setMedia((await api.getMedia()).media);
    showToast(kept ? `已删除 ${items.length - kept} 张，${kept} 张还在工程里使用` : `已删除 ${items.length} 张`);
  }, [showToast]);
  const handleDeleteAsset = useCallback(async (asset: MediaAsset) => {
    if (JSON.stringify(projectRef.current).includes(JSON.stringify(asset.url))) {
      setNotice({ title: '素材正在使用', message: `“${asset.name}”还在当前工程里，请先从时间轴或背景里移除。` });
      return;
    }
    if (!window.confirm(`从素材库删除“${asset.name}”？你电脑上的原文件不受影响。`)) return;
    try {
      await api.deleteMedia(asset.url);
      setMedia((await api.getMedia()).media);
    } catch (e) {
      setNotice({ title: '删除失败', message: errorText(e) });
    }
  }, []);

  // Files from the desktop, or assets from the panel, dropped anywhere on the window.
  const dropsAllowed = Boolean(project) && !settingsOpen && !exportOpen && !scriptOpen;
  useEffect(() => {
    const carries = (e: DragEvent, type: string) => Boolean(e.dataTransfer?.types.includes(type));
    const accepts = (e: DragEvent) => carries(e, 'Files') || carries(e, ASSET_DRAG_TYPE);
    const onDragOver = (e: DragEvent) => {
      if (!accepts(e)) return;
      // Also keeps the window from opening the file.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = dropsAllowed ? 'copy' : 'none';
      setReceiving(dropsAllowed);
    };
    const onDragLeave = (e: DragEvent) => { if (!e.relatedTarget) setReceiving(false); };
    const onEnd = () => setReceiving(false);
    const onDrop = async (e: DragEvent) => {
      if (!accepts(e)) return;
      e.preventDefault();
      setReceiving(false);
      if (!dropsAllowed || !e.dataTransfer) return;
      const target = e.target as HTMLElement;
      const inner = target.closest('.timeline-body')?.querySelector('.tl-inner')?.getBoundingClientRect();
      const view = target.closest('.viewport')?.getBoundingClientRect();
      const { clientX, clientY } = e;
      const dragged = e.dataTransfer.getData(ASSET_DRAG_TYPE);
      if (target.closest('[data-drop="background"]')) {
        if (!dragged) await handleImportBackgrounds(await droppedFiles(e.dataTransfer));
        return;
      }
      const files = [...e.dataTransfer.files];
      const assets: MediaAsset[] = dragged ? [JSON.parse(dragged)] : await handleImport(files);
      if (inner) await addAssets(assets, (clientX - inner.left) / pxPerSecRef.current);
      else if (view) await addAssets(assets, timeRef.current, { x: (clientX - view.left) / view.width, y: (clientY - view.top) / view.height });
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragend', onEnd);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragend', onEnd);
      window.removeEventListener('drop', onDrop);
    };
  }, [addAssets, dropsAllowed, handleImport, handleImportBackgrounds]);

  // Clips can be picked up right in the picture.
  const handleViewportPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const view = e.currentTarget.getBoundingClientRect();
    const id = clipAtPoint((e.clientX - view.left) / view.width, (e.clientY - view.top) / view.height);
    setSelectedClipId(id);
    const clip = projectRef.current?.clips?.find(c => c.id === id);
    if (!clip || clip.fit === 'cover') return;
    const from = { x: clip.x ?? 0.5, y: clip.y ?? (clip.kind === 'text' ? DEFAULT_TEXT_Y : 0.5) };
    const inside = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 1000) / 1000;
    pause();
    trackPointer(e, (dx, dy) => {
      changeClip(id, { x: inside(from.x + dx / view.width), y: inside(from.y + dy / view.height) }, `${id}-place`);
    }, () => {});
  };
  const handleViewportWheel = (e: React.WheelEvent) => {
    const clip = projectRef.current?.clips?.find(c => c.id === selectedClipId);
    if (!clip || clip.kind === 'audio' || clip.fit === 'cover') return;
    const scale = Math.max(0.2, Math.min(3, (clip.scale || 1) * (e.deltaY < 0 ? 1.06 : 1 / 1.06)));
    changeClip(clip.id, { scale: Math.round(scale * 100) / 100 }, `${clip.id}-scale`);
  };

  const handlePreviewAudio = useCallback((url: string) => {
    pause();
    const player = (audioPlayerRef.current ??= new Audio());
    player.src = url;
    setVolume(player, 1);
    player.play().catch(() => {});
  }, [pause]);

  const setCamera = useCallback((pose: KwsBeat['customCamera']) => {
    changeBeat(selectedRef.current, b => ({
      ...b,
      customCamera: pose,
      manualOverrides: { ...(b.manualOverrides || {}), camera: Boolean(pose) },
    }));
  }, [changeBeat]);

  const handleCaptureCamera = useCallback(() => {
    const pose = stageBridgeRef.current?.getCurrentCameraPose();
    if (!pose) {
      showToast('当前尚未激活 3D 机位');
      return;
    }
    setCamera(pose);
    showToast('已记录当前机位');
  }, [setCamera, showToast]);

  const handleResetCamera = useCallback(() => setCamera(null), [setCamera]);

  const handleApplyAsset = useCallback((kind: AssetKind, value: string, actorIndex: number) => {
    changeBeat(selectedRef.current, b => {
      if (kind === 'sticker') {
        return { ...b, props: [...(b.props || []), { id: `stk-${Date.now()}`, src: value, x: 0.82, y: 0.30, scale: 0.78, anim: 'pop' }] };
      }
      return { ...b, actors: b.actors.map((a, i) => (i === actorIndex ? { ...a, [kind === 'body' ? 'cue' : 'face']: value } : a)) };
    });
  }, [changeBeat]);

  const handleScrub = useCallback((timeSec: number, done: boolean) => seekTo(timeSec, { scrubbing: !done }), [seekTo]);
  const handlePick = useCallback((beatId: string, timeSec: number) => {
    setSelectedClipId('');
    seekTo(timeSec, { beatId });
  }, [seekTo]);
  const handlePickMusic = useCallback((beatId: string) => {
    setInspectorTab('audio');
    seekToBeat(beatId);
  }, [seekToBeat]);
  const handlePickTransition = useCallback((beatId: string) => {
    const beat = projectRef.current?.beats.find(b => b.id === beatId);
    if (!beat) return;
    setSelectedClipId('');
    setInspectorTab('picture');
    seekTo(beat.startTime, { beatId });
  }, [seekTo]);
  const openScript = useCallback(() => { flushDrafts(); setScriptOpen(true); }, []);

  const resizeTimeline = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = timelineHeight;
    let height = startHeight;
    const onMove = (ev: PointerEvent) => {
      height = Math.round(Math.max(170, Math.min(window.innerHeight - 320, startHeight + startY - ev.clientY)));
      setTimelineHeight(height);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      localStorage.setItem(TIMELINE_HEIGHT_KEY, String(height));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const selectedClip = project?.clips?.find(c => c.id === selectedClipId);
  const beatSubtitles = useMemo(
    () => (project?.clips || []).filter(c => c.kind === 'text' && c.beatId === selectedBeat?.id),
    [project?.clips, selectedBeat?.id],
  );

  const setMeta = (patch: Partial<KwsProject['meta']>) => commitProject(p => ({ ...p, meta: { ...p.meta, ...patch } }));
  const isAdvSubtitle = project?.meta.subtitleStyle === 'game-adv';
  const zoomBy = (factor: number) => setPxPerSec(v => Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v * factor))));

  return (
    <div className={`kws-shell${receiving ? ' receiving' : ''}`} style={{ '--timeline-height': `${timelineHeight}px` } as React.CSSProperties}>
      <header className="topbar">
        <div className="brand"><div className="brand-mark">✦</div>初星怪文书工坊</div>
        <select className="select top-project" value={project?.id || ''} onChange={e => void loadProjectById(e.target.value)} title="切换工程">
          {projects.map(p => <option key={p.id} value={p.id}>{p.title}（{p.beatCount} 句）</option>)}
        </select>
        <button className="icon-button" onClick={handleNewProject} title="新建工程"><Plus size={16} /></button>
        <button className="icon-button" onClick={handleSave} title="保存 (Ctrl+S)"><Save size={15} /></button>
        <span className="save-state">{dirty ? '未保存' : '已保存'}</span>

        <div className="top-actions">
          <button className="top-button" onClick={() => void handleTranslate()} disabled={Boolean(job) || !project} title="把还没有日语台词的句子按角色口吻译成日语">
            <Languages size={14} /> {job?.kind === 'translate' ? '翻译中…' : '全部翻译'}
          </button>
          <button className="top-button" onClick={() => void handleVoice()} disabled={Boolean(job) || !project}>
            <Mic size={14} /> {job?.kind === 'voice' ? '配音中…' : `全部配音${ttsConfig?.mode === 'irodori' ? '' : '（占位）'}`}
          </button>
          <button className="icon-button" onClick={() => openSettings('tts')} title="设置"><Settings size={16} /></button>
          <button className="top-button primary" onClick={() => { flushDrafts(); pause(); setExportOpen(true); }} disabled={!project}>
            <Film size={14} /> 导出
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="left-panel panel">
          <div className="panel-tabs">
            {LIBRARY_TABS.map(t => (
              <button key={t.id} className={t.id === libraryTab ? 'active' : ''} onClick={() => setLibraryTab(t.id)}>{t.label}</button>
            ))}
          </div>
          {libraryTab === 'beats' ? (
            <BeatList
              beats={project?.beats || []}
              selectedBeatId={selectedBeat?.id || ''}
              characters={catalog?.characters || []}
              onSelect={seekToBeat}
              onAdd={handleAddBeat}
              onDuplicate={handleDuplicateBeat}
              onDelete={handleDeleteBeat}
              onMove={handleMoveBeat}
              onOpenScriptImport={openScript}
            />
          ) : libraryTab === 'background' ? (
            <BackgroundPanel
              catalog={catalog}
              media={media}
              current={selectedBeat?.background}
              onApply={handleApplyBackground}
              onApplyToAll={handleShareBackground}
              importing={Boolean(job)}
              onImport={handleImportBackgrounds}
              onDelete={handleDeleteBackgrounds}
            />
          ) : libraryTab === 'media' ? (
            <MediaPanel
              assets={media?.external || NO_ASSETS}
              onImport={handleImport}
              onAdd={handleAddAsset}
              onUseAsBackground={handleAssetBackground}
              onDelete={handleDeleteAsset}
            />
          ) : (
            <AssetBrowser kind={libraryTab} catalog={catalog} actors={selectedBeat?.actors || []} onApply={handleApplyAsset} />
          )}
        </aside>

        <main className="center panel">
          <div className="preview-head">
            <span className="preview-title">预览</span>
            <span className="stage-state" title={packInfo}>
              <i className={stageStatus.phase === 'error' ? 'error' : stageStatus.phase === 'ready' ? '' : 'busy'} />
              {stageStatus.message}
            </span>
            <span ref={fpsDisplayRef} className="fps" />
            <div className="preview-tools">
              <label className="switch-label">名牌
                <input type="checkbox" className="switch" checked={Boolean(project?.meta.showSpeakerTagOnPill)} onChange={e => setMeta({ showSpeakerTagOnPill: e.target.checked })} />
              </label>
              <button className="text-button" onClick={() => setMeta({ subtitleStyle: isAdvSubtitle ? 'bilibili-pill' : 'game-adv' })} title="切换字幕样式">
                <Subtitles size={14} /> {isAdvSubtitle ? '游戏对话框' : '圆角字幕'}
              </button>
              <button className="icon-button" onClick={() => renderStill()} title="刷新画面"><RefreshCw size={14} /></button>
            </div>
          </div>

          <section className="preview-area">
            <div ref={viewportRef} className="viewport" onPointerDown={handleViewportPointer} onWheel={handleViewportWheel}>
              {!unityActive && (
                <>
                  <canvas ref={bgCanvasRef} width={1280} height={720} className="stage-layer" style={{ zIndex: 0 }} />
                  {/* Same-origin 3D WebGL engine host (used whenever Unity is not active) */}
                  <iframe ref={iframeRef} src="/engine/stage-host.html" title="Gakumas 3D Engine" className="stage-layer" style={{ zIndex: 1, opacity: 0.001 }} />
                  <canvas ref={canvasRef} width={1280} height={720} className="stage-layer" style={{ zIndex: 2 }} />
                </>
              )}
              {unityActive && <canvas ref={canvasRef} width={1280} height={720} style={{ display: 'none' }} />}
            </div>
          </section>
        </main>

        {selectedClip ? (
          <ClipInspector clip={selectedClip} characters={catalog?.characters || []} onChange={changeClip} onRaise={handleRaiseClip} onDelete={handleDeleteClip} onClose={() => setSelectedClipId('')} />
        ) : <Inspector
          beat={selectedBeat}
          subtitles={beatSubtitles}
          onAddSubtitle={handleAddSubtitle}
          onChangeClip={changeClip}
          onPickClip={handlePickClip}
          onDeleteClip={handleDeleteClip}
          onShareVoiceVolume={handleShareVoiceVolume}
          onShareFilterStrength={handleShareFilterStrength}
          tab={inspectorTab}
          onTab={setInspectorTab}
          catalog={catalog}
          media={media}
          job={job?.kind || null}
          mockVoice={ttsConfig?.mode !== 'irodori'}
          pronunciation={pronunciation}
          onTranslateLine={handleTranslate}
          onChangeBeat={changeBeat}
          onVoiceLine={handleVoice}
          onPreviewAudio={handlePreviewAudio}
          onUploadMedia={handleUploadMedia}
          onCaptureCamera={handleCaptureCamera}
          onResetCamera={handleResetCamera}
          onOpenLibrary={setLibraryTab}
        />}
      </div>

      <div className="splitter" onPointerDown={resizeTimeline} title="拖动调整时间轴高度" />

      <section className="timeline-panel">
        <div className="timeline-bar">
          <div className="bar-group">
            <button className="icon-button" onClick={handleUndo} disabled={!history.undo} title="撤销 (Ctrl+Z)"><Undo2 size={16} /></button>
            <button className="icon-button" onClick={handleRedo} disabled={!history.redo} title="重做 (Ctrl+Shift+Z)"><Redo2 size={16} /></button>
            <span className="bar-divider" />
            <button className="icon-button" onClick={handleAddBeat} disabled={!project} title="在当前句后新增一段"><Plus size={16} /></button>
            <button className="icon-button" onClick={handleAddSubtitle} disabled={!selectedBeat} title="给当前画面加一条字幕"><Type size={15} /></button>
            <button className="icon-button" onClick={() => selectedBeat && handleDuplicateBeat(selectedBeat.id)} disabled={!selectedBeat} title="复制当前段"><Copy size={15} /></button>
            <button className="icon-button" onClick={() => selectedBeat && handleDeleteBeat(selectedBeat.id)} disabled={(project?.beats.length || 0) <= 1} title="删除当前段"><Trash2 size={15} /></button>
          </div>

          <div className="bar-group transport">
            <button className="icon-button" onClick={() => seekTo(0)} title="回到开头"><SkipBack size={16} /></button>
            <button className="icon-button" onClick={() => stepBeat(-1)} title="上一句 (↑)"><ChevronLeft size={18} /></button>
            <button className="play-button" onClick={togglePlay} disabled={!project} title="播放 / 暂停 (空格)">
              {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
            </button>
            <button className="icon-button" onClick={() => stepBeat(1)} title="下一句 (↓)"><ChevronRight size={18} /></button>
            <span className="timecode"><span ref={timeDisplayRef}>00:00:00</span> / {formatTimecode(project?.meta.totalDuration || 0)}</span>
          </div>

          <div className="bar-group end">
            <button className="icon-button" onClick={() => zoomBy(0.8)} title="缩小时间轴"><ZoomOut size={16} /></button>
            <input type="range" min={MIN_ZOOM} max={MAX_ZOOM} value={pxPerSec} onChange={e => setPxPerSec(Number(e.target.value))} title="时间轴缩放" />
            <button className="icon-button" onClick={() => zoomBy(1.25)} title="放大时间轴"><ZoomIn size={16} /></button>
          </div>
        </div>

        {project && (
          <Timeline
            project={project}
            characters={catalog?.characters || []}
            selectedBeatId={selectedBeat?.id || ''}
            pxPerSec={pxPerSec}
            selectedClipId={selectedClipId}
            receiving={receiving}
            timeRef={timeRef}
            onPickClip={handlePickClip}
            onMoveClip={handleMoveClip}
            onChangeClip={changeClip}
            onVoiceVolume={handleVoiceVolume}
            onMusicVolume={handleMusicVolume}
            onPickMusic={handlePickMusic}
            playheadRef={playheadRef}
            onPick={handlePick}
            onPickTransition={handlePickTransition}
            onScrub={handleScrub}
          />
        )}
      </section>

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        onConfigSaved={cfg => { setTtsConfig(cfg); refreshLists(); }}
        onMediaUpdated={() => api.getMedia().then(m => setMedia(m.media))}
      />
      {project && (
        <>
          <ExportModal
            open={exportOpen}
            onClose={() => { setExportOpen(false); renderStill(); }}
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
              openProject(localReflow(next));
              showToast('已应用剧本');
            }}
          />
        </>
      )}

      {notice && <NoticeDialog notice={notice} onClose={closeNotice} onOpenSettings={openSettings} />}
      <div className="floats">
        {job && <JobProgress job={job} onStop={() => jobAbortRef.current?.abort()} />}
        {toast && <div className="toast">{toast}</div>}
      </div>
    </div>
  );
}
