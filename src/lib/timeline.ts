import { layClips } from '../../shared/clips.mjs';
import type { KwsBeat, KwsProject } from '../types/project';

const round = (value: number, digits = 1000) => Math.round(value * digits) / digits;

function estimateSpeech(beat: KwsBeat): number {
  const length = Math.max(2, (beat.ttsText || beat.text || '').replace(/\s+/g, '').length);
  return round(Math.min(18, Math.max(1.2, length / 6 + 0.5)), 100);
}

// Lays the beats out one after another. A beat whose timing did not change is
// returned as the same object, so the rows and clips drawn from it can be skipped.
export function localReflow(doc: KwsProject): KwsProject {
  const defaultPause = doc.meta?.defaultPauseSec ?? 0.35;
  let cursor = 0;
  const beats = (doc.beats || []).map((b, i) => {
    const lead = b.transition && b.transition !== 'none' ? Math.max(0.25, b.transitionDurationSec || 0.55) : 0;
    const pause = Number.isFinite(Number(b.pauseAfterSec)) ? Math.max(0, Number(b.pauseAfterSec)) : defaultPause;
    const speech = b.voice?.durationSec && b.voice.durationSec > 0.1 ? b.voice.durationSec : estimateSpeech(b);
    const hold = b.manualDurationSec && b.manualDurationSec > 0.2 ? b.manualDurationSec : speech + pause;
    const timing = {
      id: b.id || `b${String(i + 1).padStart(3, '0')}`,
      transitionDurationSec: lead,
      pauseAfterSec: pause,
      startTime: round(cursor),
      speechStart: round(cursor + lead),
      speechDuration: round(speech),
      duration: round(lead + hold),
    };
    cursor += timing.duration;
    const same = (Object.keys(timing) as Array<keyof typeof timing>).every(key => b[key] === timing[key]);
    return same ? b : { ...b, ...timing };
  });
  return { ...doc, meta: { ...doc.meta, totalDuration: round(cursor) }, beats, clips: layClips(doc.clips, beats) };
}

export interface BgmSpan { beatId: string; file: string; volume: number; start: number; end: number }

// The stretches of time during which a BGM plays, by the rules of the export.
export function bgmSpans(project: KwsProject): BgmSpan[] {
  const spans: BgmSpan[] = [];
  let open: BgmSpan | null = null;
  for (const beat of project.beats) {
    const action = beat.bgm?.action || 'keep';
    if (action === 'keep' || (action === 'play' && (!beat.bgm.file || open?.file === beat.bgm.file))) continue;
    if (open) open.end = beat.startTime;
    open = null;
    if (action === 'play') {
      open = { beatId: beat.id, file: beat.bgm.file, volume: beat.bgm.volume ?? 0.35, start: beat.startTime, end: project.meta.totalDuration };
      spans.push(open);
    }
  }
  return spans;
}

export function formatTimecode(sec: number): string {
  const two = (value: number) => String(Math.floor(value)).padStart(2, '0');
  return `${two(sec / 60)}:${two(sec % 60)}:${two((sec % 1) * 100)}`;
}
