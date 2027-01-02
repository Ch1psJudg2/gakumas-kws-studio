// Which frame of an animated picture (GIF, WebP) is on screen at a time.

/** Browsers show frames without a sensible duration for a tenth of a second. */
export const frameSeconds = micros => (Number(micros) > 10_000 ? micros / 1e6 : 0.1);

/** `ends[i]` is when frame i is over. The animation repeats for as long as it is shown. */
export function frameAt(ends, timeSec) {
  const length = ends[ends.length - 1] || 0;
  if (ends.length < 2 || !(length > 0)) return 0;
  const time = Math.max(0, timeSec) % length;
  let low = 0;
  let high = ends.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (time + 1e-6 < ends[middle]) high = middle;
    else low = middle + 1;
  }
  return low;
}
