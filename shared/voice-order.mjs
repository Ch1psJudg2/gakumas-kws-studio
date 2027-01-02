const V5_SPEAKERS = new Set(['nasr', 'krnh', 'producer', 'narrator']);

/**
 * Return a shallow copy of beats ordered by (engineGroup, speaker, originalIndex)
 * so multi-character batch synthesis switches v4.1 <-> v5 VRAM at most once.
 */
export function orderBeatsForBatchSynthesis(beats = []) {
  return [...(Array.isArray(beats) ? beats : [])]
    .map((beat, index) => ({ beat, index }))
    .sort((a, b) => {
      const sa = String(a.beat?.speaker || '');
      const sb = String(b.beat?.speaker || '');
      const ga = V5_SPEAKERS.has(sa) ? 1 : 0;
      const gb = V5_SPEAKERS.has(sb) ? 1 : 0;
      if (ga !== gb) return ga - gb;
      if (sa !== sb) return sa.localeCompare(sb);
      return a.index - b.index;
    })
    .map(item => item.beat);
}
