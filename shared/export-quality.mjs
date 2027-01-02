// Picture quality of an export: how many bits the encoders may use.

export const EXPORT_QUALITIES = [
  { id: 'small', label: '小体积', mbps: 4.5, cq: 31, crf: 24 },
  { id: 'standard', label: '标准', mbps: 7, cq: 28, crf: 21 },
  { id: 'high', label: '高画质', mbps: 14, cq: 23, crf: 18 },
];

export const exportQuality = id => EXPORT_QUALITIES.find(q => q.id === id) || EXPORT_QUALITIES[1];

/** Bits per second of a 1080p picture. Half the frames need more than half the bits. */
export const exportBitrate = (id, fps) => Math.round(exportQuality(id).mbps * 1e6 * (fps > 30 ? 1 : 0.7));
