// Pictures for the canvas, for the preview and the export. A canvas only ever draws
// the first frame of an <img>, so GIF and WebP animations are decoded here and the
// frame is picked by time: the same time always gives the same picture.

import { frameAt, frameSeconds } from '../../shared/frame-times.mjs';

export type StillPicture = HTMLImageElement | ImageBitmap;

interface Animation {
  ends: number[];
  frame(index: number): Promise<ImageBitmap | null>;
}

// Stickers are drawn a few hundred pixels wide.
const MAX_SIDE = 720;
// Decoded frames kept per file. A longer animation is decoded again as it plays.
const MAX_BYTES = 96 * 1024 * 1024;

const images = new Map<string, Promise<HTMLImageElement | null>>();
const animations = new Map<string, Promise<Animation | null>>();

export function loadImageCached(url: string): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  const existing = images.get(url);
  if (existing) return existing;
  const loaded = new Promise<HTMLImageElement | null>(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      // Ask again next time: the file may only be on its way.
      images.delete(url);
      resolve(null);
    };
    img.src = url;
  });
  images.set(url, loaded);
  return loaded;
}

async function decodeAnimation(url: string): Promise<Animation | null> {
  const type = /\.webp(?:$|[?#])/i.test(url) ? 'image/webp' : 'image/gif';
  if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(type))) return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  const decoder = new ImageDecoder({ data: await response.arrayBuffer(), type, preferAnimation: true });
  await decoder.completed;
  await decoder.tracks.ready;
  const count = decoder.tracks.selectedTrack?.frameCount || 0;
  if (count < 2) {
    decoder.close();
    return null;
  }

  const kept = new Map<number, ImageBitmap>();
  let limit = count;
  const decode = async (index: number) => {
    const { image } = await decoder.decode({ frameIndex: index });
    try {
      const scale = Math.min(1, MAX_SIDE / Math.max(image.displayWidth, image.displayHeight));
      const resizeWidth = Math.max(1, Math.round(image.displayWidth * scale));
      const resizeHeight = Math.max(1, Math.round(image.displayHeight * scale));
      limit = Math.max(2, Math.floor(MAX_BYTES / (resizeWidth * resizeHeight * 4)));
      const bitmap = await createImageBitmap(image, { resizeWidth, resizeHeight, resizeQuality: 'high' });
      kept.set(index, bitmap);
      // The oldest goes first; the one that was just asked for stays.
      while (kept.size > limit) {
        const [oldest, picture] = kept.entries().next().value!;
        kept.delete(oldest);
        picture.close();
      }
      return { bitmap, seconds: frameSeconds(image.duration) };
    } finally {
      image.close();
    }
  };

  const ends: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const { seconds } = await decode(index);
    ends.push((ends[index - 1] || 0) + seconds);
  }
  if (count <= limit) decoder.close();
  // One at a time, so that a frame is not thrown away while it is being waited for.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    ends,
    frame(index) {
      const ready = kept.get(index);
      if (ready) return Promise.resolve(ready);
      const next = queue.then(async () => kept.get(index) || (await decode(index)).bitmap).catch(() => null);
      queue = next;
      return next;
    },
  };
}

/** The picture of a file at a time. `timeSec` counts from when it appears. */
export async function pictureAt(url: string, timeSec: number): Promise<StillPicture | null> {
  if (!url) return null;
  if (/\.(?:gif|webp)(?:$|[?#])/i.test(url)) {
    let animation = animations.get(url);
    if (!animation) {
      animation = decodeAnimation(url).catch(() => null);
      animations.set(url, animation);
    }
    const moving = await animation;
    const frame = moving && (await moving.frame(frameAt(moving.ends, timeSec)));
    if (frame) return frame;
  }
  return loadImageCached(url);
}
