export type SubtitleStyle = 'bilibili-pill' | 'game-adv';
export type LayoutKind = 'single' | 'duo' | 'split' | 'trio' | 'empty';
export type ShotKind = 'wide' | 'medium' | 'bust' | 'close' | 'reaction';
// Every kind but 'none' is the stripe transition. The last three are the names
// of older transitions that saved projects may still carry.
export type TransitionKind = 'none' | 'stripes' | 'fade' | 'clock' | 'wipe';
export type FilterKind = 'none' | 'memory-bw' | 'thought-vignette';
export type ActorSlot = 'left' | 'center' | 'right';
export type GazeKind = 'camera' | 'left' | 'right' | 'down';

export interface CharacterMeta {
  id: string;
  aliases: string[];
  name: string;
  jpName: string;
  kind: '3d' | '2d-silhouette' | 'none';
  defaultCostume?: string;
  defaultPose?: string;
  pillColor: string;
  pillBorder: string;
  advGradient: [string, string];
  advTextColor: string;
  defaultCaption: string;
}

export interface KwsActor {
  id: string;
  kind: '3d' | '2d-silhouette';
  slot: ActorSlot;
  costume?: string;
  pose?: string; // fixed producer cutout (/presets/producer/p.png): default
  cue?: string;
  face?: string;
  effects?: string[];
  gaze?: GazeKind;
  dimmed?: boolean;
  offsetX?: number;
  offsetY?: number;
  offsetZ?: number;
  yaw?: number;
}

export interface KwsProp {
  id: string;
  src: string;
  x: number; // 0..1 normalized screen X
  y: number; // 0..1 normalized screen Y
  scale: number;
  anim?: 'none' | 'pop' | 'slide' | 'float';
}

export interface KwsVoiceData {
  status: 'none' | 'ready' | 'mock' | 'error';
  audioRelPath?: string;
  audioUrl?: string;
  durationSec?: number;
  lipCurve?: number[]; // 30Hz normalized [0..1]
  fingerprint?: string;
  mocked?: boolean;
  spokenText?: string;
  voiceId?: string;
  error?: string;
}

export interface KwsSfx {
  file: string;
  offsetSec: number;
  volume: number;
}

// Something placed freely on the timeline: an extra subtitle or an imported file.
export interface KwsClip {
  id: string;
  kind: 'text' | 'image' | 'video' | 'audio';
  // Pinned to the line it starts in, so that it moves along when timings change.
  beatId: string;
  offsetSec: number;
  // Without a duration it lasts until its line ends.
  durationSec?: number;
  // Computed by reflow
  startTime: number;
  length: number;
  // Imported files
  src?: string;
  name?: string;
  sourceSec?: number;
  trimSec?: number;
  volume?: number;
  fit?: 'cover' | 'free';
  // Extra subtitles
  text?: string;
  speaker?: string;
  // Centre (0..1) and size on screen
  x?: number;
  y?: number;
  scale?: number;
}

export interface KwsBeat {
  id: string;
  speaker: string;
  speakerDisplayName?: string;
  text: string;
  ttsText: string;
  // The subtitle that ttsText was translated from. Absent when the Japanese was
  // written or changed by hand, which a batch translation must not overwrite.
  ttsSourceText?: string;
  irodoriCaption: string;
  layout: LayoutKind;
  shot: ShotKind;
  customCamera?: { x: number; y: number; z: number; yaw: number; pitch: number; focal?: number } | null;
  background: {
    type: '3d' | '2d';
    value: string;
    pan?: 'none' | 'zoom-in' | 'pan-left' | 'pan-right';
  };
  actors: KwsActor[];
  props: KwsProp[];
  transition: TransitionKind;
  transitionDurationSec?: number;
  filter: FilterKind;
  // 0..1, how dark the edges get
  filterStrength?: number;
  bgm: {
    action: 'keep' | 'play' | 'stop';
    file: string;
    volume: number;
  };
  sfx: KwsSfx[];
  voice?: KwsVoiceData;
  voiceVolume?: number;
  pauseAfterSec: number;
  manualDurationSec?: number | null;
  manualOverrides?: {
    camera?: boolean;
    actors?: boolean;
    duration?: boolean;
  };
  // Computed by reflow
  startTime: number;
  speechStart: number;
  speechDuration: number;
  duration: number;
}

export interface KwsCastMember {
  id: string;
  name: string;
  kind: '3d' | '2d-silhouette' | 'none';
  costume?: string;
}

export interface KwsProject {
  id: string;
  schemaVersion: number;
  meta: {
    title: string;
    fps: number;
    width: number;
    height: number;
    subtitleStyle: SubtitleStyle;
    showSpeakerTagOnPill?: boolean;
    defaultPauseSec: number;
    totalDuration: number;
  };
  cast: KwsCastMember[];
  beats: KwsBeat[];
  clips?: KwsClip[];
}

export interface ProjectSummary {
  id: string;
  title: string;
  beatCount: number;
  totalDuration: number;
  updatedAt: string;
}

export interface TtsConfig {
  mode: 'mock' | 'irodori';
  protocol: 'openai' | 'gradio';
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  enableCaption: boolean;
  applyPronunciationRules: boolean;
  fallbackToMockOnOffline: boolean;
  localActorPackDir?: string;
  // "voicevox:<voice>/<style>" has VOICEVOX speak instead of Irodori-TTS.
  voices: Record<string, string>;
  voicevox: { baseUrl: string; speed: number; pitch: number; intonation: number };
  dmmGameDir: string;
  ffmpegPath: string;
  exportEncoder: 'auto' | 'nvenc' | 'libx264';
}

export interface TranslateConfig {
  baseUrl: string;
  model: string;
  notes: string;
  hasKey: boolean;
  ready: boolean;
}

export interface MotionEntry {
  id: string;
  label: string;
  owner: string;
  kind: 'body' | 'face';
  local?: boolean;
}

export interface CatalogData {
  characters: CharacterMeta[];
  idols: Array<{
    id: string;
    name: string;
    defaultOutfit: string;
    pillColor: string;
    advGradient: [string, string];
    local?: boolean;
    costumes: Array<{ id: string; name: string }>;
  }>;
  scenes: Array<{ id: string; name: string; kind: '3d' | '2d'; group?: string; time?: string }>;
  /** The 2D backgrounds that come with the game. */
  pictures?: Array<{ id: string; name: string; group: string; time: string; url: string; thumb: string }>;
  cues: string[];
  faces: string[];
  bodyMotions: MotionEntry[];
  faceMotions: MotionEntry[];
  effects: string[];
  stickers: Array<{ name: string; file: string; url: string }>;
  producerPoses: Array<{ id: string; name: string; url: string }>;
  motionBuckets: Array<{
    id: string;
    label: string;
    families: Array<{
      id: string;
      label: string;
      count: number;
      samples: Array<{ label: string; title: string; character: string }>;
    }>;
  }>;
}

export interface MediaLibrary {
  backgrounds: Array<{ name: string; url: string }>;
  props: Array<{ name: string; url: string }>;
  bgm: Array<{ name: string; url: string }>;
  sfx: Array<{ name: string; url: string }>;
  external: MediaAsset[];
}

// A file that the user dropped into the editor.
export interface MediaAsset { name: string; url: string; kind: 'image' | 'video' | 'audio' }

export interface WindowMetrics {
  bounds: { x: number; y: number; width: number; height: number };
  contentBounds: { x: number; y: number; width: number; height: number };
  contentSize: [number, number];
}

export interface UnityStatus {
  state: 'idle' | 'starting' | 'ready' | 'error' | 'stopped';
  ready: boolean;
  error?: string;
  hwnd?: string | null;
  availableActors?: string[];
  availableScenes?: string[];
  counts?: { bodyMotions: number; faceMotions: number; costumes: number };
  pythonReady?: boolean;
  playerBuilt?: boolean;
  catalogReady?: boolean;
  unityEditorInstalled?: boolean;
}

declare global {
  interface Window {
    kwsDesktop?: {
      isElectron: boolean;
      unityEnabled?: boolean;
      getWindowMetrics: () => Promise<WindowMetrics | null>;
      attachUnity: () => Promise<UnityStatus>;
    };
  }
}

export interface StageBridgeAPI {
  readyPromise: Promise<StageBridgeAPI>;
  onStatus(fn: (status: { phase: string; message: string; percent?: number; readyTick?: number }) => void): () => void;
  getCatalog(): {
    idols: Array<{ id: string; name: string; defaultOutfit: string; costumes: Array<{ id: string; name: string }> }>;
    scenes: Array<{ id: string; label: string; kind: '3d' | '2d' }>;
    cues: string[];
    motions: Array<{ label: string; title: string; character: string; bucket: string; bucketLabel: string; familyLabel: string; faceOnly: boolean; hasFace: boolean; additive: boolean }>;
    faces: Array<{ id: string; label: string; character?: string }>;
    effects: Array<{ id: string; label: string }>;
  };
  getCanvas(): HTMLCanvasElement | null;
  hasScene?(id: string): boolean;
  setStageSize(width: number, height: number): void;
  resetStageSize(): void;
  setFastPreview?(enabled: boolean): void;
  getFastPreview?(): boolean;
  renderSplitFrame?(spec: {
    scene3d: string;
    shot: ShotKind;
    customCamera?: KwsBeat['customCamera'];
    playing?: boolean;
    seek?: boolean;
    deterministic?: boolean;
    scrubbing?: boolean;
    deltaSec?: number;
    fps?: number;
    halves: Array<null | {
      beatId?: string;
      idolId: string;
      costume?: string;
      cue?: string;
      face?: string;
      effects?: string[];
      gaze?: GazeKind;
      localTime: number;
      talkLevel: number;
      offsetX?: number;
      offsetY?: number;
      offsetZ?: number;
      yaw?: number;
    }>;
  }): Promise<HTMLCanvasElement | null>;
  prepare(plan: {
    cast: Array<{ idolId: string; costume?: string }>;
    scenes: string[];
    cues: Array<{ idolId: string; costume?: string; cue?: string; face?: string; effects?: string[] }>;
  }): Promise<boolean>;
  renderFrame(spec: {
    scene3d: string;
    shot: ShotKind;
    customCamera?: KwsBeat['customCamera'];
    playing?: boolean;
    seek?: boolean;
    deterministic?: boolean;
    deltaSec?: number;
    fps?: number;
    scrubbing?: boolean;
    actors: Array<{
      beatId?: string;
      idolId: string;
      costume?: string;
      slot?: ActorSlot;
      cue?: string;
      face?: string;
      effects?: string[];
      gaze?: GazeKind;
      localTime: number;
      talkLevel: number;
      offsetX?: number;
      offsetY?: number;
      offsetZ?: number;
      yaw?: number;
    }>;
  }): Promise<HTMLCanvasElement | null>;
  getCurrentCameraPose(): { x: number; y: number; z: number; yaw: number; pitch: number; focal?: number } | null;
  setCameraOverride(pose: { x: number; y: number; z: number; yaw: number; pitch: number; focal?: number } | null): void;
}
