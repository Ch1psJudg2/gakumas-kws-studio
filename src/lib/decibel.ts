// Volumes are stored as factors (1 = unchanged) and shown in decibels.
export const MAX_DB = 20;
export const MIN_DB = -60; // silent from here on

export const toDb = (volume: number) => (volume > 0 ? Math.max(MIN_DB, 20 * Math.log10(volume)) : MIN_DB);

export function fromDb(db: number): number {
  if (db <= MIN_DB) return 0;
  return Math.round(10 ** (Math.min(MAX_DB, db) / 20) * 10000) / 10000;
}

export function formatDb(volume: number): string {
  const db = Math.round(toDb(volume) * 10) / 10;
  if (db <= MIN_DB) return '静音';
  return `${db > 0 ? '+' : ''}${db || 0} dB`;
}

/** Reads "-6", "+3 dB", "−4.5分贝" or "静音"; null when it is none of these. */
export function parseDb(text: string): number | null {
  const clean = text.trim().replace(/[−–—－]/gu, '-').replace('＋', '+');
  if (/^(静音|mute|-∞|-inf)/iu.test(clean)) return MIN_DB;
  const match = /^([+-]?\s*\d+(?:\.\d+)?)\s*(?:db|b|分贝)?$/iu.exec(clean);
  return match ? Math.max(MIN_DB, Math.min(MAX_DB, Number(match[1].replace(/\s/gu, '')))) : null;
}
