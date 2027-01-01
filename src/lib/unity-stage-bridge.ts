// Client-side bridge driving the embedded native Unity 6 (D3D11) CreatorPlayer window.
// Only re-encodes and uploads the 2D overlay PNG (subtitles, Producer cutout, stickers, split divider)
// when its logical content changes; unchanged playback frames send "@keep" (~0 bytes overhead).

import type { CharacterMeta, KwsBeat, KwsProject, UnityStatus } from '../types/project';
import { findBeatAtTime, render2dOverlayOnly, sampleLipLevel } from './compositor';

export class UnityStageClient {
  private lastOverlayKey = '';
  private lastBoundsKey = '';
  private inFlight = false;
  private pending: (() => Promise<void>) | null = null;
  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D | null;

  constructor() {
    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.width = 1920;
    this.overlayCanvas.height = 1080;
    this.overlayCtx = this.overlayCanvas.getContext('2d');
  }

  async getStatus(): Promise<UnityStatus | null> {
    try {
      const res = await fetch('/api/unity/status');
      if (!res.ok) return null;
      return (await res.json()) as UnityStatus;
    } catch {
      return null;
    }
  }

  async syncBounds(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
    insetX?: number;
    insetY?: number;
    visible: boolean;
  }): Promise<void> {
    const key = JSON.stringify(bounds);
    if (key === this.lastBoundsKey) return;
    this.lastBoundsKey = key;
    try {
      await fetch('/api/unity/bounds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: key,
      });
    } catch {
      this.lastBoundsKey = '';
    }
  }

  private overlayKeyFor(project: KwsProject, beat: KwsBeat, localTime: number): string {
    const transDur = Number(beat.transitionDurationSec) || 0;
    const inTransition = beat.transition !== 'none' && transDur > 0 && localTime < transDur;
    const subVisible = localTime >= transDur * 0.72 && Boolean(beat.text?.trim());
    const hasAnimatedProps = (beat.props || []).some(p => p.anim && p.anim !== 'none' && (p.anim === 'float' || localTime < 0.35));
    const bucket = inTransition || hasAnimatedProps ? Math.floor(localTime * 30) : -1;
    const pActors = (beat.actors || []).filter(a => a.kind === '2d-silhouette').map(a => `${a.slot}:${a.dimmed ? 1 : 0}`);
    const splitDims = beat.layout === 'split'
      ? (beat.actors || []).slice(0, 2).map(a => (a.dimmed ?? (beat.speaker !== a.id && beat.speaker !== 'narrator')) ? 1 : 0).join(',')
      : '';
    return [
      beat.id,
      project.meta.subtitleStyle,
      project.meta.showSpeakerTagOnPill ? 1 : 0,
      subVisible ? beat.text : '',
      beat.speaker,
      beat.speakerDisplayName || '',
      beat.layout,
      splitDims,
      pActors.join('|'),
      (beat.props || []).map(p => `${p.id}:${p.x}:${p.y}:${p.scale}:${p.src}`).join('|'),
      bucket,
    ].join('||');
  }

  async renderFrame(opts: {
    project: KwsProject;
    timeSec: number;
    characters: CharacterMeta[];
    frameIndex?: number;
  }): Promise<boolean> {
    const job = async () => {
      const { beat, localTime } = findBeatAtTime(opts.project, opts.timeSec);
      if (!beat) return;

      const key = this.overlayKeyFor(opts.project, beat, localTime);
      let overlayPng = '@keep';
      if (key !== this.lastOverlayKey && this.overlayCtx) {
        await render2dOverlayOnly({
          ctx: this.overlayCtx,
          project: opts.project,
          beat,
          localTime,
          characters: opts.characters,
        });
        const dataUrl = this.overlayCanvas.toDataURL('image/png');
        overlayPng = dataUrl.replace(/^data:image\/png;base64,/, '');
        this.lastOverlayKey = key;
      }

      const talkLevel = sampleLipLevel(beat, opts.timeSec);
      const res = await fetch('/api/unity/frame', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          beat,
          localTime,
          talkLevel,
          timeSec: opts.timeSec,
          fps: opts.project.meta.fps || 60,
          frameIndex: opts.frameIndex ?? -1,
          overlayPng,
          filter: beat.filter || 'none',
        }),
      });
      if (!res.ok && overlayPng === '@keep') {
        // Force full overlay resend once if Unity dropped cached texture
        this.lastOverlayKey = '';
      }
    };

    if (this.inFlight) {
      this.pending = job;
      return true;
    }

    this.inFlight = true;
    try {
      await job();
      while (this.pending) {
        const next = this.pending;
        this.pending = null;
        await next();
      }
      return true;
    } catch {
      return false;
    } finally {
      this.inFlight = false;
    }
  }

  async exportFrame(
    sessionId: string,
    opts: {
      project: KwsProject;
      timeSec: number;
      characters: CharacterMeta[];
      frameIndex: number;
      fps: number;
      width?: number;
      height?: number;
    }
  ): Promise<void> {
    const { beat, localTime } = findBeatAtTime(opts.project, opts.timeSec);
    if (!beat) throw new Error(`时间点 ${opts.timeSec.toFixed(2)}s 没有可用分镜`);

    const key = this.overlayKeyFor(opts.project, beat, localTime);
    let overlayPng = '@keep';
    if ((opts.frameIndex === 0 || key !== this.lastOverlayKey) && this.overlayCtx) {
      await render2dOverlayOnly({
        ctx: this.overlayCtx,
        project: opts.project,
        beat,
        localTime,
        characters: opts.characters,
      });
      const dataUrl = this.overlayCanvas.toDataURL('image/png');
      overlayPng = dataUrl.replace(/^data:image\/png;base64,/, '');
      this.lastOverlayKey = key;
    }

    const talkLevel = sampleLipLevel(beat, opts.timeSec);
    const res = await fetch('/api/unity/export-frame', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        width: opts.width ?? 1920,
        height: opts.height ?? 1080,
        beat,
        localTime,
        talkLevel,
        timeSec: opts.timeSec,
        fps: opts.fps || 60,
        frameIndex: opts.frameIndex,
        overlayPng,
        filter: beat.filter || 'none',
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string })?.error || `Unity 导出帧失败 HTTP ${res.status}`);
    }
  }

  resetCache(): void {
    this.lastOverlayKey = '';
    this.lastBoundsKey = '';
  }
}
