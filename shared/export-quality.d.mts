export type ExportQualityId = 'small' | 'standard' | 'high';
export interface ExportQuality { id: ExportQualityId; label: string; mbps: number; cq: number; crf: number }
export const EXPORT_QUALITIES: ExportQuality[];
export function exportQuality(id: string): ExportQuality;
export function exportBitrate(id: string, fps: number): number;
