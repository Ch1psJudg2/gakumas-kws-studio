// Free clips: extra subtitles and imported pictures, videos and sounds.
//
// Lines move whenever a voice gets longer or shorter, so a clip is pinned to the
// line it starts in (beatId + offsetSec) and moves along with it.

const KINDS = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'],
  video: ['.mp4', '.webm', '.mov', '.m4v', '.mkv'],
  audio: ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus'],
};
const MIN_LENGTH = 0.1;

const round = value => Math.round(value * 1000) / 1000;

/** 'image', 'video', 'audio' or '' by the file extension of a name or an address. */
export function mediaKind(name) {
  const ext = /\.[a-z0-9]+(?=$|[?#])/iu.exec(String(name || ''))?.[0].toLowerCase() || '';
  return Object.keys(KINDS).find(kind => KINDS[kind].includes(ext)) || '';
}

/** The line that is on screen at a time, and how far into it that is. */
export function anchorAt(beats, timeSec) {
  const time = Math.max(0, timeSec);
  const beat = beats.find(b => time < b.startTime + b.duration) || beats[beats.length - 1];
  return beat ? { beatId: beat.id, offsetSec: round(time - beat.startTime) } : { beatId: '', offsetSec: 0 };
}

/**
 * Works out where every clip starts and how long it lasts, after the lines were
 * laid out. A clip whose line is gone stays at the time where it was.
 * Unchanged clips are returned as the same objects.
 */
export function layClips(clips, beats) {
  if (!Array.isArray(clips) || !clips.length || !beats.length) return clips || [];
  const byId = new Map(beats.map(b => [b.id, b]));
  return clips.map(clip => {
    const anchor = byId.has(clip.beatId)
      ? { beatId: clip.beatId, offsetSec: round(Math.max(0, Number(clip.offsetSec) || 0)) }
      : anchorAt(beats, Number(clip.startTime) || 0);
    const beat = byId.get(anchor.beatId);
    const wanted = Number(clip.durationSec) > 0 ? Number(clip.durationSec) : beat.duration - anchor.offsetSec;
    const placed = { ...anchor, startTime: round(beat.startTime + anchor.offsetSec), length: round(Math.max(MIN_LENGTH, wanted)) };
    return Object.keys(placed).every(key => clip[key] === placed[key]) ? clip : { ...clip, ...placed };
  });
}

/** Start of the run of lines that share a background, so that a video keeps going across them. */
export function backgroundStart(beats, index) {
  let first = index;
  const value = beats[index]?.background?.value;
  while (first > 0 && beats[first - 1].background?.type === '2d' && beats[first - 1].background.value === value) first -= 1;
  return beats[first]?.startTime || 0;
}

export const isClipActive = (clip, timeSec) => timeSec >= clip.startTime && timeSec < clip.startTime + clip.length;
