import type { KwsBeat } from '../src/types/project';

export const TRANSITION_SOUND: Readonly<{ url: string; durationSec: number; volume: number }>;
export function transitionWindow(beats: KwsBeat[], index: number): { index: number; start: number; cut: number; end: number } | null;
export function transitionProgress(beats: KwsBeat[], index: number, timeSec: number): number | null;
export function transitionSounds(beats: KwsBeat[]): Array<{ beatId: string; time: number }>;
