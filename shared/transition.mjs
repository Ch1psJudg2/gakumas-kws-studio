// When a transition runs and when its sound starts. Used by the preview, the
// timeline and the MP4 export, so the three always agree.
//
// A transition belongs to the beat it leads into and lies across the cut: one
// half over the end of the previous beat, one half over the start of its own.
// The own half (transitionDurationSec) is time the reflow already reserves
// before the line is spoken, so transitions never move a beat.

export const TRANSITION_SOUND = Object.freeze({
  url: '/presets/transition/macaron-stripes.wav',
  durationSec: 0.6,
  volume: 0.85,
});

// The sound follows the first stripes in, as in the reference edit.
const SOUND_DELAY = 0.12;

export function transitionWindow(beats, index) {
  const beat = beats?.[index];
  const lead = Number(beat?.transitionDurationSec) || 0;
  if (!beat || !beat.transition || beat.transition === 'none' || lead <= 0) return null;
  const cut = Number(beat.startTime) || 0;
  const before = index > 0 ? Math.min(lead, Number(beats[index - 1].duration) || 0) : 0;
  return { index, start: cut - before, cut, end: cut + lead };
}

// Progress 0..1 with the cut at 0.5, or null outside of any transition.
export function transitionProgress(beats, index, timeSec) {
  for (const i of [index, index + 1]) {
    const span = transitionWindow(beats, i);
    if (!span || timeSec < span.start || timeSec >= span.end) continue;
    return timeSec < span.cut
      ? 0.5 * (timeSec - span.start) / (span.cut - span.start)
      : 0.5 + 0.5 * (timeSec - span.cut) / (span.end - span.cut);
  }
  return null;
}

export function transitionSounds(beats) {
  return (beats || []).flatMap((beat, index) => {
    const span = transitionWindow(beats, index);
    return span ? [{ beatId: beat.id, time: span.start + (span.end - span.start) * SOUND_DELAY }] : [];
  });
}
