import React, { useMemo, useRef } from 'react';
import { TRANSITION_SOUND, transitionSounds, transitionWindow } from '../../shared/transition.mjs';
import { bgmSpans } from '../lib/timeline';
import { VolumeLine, trackPointer } from './VolumeControl';
import type { CharacterMeta, KwsBeat, KwsClip, KwsProject } from '../types/project';

interface TimelineProps {
  project: KwsProject;
  characters: CharacterMeta[];
  selectedBeatId: string;
  selectedClipId: string;
  // While something is dragged over the window, tracks that are still empty show up too.
  receiving: boolean;
  pxPerSec: number;
  timeRef: React.RefObject<number>;
  playheadRef: React.RefObject<HTMLDivElement | null>;
  onPick: (beatId: string, timeSec: number) => void;
  onPickTransition: (beatId: string) => void;
  onScrub: (timeSec: number, done: boolean) => void;
  onPickClip: (clip: KwsClip, seek: boolean) => void;
  onMoveClip: (id: string, startSec: number) => void;
  onChangeClip: (id: string, patch: Partial<KwsClip>, tag?: string) => void;
  onVoiceVolume: (beatId: string, volume: number) => void;
  onMusicVolume: (beatId: string, volume: number) => void;
  onPickMusic: (beatId: string) => void;
}

interface Track { badge: string; name: string; tone: 'text' | 'video' | 'audio' }

const row = (index: number) => ({ '--row': index }) as React.CSSProperties;

const overlap = (a: KwsClip, b: KwsClip) => a.startTime < b.startTime + b.length - 0.001 && b.startTime < a.startTime + a.length - 0.001;

// Clips that overlap go to separate rows. Later ones are drawn over earlier ones,
// so they get the upper row, as in every editor.
function packRows(clips: KwsClip[]): KwsClip[][] {
  const rows: KwsClip[][] = [];
  for (const clip of clips) {
    const row = rows.reduce((top, items, i) => (items.some(other => overlap(other, clip)) ? i + 1 : top), 0);
    (rows[row] ??= []).push(clip);
  }
  return rows.reverse();
}

/** All tracks from top to bottom; the number of clip rows depends on the project. */
function layoutTracks(clips: KwsClip[], receiving: boolean) {
  const tracks: Track[] = [];
  const clipRows = new Map<string, number>();
  const add = (badge: string, name: string, tone: Track['tone']) => tracks.push({ badge, name, tone }) - 1;
  const addClips = (kinds: Array<KwsClip['kind']>, badge: string, name: string, tone: Track['tone'], always: boolean) => {
    const rows = packRows(clips.filter(clip => kinds.includes(clip.kind)));
    rows.forEach((items, i) => {
      const index = add(i ? '' : badge, i ? '' : name, tone);
      for (const clip of items) clipRows.set(clip.id, index);
    });
    if (!rows.length && always) add(badge, name, tone);
  };
  addClips(['text'], 'T2', '附加字幕', 'text', false);
  const text = add('T1', '字幕', 'text');
  addClips(['image', 'video'], 'V3', '画面素材', 'video', receiving);
  const cast = add('V2', '角色演出', 'video');
  const scene = add('V1', '场景 · 转场', 'video');
  const voice = add('A1', '对白配音', 'audio');
  const music = add('A2', 'BGM · 音效', 'audio');
  addClips(['audio'], 'A3', '音频素材', 'audio', receiving);
  return { tracks, clipRows, text, cast, scene, voice, music };
}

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
  // Row of the subtitle track, then of the three tracks that follow the imported pictures.
  textRow: number;
  castRow: number;
  onPick: TimelineProps['onPick'];
  onVoiceVolume: TimelineProps['onVoiceVolume'];
}

// The clips of one beat on the first four tracks; redrawn only when it changes.
const BeatClips = React.memo<ClipsProps>(({ beat, speaker, cast, selected, pxPerSec, textRow, castRow, onPick, onVoiceVolume }) => {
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
      <div className={`tl-clip text${mark}`} style={{ ...row(textRow), ...body }} onPointerDown={pick(speech)} title={`${speaker}：${beat.text}`}>
        <b>{speaker}</b><span>{beat.text}</span>
      </div>
      <div className={`tl-clip cast${mark}`} style={{ ...row(castRow), ...body }} onPointerDown={pick(speech)} title={cast}>
        {beat.layout === 'split' && <i>分屏</i>}<span>{cast || '空镜'}</span>
      </div>
      <div className={`tl-clip scene${mark}`} style={{ ...row(castRow + 1), ...body }} onPointerDown={pick(speech)}>
        {beat.filter === 'thought-vignette' && <i>内心</i>}
        {beat.filter === 'memory-bw' && <i>回忆</i>}
        <span>{fileName(beat.background?.value || '默认').replace(/^env_[23]d_(adv_)?/u, '')}</span>
      </div>
      <div className={`tl-clip voice${beat.voice?.status === 'mock' ? ' mock' : ''}${mark}`} style={{ ...row(castRow + 2), ...box(speech, voiceSec) }} onPointerDown={pick(speech)}>
        {wave
          ? <svg preserveAspectRatio="none" viewBox={`0 0 ${(curve?.length || 1) - 1} 24`}><path d={wave} /></svg>
          : <span>{voiceSec.toFixed(1)}s</span>}
        {beat.voice?.audioUrl && (
          <VolumeLine volume={beat.voiceVolume ?? 1} onChange={volume => onVoiceVolume(beat.id, volume)} onGrab={() => { if (!selected) onPick(beat.id, speech); }} />
        )}
      </div>
    </>
  );
});

interface FreeClipProps {
  clip: KwsClip;
  rowIndex: number;
  selected: boolean;
  pxPerSec: number;
  // Moves a time to a nearby cut or the playhead
  snap: (timeSec: number) => number;
  onPick: TimelineProps['onPickClip'];
  onMove: TimelineProps['onMoveClip'];
  onChange: TimelineProps['onChangeClip'];
}

const MIN_CLIP_SEC = 0.1;

// A clip that can be moved by its body and trimmed at both ends.
const FreeClip: React.FC<FreeClipProps> = ({ clip, rowIndex, selected, pxPerSec, snap, onPick, onMove, onChange }) => {
  const sound = clip.kind === 'audio' || clip.kind === 'video';
  const end = clip.startTime + clip.length;
  const trim = clip.trimSec || 0;

  const grab = (part: 'body' | 'start' | 'end') => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onPick(clip, false);
    trackPointer(e, dx => {
      const shift = dx / pxPerSec;
      if (part === 'body') {
        const start = snap(clip.startTime + shift);
        const byEnd = snap(end + shift) - clip.length;
        // Whichever edge snapped; the start when neither or both did.
        const free = clip.startTime + shift;
        onMove(clip.id, Math.max(0, start !== free || byEnd === free ? start : byEnd));
      } else if (part === 'end') {
        const longest = sound && clip.sourceSec ? clip.sourceSec - trim : Infinity;
        onChange(clip.id, { durationSec: Math.max(MIN_CLIP_SEC, Math.min(longest, snap(end + shift) - clip.startTime)) }, `${clip.id}-end`);
      } else {
        const earliest = Math.max(0, sound ? clip.startTime - trim : 0);
        const start = Math.max(earliest, Math.min(end - MIN_CLIP_SEC, snap(clip.startTime + shift)));
        onChange(clip.id, {
          startTime: start,
          durationSec: end - start,
          ...(sound ? { trimSec: trim + start - clip.startTime } : {}),
        }, `${clip.id}-start`);
      }
    }, moved => { if (!moved) onPick(clip, true); });
  };

  return (
    <div
      className={`tl-clip free ${clip.kind}${selected ? ' selected' : ''}`}
      style={{ ...row(rowIndex), left: clip.startTime * pxPerSec, width: Math.max(14, clip.length * pxPerSec - 1) }}
      title={clip.kind === 'text' ? clip.text : clip.name} onPointerDown={grab('body')}
    >
      <span>{clip.kind === 'text' ? clip.text || '空字幕' : clip.name}</span>
      {sound && <VolumeLine volume={clip.volume ?? 1} onChange={volume => onChange(clip.id, { volume }, `${clip.id}-volume`)} onGrab={() => onPick(clip, false)} />}
      <div className="tl-edge start" onPointerDown={grab('start')} />
      <div className="tl-edge end" onPointerDown={grab('end')} />
    </div>
  );
};

const SNAP_PX = 7;

const TimelineBase: React.FC<TimelineProps> = ({
  project, characters, selectedBeatId, selectedClipId, receiving, pxPerSec, timeRef, playheadRef, onPick, onPickTransition, onScrub,
  onPickClip, onMoveClip, onChangeClip, onVoiceVolume, onMusicVolume, onPickMusic,
}) => {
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
  const clips = project.clips || [];
  const rows = useMemo(() => layoutTracks(clips, receiving), [clips, receiving]);

  const snap = (time: number) => {
    let best = time;
    let distance = SNAP_PX / pxPerSec;
    for (const edge of [timeRef.current, project.meta.totalDuration, ...project.beats.map(b => b.startTime)]) {
      if (Math.abs(edge - time) < distance) {
        best = edge;
        distance = Math.abs(edge - time);
      }
    }
    return best;
  };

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
        {rows.tracks.map((track, i) => (
          <div key={i} className="tl-label">{track.badge && <em className={track.tone}>{track.badge}</em>}{track.name}</div>
        ))}
      </div>

      <div ref={scrollRef} className="tl-scroll">
        <div ref={innerRef} className="tl-inner" style={{ width: Math.ceil((total + 2) * pxPerSec), '--rows': rows.tracks.length } as React.CSSProperties} onPointerDown={startScrub}>
          <div className="tl-ruler">
            {ticks.map(sec => (
              <div key={sec} className="tl-tick" style={{ left: sec * pxPerSec }}>{Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')}</div>
            ))}
          </div>
          {rows.tracks.map((_, i) => <div key={i} className="tl-lane" />)}

          {project.beats.map(beat => (
            <BeatClips
              key={beat.id}
              beat={beat}
              speaker={beat.speakerDisplayName || names.get(beat.speaker) || beat.speaker}
              cast={beat.actors.map(a => names.get(a.id) || a.id).join(' / ')}
              selected={beat.id === selectedBeatId}
              pxPerSec={pxPerSec}
              textRow={rows.text}
              castRow={rows.cast}
              onPick={onPick}
              onVoiceVolume={onVoiceVolume}
            />
          ))}
          {clips.map(clip => (
            <FreeClip
              key={clip.id} clip={clip} rowIndex={rows.clipRows.get(clip.id) ?? 0} selected={clip.id === selectedClipId}
              pxPerSec={pxPerSec} snap={snap} onPick={onPickClip} onMove={onMoveClip} onChange={onChangeClip}
            />
          ))}

          {transitions.map(span => (
            <div
              key={span.beatId}
              className={`tl-transition${span.beatId === selectedBeatId ? ' selected' : ''}`}
              style={{ ...row(rows.scene), left: span.start * pxPerSec, width: Math.max(10, (span.end - span.start) * pxPerSec) }}
              title="彩条转场"
              onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); onPickTransition(span.beatId); } }}
            />
          ))}
          {music.map(span => (
            <div
              key={span.start} className="tl-clip music" title="点击打开音乐设置"
              style={{ ...row(rows.music), left: span.start * pxPerSec, width: Math.max(14, (span.end - span.start) * pxPerSec - 1) }}
              onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); onPickMusic(span.beatId); } }}
            >
              <span>♪ {fileName(span.file)}</span>
              <VolumeLine volume={span.volume} onChange={volume => onMusicVolume(span.beatId, volume)} onGrab={() => {}} />
            </div>
          ))}
          {sounds.map(sound => (
            <div
              key={sound.beatId}
              className="tl-clip sound"
              style={{ ...row(rows.music), left: sound.time * pxPerSec, width: Math.max(10, TRANSITION_SOUND.durationSec * pxPerSec) }}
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
