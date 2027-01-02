// The <video> and <audio> elements behind imported clips, for the preview and the
// export. Every clip has its own element, so that one file can be used twice.

const elements = new Map<string, HTMLMediaElement>();
const lastUsed = new WeakMap<HTMLMediaElement, number>();
const gains = new WeakMap<HTMLMediaElement, GainNode>();
let context: AudioContext | null = null;

// How far playback may be off before it is corrected with an audible jump.
const MAX_DRIFT_SEC = 0.25;
const START_DRIFT_SEC = 0.03;
const IDLE_MS = 250;
// How long a playing picture waits for a video that was just moved.
const FRAME_WAIT_MS = 200;

function elementFor(kind: 'video' | 'audio', key: string, src: string): HTMLMediaElement {
  const id = `${key}|${src}`;
  let element = elements.get(id);
  if (!element) {
    element = document.createElement(kind);
    element.preload = 'auto';
    element.src = src;
    elements.set(id, element);
  }
  return element;
}

/** Sets a volume that may be above 1, which an element cannot do by itself. */
export function setVolume(element: HTMLMediaElement, volume: number): void {
  let gain = gains.get(element);
  if (!gain && volume > 1) {
    context ??= new AudioContext();
    gain = context.createGain();
    context.createMediaElementSource(element).connect(gain).connect(context.destination);
    gains.set(element, gain);
  }
  if (gain) {
    void context?.resume();
    gain.gain.value = Math.max(0, volume);
    element.volume = 1;
  } else {
    element.volume = Math.max(0, Math.min(1, volume));
  }
}

/** Loads a clip that comes up soon and moves it to where it will start. */
export function prepareMedia(kind: 'video' | 'audio', key: string, src: string, startSec: number): void {
  const element = elementFor(kind, key, src);
  if (element.paused && !element.seeking && element.readyState >= 1 && Math.abs(element.currentTime - startSec) > START_DRIFT_SEC) {
    element.currentTime = startSec;
  }
}

/** Keeps a clip playing in step with the timeline. Call it on every frame. */
export function playMedia(kind: 'video' | 'audio', key: string, src: string, timeSec: number, volume: number, loop = false): void {
  const element = elementFor(kind, key, src);
  lastUsed.set(element, performance.now());
  const time = loop && element.duration > 0 ? timeSec % element.duration : timeSec;
  setVolume(element, volume);
  if (element.readyState < 1 || (element.duration > 0 && time >= element.duration)) return;
  if (Math.abs(element.currentTime - time) > (element.paused ? START_DRIFT_SEC : MAX_DRIFT_SEC)) element.currentTime = time;
  if (element.paused) element.play().catch(() => {});
}

/** Pauses the clips that the playhead has left, or all of them. */
export function pauseMedia(all = false): void {
  const now = performance.now();
  for (const element of elements.values()) {
    if (!element.paused && (all || now - (lastUsed.get(element) || 0) > IDLE_MS)) element.pause();
  }
}

export function releaseMedia(): void {
  for (const element of elements.values()) {
    element.pause();
    element.removeAttribute('src');
    element.load();
  }
  elements.clear();
}

function once(element: HTMLMediaElement, event: string, timeoutMs: number): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      window.clearTimeout(timer);
      element.removeEventListener(event, done);
      element.removeEventListener('error', done);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    element.addEventListener(event, done);
    element.addEventListener('error', done);
  });
}

/** The picture of a video at a time. While playing it is whatever the element shows. */
export async function videoFrame(key: string, src: string, timeSec: number, playing: boolean, loop = false): Promise<HTMLVideoElement | null> {
  const video = elementFor('video', key, src) as HTMLVideoElement;
  if (!playing) {
    if (video.readyState < 1) await once(video, 'loadedmetadata', 8000);
    if (video.readyState < 1) return null;
    const length = video.duration || 0;
    const time = loop && length > 0 ? timeSec % length : Math.min(timeSec, Math.max(0, length - 0.01));
    if (Math.abs(video.currentTime - time) > 0.001) {
      const sought = once(video, 'seeked', 5000);
      video.currentTime = time;
      await sought;
    }
    if (video.readyState < 2) await once(video, 'loadeddata', 5000);
  } else if (video.readyState === 1) {
    // Without this the clip would vanish for a moment whenever it is moved.
    await once(video, video.seeking ? 'seeked' : 'loadeddata', FRAME_WAIT_MS);
  }
  return video.readyState >= 2 ? video : null;
}

/** Length of a file in seconds, or 0 when this browser cannot play it. */
export async function readDuration(kind: 'video' | 'audio', src: string): Promise<number> {
  const element = document.createElement(kind);
  element.preload = 'metadata';
  const loaded = once(element, 'loadedmetadata', 15000);
  element.src = src;
  await loaded;
  const playable = kind === 'audio' || (element as HTMLVideoElement).videoWidth > 0;
  return playable && Number.isFinite(element.duration) ? element.duration : 0;
}
