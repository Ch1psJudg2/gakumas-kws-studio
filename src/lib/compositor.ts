// 1920x1080 Master Canvas Compositor for Gakumas KWS Studio.
// Guarantees 1:1 pixel fidelity between live workspace preview and exported 1080p MP4:
// - 2D backgrounds (with optional Ken Burns pan/zoom) & 3D WebGL stage
// - Single / Duo / Trio / Split-Screen (matching Narcissuu reference videos!)
// - Producer (P) black-suit silhouette poses
// - Props & animated Stickers overlay
// - Filters (Memory B&W, Thought Vignette) & the macaron stripe transition
// - Reference-video Bilibili Pill Subtitle Box (default) + Game ADV Gradient Nameplate Box (toggleable)

import { backgroundStart, isClipActive, mediaKind } from '../../shared/clips.mjs';
import { transitionProgress } from '../../shared/transition.mjs';
import { videoFrame } from './clip-media';
import { drawMacaronTransition } from './macaron-transition';
import type { CharacterMeta, FilterKind, KwsActor, KwsBeat, KwsClip, KwsProject, StageBridgeAPI } from '../types/project';

const W = 1920;
const H = 1080;

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

export function loadImageCached(url: string): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  const existing = imageCache.get(url);
  if (existing) return existing;
  const p = new Promise<HTMLImageElement | null>(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  imageCache.set(url, p);
  return p;
}

export function findBeatAtTime(project: KwsProject, timeSec: number): { beat: KwsBeat | null; index: number; localTime: number } {
  const beats = project.beats || [];
  if (!beats.length) return { beat: null, index: -1, localTime: 0 };
  const t = Math.max(0, timeSec);
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    const end = b.startTime + b.duration;
    if (t < end || i === beats.length - 1) {
      return { beat: b, index: i, localTime: Math.max(0, t - b.startTime) };
    }
  }
  const last = beats[beats.length - 1];
  return { beat: last, index: beats.length - 1, localTime: last.duration };
}

export function sampleLipLevel(beat: KwsBeat, timeSec: number): number {
  const speechOffset = timeSec - (beat.speechStart ?? beat.startTime);
  if (speechOffset < 0) return 0;
  const curve = beat.voice?.lipCurve;
  if (Array.isArray(curve) && curve.length > 0) {
    const idx = Math.floor(speechOffset * 30);
    if (idx < 0 || idx >= curve.length) return 0;
    return curve[idx] || 0;
  }
  // Fallback subtle talking cadence during speech window before TTS is synthesized
  const dur = beat.speechDuration || Math.max(0.5, beat.duration - (beat.pauseAfterSec || 0.35));
  if (speechOffset > dur || !beat.text?.trim()) return 0;
  if (beat.text.trim().startsWith('（') || beat.text.trim().startsWith('(')) return 0; // Inner monologue = closed mouth!
  return Math.max(0, Math.min(0.75, 0.35 + 0.35 * Math.sin(speechOffset * 16) * Math.cos(speechOffset * 5.2)));
}

type Picture = HTMLImageElement | HTMLVideoElement;

const pictureSize = (picture: Picture) => (picture instanceof HTMLVideoElement
  ? { width: picture.videoWidth || 1, height: picture.videoHeight || 1 }
  : { width: picture.naturalWidth || picture.width || 1, height: picture.naturalHeight || picture.height || 1 });

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: Picture,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  pan: 'none' | 'zoom-in' | 'pan-left' | 'pan-right' = 'none',
  progress = 0
) {
  const { width: iw, height: ih } = pictureSize(img);
  let zoom = 1;
  let panX = 0.5;
  if (pan === 'zoom-in') zoom = 1 + 0.06 * progress;
  else if (pan === 'pan-left') { zoom = 1.08; panX = 0.7 - 0.4 * progress; }
  else if (pan === 'pan-right') { zoom = 1.08; panX = 0.3 + 0.4 * progress; }

  const scale = Math.max(dw / iw, dh / ih) * zoom;
  const drawW = iw * scale;
  const drawH = ih * scale;
  const ox = dx - (drawW - dw) * panX;
  const oy = dy - (drawH - dh) * 0.5;

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(img, ox, oy, drawW, drawH);
  ctx.restore();
}

function drawFallbackBackdrop(ctx: CanvasRenderingContext2D, dx: number, dy: number, dw: number, dh: number, label = '') {
  const grad = ctx.createLinearGradient(dx, dy, dx, dy + dh);
  grad.addColorStop(0, '#2c354b');
  grad.addColorStop(0.55, '#1d2233');
  grad.addColorStop(1, '#141722');
  ctx.fillStyle = grad;
  ctx.fillRect(dx, dy, dw, dh);

  // Subtle architectural classroom window shafts
  ctx.save();
  ctx.fillStyle = 'rgba(255, 240, 210, 0.04)';
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    const x = dx + dw * (0.14 + i * 0.22);
    ctx.moveTo(x, dy);
    ctx.lineTo(x + dw * 0.11, dy);
    ctx.lineTo(x + dw * 0.03, dy + dh);
    ctx.lineTo(x - dw * 0.08, dy + dh);
    ctx.closePath();
    ctx.fill();
  }
  if (label) {
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.font = '500 22px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(label, dx + dw - 28, dy + 42);
  }
  ctx.restore();
}

async function drawProducerSilhouette(
  ctx: CanvasRenderingContext2D,
  actor: KwsActor,
  region: { x: number; y: number; w: number; h: number },
  slotCenterRatio: number
) {
  const img = await loadImageCached('/presets/producer/p.png');
  if (!img) return;
  const aspect = (img.naturalWidth && img.naturalHeight) ? (img.naturalWidth / img.naturalHeight) : (329 / 485);
  const targetH = region.h * 0.90;
  const targetW = targetH * aspect;
  const cx = region.x + region.w * slotCenterRatio + (actor.offsetX || 0) * 18;
  const cy = region.y + region.h - targetH * 0.98 + (actor.offsetY || 0) * 18;
  ctx.save();
  if (actor.dimmed) ctx.filter = 'brightness(0.55)';
  ctx.drawImage(img, cx - targetW / 2, cy, targetW, targetH);
  ctx.restore();
}

function wrapCjkLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = String(text || '').split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para.trim()) continue;
    let cur = '';
    for (const ch of para) {
      const next = cur + ch;
      if (ctx.measureText(next).width > maxWidth && cur.length > 0) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = String(hex || '#333845').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean.padEnd(6, '0');
  const r = parseInt(full.slice(0, 2), 16) || 50;
  const g = parseInt(full.slice(2, 4), 16) || 54;
  const b = parseInt(full.slice(4, 6), 16) || 68;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawBilibiliPillSubtitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  speakerMeta: CharacterMeta | undefined,
  speakerLabel: string,
  showSpeakerTag: boolean,
  // Centre and size of an extra subtitle; the subtitle of a line sits at the bottom.
  place?: { x: number; y: number; scale: number }
) {
  if (!text.trim()) return null;
  ctx.save();
  const fontSize = 38;
  const lineHeight = 52;
  ctx.font = `700 ${fontSize}px "Microsoft YaHei", "Noto Sans SC", "PingFang SC", sans-serif`;
  const lines = wrapCjkLines(ctx, text, 1380);
  if (!lines.length) { ctx.restore(); return null; }

  const maxLineW = Math.max(...lines.map(l => ctx.measureText(l).width));
  const padX = 34;
  const padY = 16;
  const boxW = Math.min(1520, Math.max(260, maxLineW + padX * 2));
  const boxH = lines.length * lineHeight + padY * 2 - 8;
  const boxX = (W - boxW) / 2;
  const boxY = H - boxH - 36;
  if (place) {
    ctx.translate(place.x * W, place.y * H);
    ctx.scale(place.scale, place.scale);
    ctx.translate(-W / 2, -(boxY + boxH / 2));
  }

  // Soft elevation shadow + translucent character-colored rounded pill (exact Narcissuu video look!)
  ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 5;
  drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 14);
  ctx.fillStyle = hexToRgba(speakerMeta?.pillColor || '#262933', 0.88);
  ctx.fill();

  // Crisp subtle border highlight
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 2;
  ctx.strokeStyle = hexToRgba(speakerMeta?.pillBorder || '#94A3B8', 0.48);
  ctx.stroke();

  // Optional mini speaker tag above pill
  if (showSpeakerTag && speakerLabel && speakerLabel !== '旁白') {
    ctx.font = `700 22px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
    const tagW = ctx.measureText(speakerLabel).width + 28;
    const tagH = 34;
    const tagX = boxX + 14;
    const tagY = boxY - tagH - 6;
    drawRoundedRect(ctx, tagX, tagY, tagW, tagH, 10);
    ctx.fillStyle = hexToRgba(speakerMeta?.pillBorder || '#FAD356', 0.94);
    ctx.fill();
    ctx.fillStyle = '#141720';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(speakerLabel, tagX + tagW / 2, tagY + tagH / 2 + 1);
  }

  // Crisp white CJK text with subtle dark stroke for clarity
  ctx.font = `700 ${fontSize}px "Microsoft YaHei", "Noto Sans SC", "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, idx) => {
    const ty = boxY + padY + idx * lineHeight + lineHeight / 2 - 4;
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.strokeText(line, W / 2, ty);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(line, W / 2, ty);
  });

  ctx.restore();
  return { width: boxW, height: boxH };
}

function drawGameAdvSubtitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  speakerMeta: CharacterMeta | undefined,
  speakerLabel: string
) {
  if (!text.trim()) return;
  ctx.save();
  const boxW = 1480;
  const boxH = 210;
  const boxX = (W - boxW) / 2;
  const boxY = H - boxH - 28;

  // Translucent bright ADV panel
  ctx.shadowColor = 'rgba(15, 23, 42, 0.25)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 22);
  ctx.fillStyle = 'rgba(252, 253, 255, 0.92)';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.stroke();

  // Official Gakumas 2-stop gradient nameplate
  if (speakerLabel && speakerLabel !== '旁白') {
    const [c1, c2] = speakerMeta?.advGradient || ['#585C66', '#7A808D'];
    ctx.font = `800 30px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
    const nameW = Math.max(180, ctx.measureText(speakerLabel).width + 64);
    const nameH = 52;
    const nameX = boxX + 36;
    const nameY = boxY - 26;
    const grad = ctx.createLinearGradient(nameX, nameY, nameX + nameW, nameY);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    drawRoundedRect(ctx, nameX, nameY, nameW, nameH, 26);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.fillStyle = speakerMeta?.advTextColor || '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(speakerLabel, nameX + nameW / 2, nameY + nameH / 2 + 1);
  }

  // Body text
  ctx.font = `600 35px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
  ctx.fillStyle = '#252B36';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const lines = wrapCjkLines(ctx, text, boxW - 110);
  lines.slice(0, 3).forEach((line, i) => {
    ctx.fillText(line, boxX + 54, boxY + 48 + i * 50);
  });

  // Little Gakumas orange-gold chevron indicator at bottom-right
  const tx = boxX + boxW - 44;
  const ty = boxY + boxH - 30;
  ctx.beginPath();
  ctx.moveTo(tx - 10, ty - 7);
  ctx.lineTo(tx + 10, ty - 7);
  ctx.lineTo(tx, ty + 7);
  ctx.closePath();
  ctx.fillStyle = speakerMeta?.advGradient?.[0] || '#F59E0B';
  ctx.fill();

  ctx.restore();
}

export const DEFAULT_FILTER_STRENGTH = 0.5;
export const DEFAULT_TEXT_Y = 0.78;

// The preview takes the colour out of the 3D picture with CSS, and only needs the edges from here.
function drawScreenFilter(ctx: CanvasRenderingContext2D, { filter, filterStrength }: KwsBeat, edgesOnly = false) {
  if (!filter || filter === 'none') return;
  const strength = Math.max(0, Math.min(1, filterStrength ?? DEFAULT_FILTER_STRENGTH));
  if (filter === 'thought-vignette') {
    ctx.save();
    // Inner monologue: only the edges of the picture get a little darker.
    const grad = ctx.createRadialGradient(W / 2, H / 2, H * 0.55, W / 2, H / 2, Math.hypot(W, H) / 2);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(0.5, `rgba(0, 0, 0, ${0.24 * strength})`);
    grad.addColorStop(1, `rgba(0, 0, 0, ${0.84 * strength})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else if (filter === 'memory-bw') {
    // Grayscale conversion via canvas composite saturation
    ctx.save();
    if (!edgesOnly) {
      ctx.globalCompositeOperation = 'saturation';
      ctx.fillStyle = 'hsl(0, 0%, 50%)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    const vig = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.62);
    vig.addColorStop(0, 'rgba(255, 252, 240, 0.04)');
    vig.addColorStop(1, `rgba(18, 18, 22, ${0.9 * strength})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}

// Where the clips of the last picture are, as fractions of it and from back to front.
interface ClipBox { id: string; x: number; y: number; width: number; height: number }
let clipBoxes: ClipBox[] = [];

/** The topmost clip at a point of the picture (0..1). */
export function clipAtPoint(x: number, y: number): string {
  const inside = (box: ClipBox) => Math.abs(x - box.x) * 2 <= box.width && Math.abs(y - box.y) * 2 <= box.height;
  return [...clipBoxes].reverse().find(inside)?.id || '';
}

// Imported pictures and videos, over the characters and under the subtitles.
async function drawClipPictures(ctx: CanvasRenderingContext2D, clips: KwsClip[], timeSec: number, playing: boolean, gray = false) {
  const boxes: ClipBox[] = [];
  ctx.save();
  if (gray) ctx.filter = 'grayscale(1)';
  for (const clip of clips) {
    if (!clip.src || (clip.kind !== 'image' && clip.kind !== 'video')) continue;
    const picture = clip.kind === 'image'
      ? await loadImageCached(clip.src)
      : await videoFrame(clip.id, clip.src, timeSec - clip.startTime + (clip.trimSec || 0), playing);
    if (!picture) continue;
    if (clip.fit === 'cover') {
      drawCoverImage(ctx, picture, 0, 0, W, H);
      boxes.push({ id: clip.id, x: 0.5, y: 0.5, width: 1, height: 1 });
      continue;
    }
    const { width, height } = pictureSize(picture);
    const scale = Math.min((W * 0.5) / width, (H * 0.6) / height) * (clip.scale || 1);
    ctx.drawImage(picture, (clip.x ?? 0.5) * W - (width * scale) / 2, (clip.y ?? 0.5) * H - (height * scale) / 2, width * scale, height * scale);
    boxes.push({ id: clip.id, x: clip.x ?? 0.5, y: clip.y ?? 0.5, width: (width * scale) / W, height: (height * scale) / H });
  }
  ctx.restore();
  clipBoxes = boxes;
}

function drawClipTexts(ctx: CanvasRenderingContext2D, clips: KwsClip[], charById: Map<string, CharacterMeta>, showName: boolean) {
  for (const clip of clips) {
    if (clip.kind !== 'text') continue;
    const meta = charById.get(clip.speaker || '');
    const place = { x: clip.x ?? 0.5, y: clip.y ?? DEFAULT_TEXT_Y, scale: clip.scale || 1 };
    const size = drawBilibiliPillSubtitle(ctx, clip.text || '', meta, meta?.name || '', showName && Boolean(meta), place);
    if (size) clipBoxes.push({ id: clip.id, x: place.x, y: place.y, width: (size.width * place.scale) / W, height: (size.height * place.scale) / H });
  }
}

function drawTransitionOverlay(ctx: CanvasRenderingContext2D, project: KwsProject, index: number, timeSec: number) {
  const progress = transitionProgress(project.beats, index, timeSec);
  if (progress != null) drawMacaronTransition(ctx, W, H, progress);
}

export interface ComposeOptions {
  ctx: CanvasRenderingContext2D;
  project: KwsProject;
  timeSec: number;
  characters: CharacterMeta[];
  stageBridge: StageBridgeAPI | null;
  playing?: boolean;
  seek?: boolean;
  deterministic?: boolean;
  deltaSec?: number;
  fps?: number;
  scrubbing?: boolean;
  directWebglOverlay?: boolean;
  bgCtx?: CanvasRenderingContext2D | null;
}

function clearCanvasCtx(targetCtx: CanvasRenderingContext2D | null | undefined) {
  if (!targetCtx) return;
  targetCtx.save();
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  targetCtx.clearRect(0, 0, targetCtx.canvas?.width || W, targetCtx.canvas?.height || H);
  targetCtx.restore();
}

export async function composeStudioFrame(
  opts: ComposeOptions
): Promise<{ beat: KwsBeat | null; beatIndex: number; directWebglActive: boolean; filter: FilterKind }> {
  const {
    ctx,
    project,
    timeSec,
    characters,
    stageBridge,
    playing = false,
    seek = false,
    deterministic = false,
    deltaSec = 0,
    fps = 60,
    scrubbing = false,
    directWebglOverlay = false,
    bgCtx = null,
  } = opts;
  const cw = ctx.canvas?.width || W;
  const ch = ctx.canvas?.height || H;
  ctx.save();
  ctx.setTransform(cw / W, 0, 0, ch / H, 0, 0);
  let directWebglActive = false;
  try {
  const { beat, index, localTime } = findBeatAtTime(project, timeSec);
  ctx.clearRect(0, 0, W, H);

  if (!beat) {
    clearCanvasCtx(bgCtx);
    drawFallbackBackdrop(ctx, 0, 0, W, H, '空工程');
    return { beat: null, beatIndex: -1, directWebglActive: false, filter: 'none' };
  }

  const charById = new Map(characters.map(c => [c.id, c]));
  const speakerMeta = charById.get(beat.speaker);
  const progress = beat.duration > 0 ? Math.min(1, localTime / beat.duration) : 0;
  const is3dBg = beat.background?.type === '3d' && Boolean(beat.background?.value);
  const clips = (project.clips || []).filter(clip => isClipActive(clip, timeSec));
  const bgSrc = beat.background?.type === '2d' ? beat.background.value : '';
  const bgImg = !bgSrc ? null : mediaKind(bgSrc) === 'video'
    ? await videoFrame('background', bgSrc, timeSec - backgroundStart(project.beats, index), playing, true)
    : await loadImageCached(bgSrc);

  const talkLevel = sampleLipLevel(beat, timeSec);
  const actors = beat.actors || [];

  if (beat.layout === 'split' && actors.length >= 2) {
    const leftActor = actors[0];
    const rightActor = actors[1];
    const halves: Array<{ actor: KwsActor; dx: number; dw: number }> = [
      { actor: leftActor, dx: 0, dw: 958 },
      { actor: rightActor, dx: 962, dw: 958 },
    ];
    const hasAny3d = is3dBg || leftActor.kind === '3d' || rightActor.kind === '3d';
    const wantsDirectSplit = Boolean(directWebglOverlay && !deterministic && stageBridge?.renderSplitFrame && hasAny3d);

    if (wantsDirectSplit && stageBridge?.renderSplitFrame) {
      const splitCanvas = await stageBridge.renderSplitFrame({
        scene3d: is3dBg ? beat.background.value : '',
        shot: beat.shot || 'bust',
        customCamera: beat.customCamera,
        playing,
        seek,
        scrubbing,
        deltaSec,
        fps,
        halves: [leftActor, rightActor].map(a =>
          a.kind === '3d'
            ? {
                beatId: `${beat.id}-${a.slot}`,
                idolId: a.id,
                costume: a.costume || 'Default',
                cue: a.cue || 'idle',
                face: a.face || 'neutral',
                effects: a.effects || [],
                gaze: a.gaze || 'camera',
                localTime,
                talkLevel: a.id === beat.speaker ? talkLevel : 0,
                offsetX: a.offsetX || 0,
                offsetY: a.offsetY || 0,
                offsetZ: a.offsetZ || 0,
                yaw: a.yaw || 0,
              }
            : null
        ),
      });

      if (splitCanvas && splitCanvas.width > 0 && splitCanvas.height > 0) {
        // Zero-copy GPU split-screen: WebGL drew both halves directly via setViewport/setScissor
        directWebglActive = true;
        if (bgCtx) {
          const bw = bgCtx.canvas?.width || W;
          const bh = bgCtx.canvas?.height || H;
          bgCtx.save();
          bgCtx.setTransform(bw / W, 0, 0, bh / H, 0, 0);
          bgCtx.clearRect(0, 0, W, H);
          if (bgImg) {
            for (const half of halves) {
              bgCtx.save();
              bgCtx.beginPath();
              bgCtx.rect(half.dx, 0, half.dw, H);
              bgCtx.clip();
              drawCoverImage(bgCtx, bgImg, half.dx, 0, half.dw, H, beat.background?.pan || 'none', progress);
              bgCtx.restore();
            }
          }
          bgCtx.restore();
        }
        for (const half of halves) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(half.dx, 0, half.dw, H);
          ctx.clip();
          if (half.actor.kind === '2d-silhouette') {
            await drawProducerSilhouette(ctx, half.actor, { x: half.dx, y: 0, w: half.dw, h: H }, 0.5);
          }
          const shouldDim = half.actor.dimmed ?? (beat.speaker !== half.actor.id && beat.speaker !== 'narrator');
          if (shouldDim) {
            ctx.fillStyle = 'rgba(14, 18, 28, 0.44)';
            ctx.fillRect(half.dx, 0, half.dw, H);
          }
          ctx.restore();
        }
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.fillRect(958, 0, 4, H);
      } else {
        clearCanvasCtx(bgCtx);
        drawFallbackBackdrop(ctx, 0, 0, W, H, is3dBg ? '正在加载 3D 角色与场景...' : '');
      }
    } else {
      clearCanvasCtx(bgCtx);
      // Deterministic / export split-screen: cache static 3D room ONCE per beat
      const splitBg = is3dBg && stageBridge?.getSplitBackground
        ? await stageBridge.getSplitBackground({
            scene3d: beat.background.value,
            shot: beat.shot || 'bust',
            customCamera: beat.customCamera,
          })
        : null;

      for (const half of halves) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(half.dx, 0, half.dw, H);
        ctx.clip();

        if (bgImg) {
          drawCoverImage(ctx, bgImg, half.dx, 0, half.dw, H, beat.background?.pan || 'none', progress);
        } else if (splitBg && splitBg.width > 0 && splitBg.height > 0) {
          const bsw = Math.min(splitBg.width, Math.round(splitBg.height * (half.dw / H)));
          const bsx = Math.round((splitBg.width - bsw) / 2);
          ctx.drawImage(splitBg, bsx, 0, bsw, splitBg.height, half.dx, 0, half.dw, H);
        } else {
          drawFallbackBackdrop(ctx, half.dx, 0, half.dw, H, is3dBg && !stageBridge ? '正在连接 3D 渲染引擎...' : '');
        }

        if (half.actor.kind === '3d' && stageBridge) {
          const isSpeaking = half.actor.id === beat.speaker;
          const stageCanvas = await stageBridge.renderFrame({
            scene3d: splitBg ? '' : (is3dBg ? beat.background.value : ''),
            shot: beat.shot || 'bust',
            customCamera: beat.customCamera,
            playing,
            seek,
            deterministic,
            deltaSec,
            fps,
            scrubbing,
            actors: [{
              beatId: `${beat.id}-${half.actor.slot}`,
              idolId: half.actor.id,
              costume: half.actor.costume || 'Default',
              slot: 'center',
              cue: half.actor.cue || 'idle',
              face: half.actor.face || 'neutral',
              effects: half.actor.effects || [],
              gaze: half.actor.gaze || 'camera',
              localTime,
              talkLevel: isSpeaking ? talkLevel : 0,
              offsetX: half.actor.offsetX || 0,
              offsetY: half.actor.offsetY || 0,
              offsetZ: half.actor.offsetZ || 0,
              yaw: half.actor.yaw || 0,
            }],
          });
          if (stageCanvas && stageCanvas.width > 0 && stageCanvas.height > 0) {
            const sw = Math.min(stageCanvas.width, Math.round(stageCanvas.height * (half.dw / H)));
            const sx = Math.round((stageCanvas.width - sw) / 2);
            ctx.drawImage(stageCanvas, sx, 0, sw, stageCanvas.height, half.dx, 0, half.dw, H);
          } else if (is3dBg && !splitBg) {
            drawFallbackBackdrop(ctx, half.dx, 0, half.dw, H, '正在加载 3D 角色与场景...');
          }
        } else if (half.actor.kind === '2d-silhouette') {
          await drawProducerSilhouette(ctx, half.actor, { x: half.dx, y: 0, w: half.dw, h: H }, 0.5);
        }

        const shouldDim = half.actor.dimmed ?? (beat.speaker !== half.actor.id && beat.speaker !== 'narrator');
        if (shouldDim) {
          ctx.fillStyle = 'rgba(14, 18, 28, 0.44)';
          ctx.fillRect(half.dx, 0, half.dw, H);
        }
        ctx.restore();
      }

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(958, 0, 4, H);
    }
  } else {
    // Standard single / duo / trio / empty stage
    const actors3d = beat.layout === 'empty' ? [] : actors.filter(a => a.kind === '3d');
    const actors2d = beat.layout === 'empty' ? [] : actors.filter(a => a.kind === '2d-silhouette');
    const wantsDirect = Boolean(directWebglOverlay && !deterministic && stageBridge && (actors3d.length > 0 || is3dBg));

    if (wantsDirect && stageBridge) {
      const stageCanvas = await stageBridge.renderFrame({
        scene3d: is3dBg ? beat.background.value : '',
        shot: beat.shot || 'medium',
        customCamera: beat.customCamera,
        playing,
        seek,
        deterministic,
        deltaSec,
        fps,
        scrubbing,
        actors: actors3d.map(a => ({
          beatId: beat.id,
          idolId: a.id,
          costume: a.costume || 'Default',
          slot: actors.length === 1 ? 'center' : a.slot,
          cue: a.cue || 'idle',
          face: a.face || 'neutral',
          effects: a.effects || [],
          gaze: a.gaze || 'camera',
          localTime,
          talkLevel: a.id === beat.speaker ? talkLevel : 0,
          offsetX: a.offsetX || 0,
          offsetY: a.offsetY || 0,
          offsetZ: a.offsetZ || 0,
          yaw: a.yaw || 0,
        })),
      });
      if (stageCanvas && stageCanvas.width > 0 && stageCanvas.height > 0) {
        // Zero-copy live GPU preview: leave WebGL iframe visible behind transparent overlay canvas
        directWebglActive = true;
        if (bgCtx) {
          const bw = bgCtx.canvas?.width || W;
          const bh = bgCtx.canvas?.height || H;
          bgCtx.save();
          bgCtx.setTransform(bw / W, 0, 0, bh / H, 0, 0);
          bgCtx.clearRect(0, 0, W, H);
          if (bgImg) {
            drawCoverImage(bgCtx, bgImg, 0, 0, W, H, beat.background?.pan || 'none', progress);
          }
          bgCtx.restore();
        }
      } else {
        clearCanvasCtx(bgCtx);
        if (bgImg) {
          drawCoverImage(ctx, bgImg, 0, 0, W, H, beat.background?.pan || 'none', progress);
        } else {
          drawFallbackBackdrop(ctx, 0, 0, W, H, is3dBg ? '正在加载 3D 角色与场景...' : '');
        }
      }
    } else {
      clearCanvasCtx(bgCtx);
      if (bgImg) {
        drawCoverImage(ctx, bgImg, 0, 0, W, H, beat.background?.pan || 'none', progress);
      } else {
        drawFallbackBackdrop(ctx, 0, 0, W, H, is3dBg && !stageBridge ? '正在连接 3D 渲染引擎...' : '');
      }

      if (stageBridge && (actors3d.length > 0 || is3dBg)) {
        const stageCanvas = await stageBridge.renderFrame({
          scene3d: is3dBg ? beat.background.value : '',
          shot: beat.shot || 'medium',
          customCamera: beat.customCamera,
          playing,
          seek,
          deterministic,
          deltaSec,
          fps,
          scrubbing,
          actors: actors3d.map(a => ({
            beatId: beat.id,
            idolId: a.id,
            costume: a.costume || 'Default',
            slot: actors.length === 1 ? 'center' : a.slot,
            cue: a.cue || 'idle',
            face: a.face || 'neutral',
            effects: a.effects || [],
            gaze: a.gaze || 'camera',
            localTime,
            talkLevel: a.id === beat.speaker ? talkLevel : 0,
            offsetX: a.offsetX || 0,
            offsetY: a.offsetY || 0,
            offsetZ: a.offsetZ || 0,
            yaw: a.yaw || 0,
          })),
        });
        if (stageCanvas && stageCanvas.width > 0 && stageCanvas.height > 0) {
          ctx.drawImage(stageCanvas, 0, 0, W, H);
        } else if (is3dBg) {
          drawFallbackBackdrop(ctx, 0, 0, W, H, '正在加载 3D 角色与场景...');
        }
      }
    }

    // Draw Producer (P) silhouettes (matching v2_maid 00:44 & 10:40 duo!)
    for (const pActor of actors2d) {
      const ratio = actors.length === 1 ? 0.5 : pActor.slot === 'left' ? 0.30 : pActor.slot === 'right' ? 0.70 : 0.5;
      await drawProducerSilhouette(ctx, pActor, { x: 0, y: 0, w: W, h: H }, ratio);
    }
  }

  // Props & Stickers overlay (matching v1_christmas 26:56!)
  for (const prop of beat.props || []) {
    if (!prop?.src) continue;
    const img = await loadImageCached(prop.src);
    if (!img) continue;
    const baseSize = 260 * (prop.scale || 1);
    const aspect = (img.naturalWidth || 1) / Math.max(1, img.naturalHeight || 1);
    const pw = aspect >= 1 ? baseSize : baseSize * aspect;
    const ph = aspect >= 1 ? baseSize / aspect : baseSize;

    let animScale = 1;
    let animOffsetY = 0;
    let alpha = 1;
    const isAnimatedPlayback = playing || deterministic || localTime > 0.02;
    if (prop.anim === 'pop' && isAnimatedPlayback) {
      const t = Math.min(1, localTime / 0.25);
      animScale = 0.6 + 0.4 * (1 - Math.pow(1 - t, 3));
      alpha = t;
    } else if (prop.anim === 'slide' && isAnimatedPlayback) {
      const t = Math.min(1, localTime / 0.3);
      animOffsetY = (1 - Math.pow(1 - t, 3)) * 60;
      alpha = t;
    } else if (prop.anim === 'float') {
      animOffsetY = Math.sin(localTime * 3.2) * 10;
    }

    const cx = (prop.x ?? 0.8) * W;
    const cy = (prop.y ?? 0.35) * H + animOffsetY;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    ctx.translate(cx, cy);
    ctx.scale(animScale, animScale);
    ctx.drawImage(img, -pw / 2, -ph / 2, pw, ph);
    ctx.restore();
  }

  await drawClipPictures(ctx, clips, timeSec, playing, directWebglActive && beat.filter === 'memory-bw');

  // Screen Filter (Memory B&W or Thought Vignette — below subtitles!)
  drawScreenFilter(ctx, beat, directWebglActive);

  if (beat.text?.trim()) {
    const speakerLabel = beat.speakerDisplayName || speakerMeta?.name || beat.speaker;
    if (project.meta?.subtitleStyle === 'game-adv') {
      drawGameAdvSubtitle(ctx, beat.text, speakerMeta, speakerLabel);
    } else {
      drawBilibiliPillSubtitle(
        ctx,
        beat.text,
        speakerMeta,
        speakerLabel,
        Boolean(project.meta?.showSpeakerTagOnPill)
      );
    }
  }

  drawClipTexts(ctx, clips, charById, Boolean(project.meta?.showSpeakerTagOnPill));

  // Above everything else, as a transition between two clips is in an editor
  drawTransitionOverlay(ctx, project, index, timeSec);

  return { beat, beatIndex: index, directWebglActive, filter: beat.filter || 'none' };
  } finally {
    ctx.restore();
  }
}

/**
 * Renders ONLY the transparent 2D overlay layer (Producer cutout, split dim/divider,
 * stickers/props, transitions, and Bilibili pill / Game ADV subtitles) for native Unity D3D11 compositing.
 */
export async function render2dOverlayOnly(opts: {
  ctx: CanvasRenderingContext2D;
  project: KwsProject;
  beat: KwsBeat;
  localTime: number;
  characters: CharacterMeta[];
}): Promise<void> {
  const { ctx, project, beat, localTime, characters } = opts;
  const cw = ctx.canvas?.width || W;
  const ch = ctx.canvas?.height || H;
  ctx.save();
  ctx.setTransform(cw / W, 0, 0, ch / H, 0, 0);
  try {
    ctx.clearRect(0, 0, W, H);
    const charById = new Map(characters.map(c => [c.id, c]));
    const speakerMeta = charById.get(beat.speaker);
    const actors = beat.actors || [];

    if (beat.layout === 'split' && actors.length >= 2) {
      const halves: Array<{ actor: KwsActor; dx: number; dw: number }> = [
        { actor: actors[0], dx: 0, dw: 958 },
        { actor: actors[1], dx: 962, dw: 958 },
      ];
      for (const half of halves) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(half.dx, 0, half.dw, H);
        ctx.clip();
        if (half.actor.kind === '2d-silhouette') {
          await drawProducerSilhouette(ctx, half.actor, { x: half.dx, y: 0, w: half.dw, h: H }, 0.5);
        }
        const shouldDim = half.actor.dimmed ?? (beat.speaker !== half.actor.id && beat.speaker !== 'narrator');
        if (shouldDim) {
          ctx.fillStyle = 'rgba(14, 18, 28, 0.44)';
          ctx.fillRect(half.dx, 0, half.dw, H);
        }
        ctx.restore();
      }
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(958, 0, 4, H);
    } else if (beat.layout !== 'empty') {
      const actors2d = actors.filter(a => a.kind === '2d-silhouette');
      for (const pActor of actors2d) {
        const ratio = actors.length === 1 ? 0.5 : pActor.slot === 'left' ? 0.30 : pActor.slot === 'right' ? 0.70 : 0.5;
        await drawProducerSilhouette(ctx, pActor, { x: 0, y: 0, w: W, h: H }, ratio);
      }
    }

    for (const prop of beat.props || []) {
      if (!prop?.src) continue;
      const img = await loadImageCached(prop.src);
      if (!img) continue;
      const baseSize = 260 * (prop.scale || 1);
      const aspect = (img.naturalWidth || 1) / Math.max(1, img.naturalHeight || 1);
      const pw = aspect >= 1 ? baseSize : baseSize * aspect;
      const ph = aspect >= 1 ? baseSize / aspect : baseSize;
      let animScale = 1;
      let animOffsetY = 0;
      let alpha = 1;
      if (prop.anim === 'pop' && localTime > 0.02) {
        const t = Math.min(1, localTime / 0.25);
        animScale = 0.6 + 0.4 * (1 - Math.pow(1 - t, 3));
        alpha = t;
      } else if (prop.anim === 'slide' && localTime > 0.02) {
        const t = Math.min(1, localTime / 0.3);
        animOffsetY = (1 - Math.pow(1 - t, 3)) * 60;
        alpha = t;
      } else if (prop.anim === 'float') {
        animOffsetY = Math.sin(localTime * 3.2) * 10;
      }
      const cx = (prop.x ?? 0.8) * W;
      const cy = (prop.y ?? 0.35) * H + animOffsetY;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 6;
      ctx.translate(cx, cy);
      ctx.scale(animScale, animScale);
      ctx.drawImage(img, -pw / 2, -ph / 2, pw, ph);
      ctx.restore();
    }

    const clips = (project.clips || []).filter(clip => isClipActive(clip, beat.startTime + localTime));
    await drawClipPictures(ctx, clips, beat.startTime + localTime, false);
    if (beat.filter === 'thought-vignette') drawScreenFilter(ctx, beat);

    if (beat.text?.trim()) {
      const speakerLabel = beat.speakerDisplayName || speakerMeta?.name || beat.speaker;
      if (project.meta?.subtitleStyle === 'game-adv') {
        drawGameAdvSubtitle(ctx, beat.text, speakerMeta, speakerLabel);
      } else {
        drawBilibiliPillSubtitle(
          ctx,
          beat.text,
          speakerMeta,
          speakerLabel,
          Boolean(project.meta?.showSpeakerTagOnPill)
        );
      }
    }

    drawClipTexts(ctx, clips, charById, Boolean(project.meta?.showSpeakerTagOnPill));
    drawTransitionOverlay(ctx, project, project.beats.indexOf(beat), beat.startTime + localTime);
  } finally {
    ctx.restore();
  }
}
