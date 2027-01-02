import type { KwsBeat, KwsClip } from '../src/types/project';

export function mediaKind(name: string): 'image' | 'video' | 'audio' | '';
export function anchorAt(beats: KwsBeat[], timeSec: number): { beatId: string; offsetSec: number };
export function layClips(clips: KwsClip[] | undefined, beats: KwsBeat[]): KwsClip[];
export function backgroundStart(beats: KwsBeat[], index: number): number;
export function isClipActive(clip: KwsClip, timeSec: number): boolean;
