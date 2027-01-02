import React, { useMemo, useRef } from 'react';
import { TRANSITION_SOUND, transitionSounds, transitionWindow } from '../../shared/transition.mjs';
import { bgmSpans } from '../lib/timeline';
import type { CharacterMeta, KwsBeat, KwsProject } from '../types/project';

interface TimelineProps {
  project: KwsProject;
  characters: CharacterMeta[];
  selectedBeatId: string;
  pxPerSec: number;
  playheadRef: React.RefObject<HTMLDivElement | null>;
  onPick: (beatId: string, timeSec: number) => void;
  onPickTransition: (beatId: string) => void;
  onScrub: (timeSec: number, done: boolean) => void;
}

const TRACKS = [
  { badge: 'T1', name: '字幕', tone: 'text' },
  { badge: 'V2', name: '角色演出', tone: 'video' },
  { badge: 'V1', name: '场景 · 转场', tone: 'video' },
  { badge: 'A1', name: '对白配音', tone: 'audio' },
  { badge: 'A2', name: 'BGM · 音效', tone: 'audio' },
];

const fileName = (path: string) => {
  const name = path.split('/').pop() || path;
  try { return decodeURIComponent(name); } catch { return name; }
};

// One closed path instead of a bar per sample: a long project has thousands.
function waveformPath(curve: number[]): string {
  const top = curve.map((v, i) => `${i},${(12 - Math.max(0.5, v * 10)).toFixed(1)}`);
  const bottom = curve.map((v, i) => `${i},${(12 + Math.max(0.5, v * 10)).toFixed(1)}`).reverse();
  return `M${top.join('L')}L${bottom.join('L')}Z`;
}

interface ClipsProps {
  beat: KwsBeat;
  speaker: string;
  cast: string;
  selected: boolean;
  pxPerSec: number;
  onPick: TimelineProps['onPick'];
}

// The clips of one beat on the first four tracks; redrawn only when it changes.
const BeatClips = React.memo<ClipsProps>(({ beat, speaker, cast, selected, pxPerSec, onPick }) => {
  const speech = beat.speechStart ?? beat.startTime;
  const box = (start: number, duration: number) => ({ left: start * pxPerSec, width: Math.max(14, duration * pxPerSec - 1) });
  const body = box(beat.startTime, beat.duration);
  const curve = beat.voice?.lipCurve;
  const wave = useMemo(() => (curve && curve.length > 1 ? waveformPath(curve) : ''), [curve]);
  const voiceSec = beat.voice?.durationSec || beat.speechDuration || 1;
  const mark = selected ? ' selected' : '';
  const pick = (time: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onPick(beat.id, time);
  };

  return (
    <>
      <div className={`tl-clip lane-0 text${mark}`} style={body} onPointerDown={pick(speech)} title={`${speaker}：${beat.text}`}>
        <b>{speaker}</b><span>{beat.text}</span>
      </div>
      <div className={`tl-clip lane-1 cast${mark}`} style={body} onPointerDown={pick(speech)} title={cast}>
        {beat.layout === 'split' && <i>分屏</i>}<span>{cast || '空镜'}</span>
      </div>
      <div className={`tl-clip lane-2 scene${mark}`} style={body} onPointerDown={pick(speech)}>
        {beat.filter === 'thought-vignette' && <i>内心</i>}
        {beat.filter === 'memory-bw' && <i>回忆</i>}
        <span>{fileName(beat.background?.value || '默认').replace(/^env_3d_adv_/u, '')}</span>
      </div>
      <div className={`tl-clip lane-3 voice${beat.voice?.status === 'mock' ? ' mock' : ''}${mark}`} style={box(speech, voiceSec)} onPointerDown={pick(speech)}>
        {wave
          ? <svg preserveAspectRatio="none" viewBox={`0 0 ${(curve?.length || 1) - 1} 24`}><path d={wave} /></svg>
          : <span>{voiceSec.toFixed(1)}s</span>}
      </div>
    </>
  );
});

const TimelineBase: React.FC<TimelineProps> = ({ project, characters, selectedBeatId, pxPerSec, playheadRef, onPick, onPickTransition, onScrub }) => {
  const innerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const names = useMemo(() => new Map(characters.map(c => [c.id, c.name])), [characters]);
  const total = Math.max(10, project.meta.totalDuration || 10);

  const ticks = useMemo(() => {
    const step = pxPerSec >= 80 ? 1 : pxPerSec >= 35 ? 2 : 5;
    return Array.from({ length: Math.floor(total / step) + 2 }, (_, i) => i * step);
  }, [total, pxPerSec]);

  const transitions = useMemo(
    () => project.beats.flatMap((beat, i) => {
      const span = transitionWindow(project.beats, i);
      return span ? [{ ...span, beatId: beat.id }] : [];
    }),
    [project.beats]
  );
  const sounds = useMemo(() => transitionSounds(project.beats), [project.beats]);
  const music = useMemo(() => bgmSpans(project), [project]);

  const startScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const timeAt = (clientX: number) => {
      const left = innerRef.current?.getBoundingClientRect().left || 0;
      return Math.max(0, Math.min(project.meta.totalDuration, (clientX - left) / pxPerSec));
    };
    let time = timeAt(e.clientX);
    onScrub(time, false);

    const onMove = (ev: PointerEvent) => {
      const scroller = scrollRef.current;
      if (scroller) {
        const view = scroller.getBoundingClientRect();
        const before = view.left + 28 - ev.clientX;
        const after = ev.clientX - (view.right - 28);
        if (before > 0) scroller.scrollLeft -= Math.min(24, before);
        else if (after > 0) scroller.scrollLeft += Math.min(24, after);
      }
      time = timeAt(ev.clientX);
      onScrub(time, false);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      onScrub(time, true);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div className="timeline-body">
      <div className="tl-labels">
        <div className="tl-corner" />
        {TRACKS.map(track => (
          <div key={track.badge} className="tl-label"><em className={track.tone}>{track.badge}</em>{track.name}</div>
        ))}
      </div>

      <div ref={scrollRef} className="tl-scroll">
        <div ref={innerRef} className="tl-inner" style={{ width: Math.ceil((total + 2) * pxPerSec) }} onPointerDown={startScrub}>
          <div className="tl-ruler">
            {ticks.map(sec => (
              <div key={sec} className="tl-tick" style={{ left: sec * pxPerSec }}>{Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')}</div>
            ))}
          </div>
          {TRACKS.map((track, i) => <div key={track.badge} className={`tl-lane lane-${i}`} />)}

          {project.beats.map(beat => (
            <BeatClips
              key={beat.id}
              beat={beat}
              speaker={beat.speakerDisplayName || names.get(beat.speaker) || beat.speaker}
              cast={beat.actors.map(a => names.get(a.id) || a.id).join(' / ')}
              selected={beat.id === selectedBeatId}
              pxPerSec={pxPerSec}
              onPick={onPick}
            />
          ))}

          {transitions.map(span => (
            <div
              key={span.beatId}
              className={`tl-transition lane-2${span.beatId === selectedBeatId ? ' selected' : ''}`}
              style={{ left: span.start * pxPerSec, width: Math.max(10, (span.end - span.start) * pxPerSec) }}
              title="彩条转场"
              onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); onPickTransition(span.beatId); } }}
            />
          ))}
          {music.map(span => (
            <div key={span.start} className="tl-clip lane-4 music" style={{ left: span.start * pxPerSec, width: Math.max(14, (span.end - span.start) * pxPerSec - 1) }}>
              <span>♪ {fileName(span.file)}</span>
            </div>
          ))}
          {sounds.map(sound => (
            <div
              key={sound.beatId}
              className="tl-clip lane-4 sound"
              style={{ left: sound.time * pxPerSec, width: Math.max(10, TRANSITION_SOUND.durationSec * pxPerSec) }}
              title="转场音效"
            ><span>转场</span></div>
          ))}

          <div ref={playheadRef} className="tl-playhead"><div /></div>
        </div>
      </div>
    </div>
  );
};

export const Timeline = React.memo(TimelineBase);
