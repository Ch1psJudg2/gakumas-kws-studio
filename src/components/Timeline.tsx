import React, { useMemo, useRef, useState } from 'react';
import type { CharacterMeta, KwsBeat, KwsProject } from '../types/project';

interface TimelineProps {
  project: KwsProject;
  characters: CharacterMeta[];
  currentTime: number;
  selectedBeatId: string;
  pxPerSec: number;
  playheadRef?: React.RefObject<HTMLDivElement | null>;
  onSeek: (timeSec: number) => void;
  onScrubStart?: () => void;
  onScrubMove?: (timeSec: number) => void;
  onScrubEnd?: (timeSec: number) => void;
  onSelectBeat: (beat: KwsBeat) => void;
}

const TimelineBase: React.FC<TimelineProps> = ({
  project,
  characters,
  currentTime,
  selectedBeatId,
  pxPerSec,
  playheadRef,
  onSeek,
  onScrubStart,
  onScrubMove,
  onScrubEnd,
  onSelectBeat,
}) => {
  const innerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const charMap = useMemo(() => new Map(characters.map(c => [c.id, c])), [characters]);
  const totalDur = Math.max(10, project.meta.totalDuration || 10);
  const totalWidth = Math.max(820, Math.ceil((totalDur + 2) * pxPerSec));

  const ticks = useMemo(() => {
    const step = pxPerSec >= 80 ? 1 : pxPerSec >= 35 ? 2 : 5;
    const arr: number[] = [];
    for (let s = 0; s <= totalDur + step; s += step) arr.push(s);
    return arr;
  }, [totalDur, pxPerSec]);

  const timeFromClientX = (clientX: number) => {
    const rect = innerRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const x = clientX - rect.left;
    return Math.max(0, Math.min(totalDur, x / pxPerSec));
  };

  const startScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    setDragging(true);
    onScrubStart?.();
    let lastT = timeFromClientX(e.clientX);
    if (onScrubMove) onScrubMove(lastT);
    else onSeek(lastT);

    const onMove = (ev: PointerEvent) => {
      const scroller = scrollRef.current;
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        const edge = 28;
        if (ev.clientX < sr.left + edge) {
          scroller.scrollLeft -= Math.min(24, (sr.left + edge - ev.clientX) * 0.9);
        } else if (ev.clientX > sr.right - edge) {
          scroller.scrollLeft += Math.min(24, (ev.clientX - (sr.right - edge)) * 0.9);
        }
      }
      lastT = timeFromClientX(ev.clientX);
      if (onScrubMove) onScrubMove(lastT);
      else onSeek(lastT);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDragging(false);
      if (onScrubEnd) onScrubEnd(lastT);
      else onSeek(lastT);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div className="timeline-body">
      <div className="tl-labels">
        <div className="tl-label-cell tl-label-ruler">时间标尺</div>
        <div className="tl-label-cell tl-label-story">剧情主线</div>
        <div className="tl-label-cell">角色演出</div>
        <div className="tl-label-cell">场景与滤镜</div>
        <div className="tl-label-cell">对白配音</div>
      </div>

      <div ref={scrollRef} className="tl-scroll">
        <div ref={innerRef} className="tl-inner" style={{ width: totalWidth }}>
          <div className="tl-ruler" onPointerDown={startScrub}>
            {ticks.map(sec => (
              <div key={sec} className="tl-tick" style={{ left: sec * pxPerSec }}>
                {Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')}
              </div>
            ))}
          </div>

          {/* Track 1: Story Spine (GSS sage green) */}
          <div className="tl-lane tl-lane-story">
            {project.beats.map(b => {
              const ch = charMap.get(b.speaker);
              const left = b.startTime * pxPerSec;
              const width = Math.max(22, b.duration * pxPerSec - 2);
              return (
                <div
                  key={b.id}
                  className={`tl-clip story ${b.id === selectedBeatId ? 'selected' : ''}`}
                  style={{ left, width }}
                  onClick={() => { onSelectBeat(b); onSeek(b.speechStart ?? b.startTime); }}
                  title={`${ch?.name || b.speaker}: ${b.text}`}
                >
                  <strong>{ch?.name || b.speaker}</strong>
                  <span style={{ opacity: 0.85 }}>{b.text}</span>
                </div>
              );
            })}
          </div>

          {/* Track 2: Character Performance */}
          <div className="tl-lane">
            {project.beats.map(b => {
              const left = b.startTime * pxPerSec;
              const width = Math.max(22, b.duration * pxPerSec - 2);
              const summary = b.actors
                .map(a => a.kind === '2d-silhouette' ? 'P' : `${a.id}`)
                .join(' / ');
              return (
                <div
                  key={b.id}
                  className={`tl-clip motion ${b.id === selectedBeatId ? 'selected' : ''}`}
                  style={{ left, width }}
                  onClick={() => { onSelectBeat(b); onSeek(b.speechStart ?? b.startTime); }}
                >
                  {b.layout === 'split' ? '[分屏] ' : ''}{summary || '空镜'}
                </div>
              );
            })}
          </div>

          {/* Track 3: Scene / Filter / Transition */}
          <div className="tl-lane">
            {project.beats.map(b => {
              const left = b.startTime * pxPerSec;
              const width = Math.max(22, b.duration * pxPerSec - 2);
              const bg = (b.background?.value || '默认').split('/').pop()?.replace(/^env_3d_adv_/u, '') || '默认';
              return (
                <div
                  key={b.id}
                  className={`tl-clip scene ${b.id === selectedBeatId ? 'selected' : ''}`}
                  style={{ left, width }}
                  onClick={() => { onSelectBeat(b); onSeek(b.startTime); }}
                >
                  {b.transition !== 'none' ? `[${b.transition}] ` : ''}
                  {b.filter !== 'none' ? `[${b.filter}] ` : ''}
                  {bg}
                </div>
              );
            })}
          </div>

          {/* Track 4: Voice & Lip-Sync */}
          <div className="tl-lane">
            {project.beats.map(b => {
              const start = b.speechStart ?? b.startTime;
              const dur = b.voice?.durationSec || b.speechDuration || 1;
              const left = start * pxPerSec;
              const width = Math.max(18, dur * pxPerSec - 2);
              const isMock = b.voice?.status === 'mock';
              const curve = b.voice?.lipCurve || [];
              return (
                <div
                  key={b.id}
                  className={`tl-clip voice ${isMock ? 'mock' : ''} ${b.id === selectedBeatId ? 'selected' : ''}`}
                  style={{ left, width }}
                  onClick={() => { onSelectBeat(b); onSeek(start); }}
                >
                  {curve.length > 1 ? (
                    <svg width="100%" height="100%" preserveAspectRatio="none" viewBox={`0 0 ${curve.length} 24`}>
                      {curve.map((v, i) => {
                        const h = Math.max(1, v * 18);
                        return (
                          <rect
                            key={i}
                            x={i}
                            y={(24 - h) / 2}
                            width="0.85"
                            height={h}
                            fill={isMock ? '#c9a06b' : '#78b498'}
                            opacity="0.8"
                          />
                        );
                      })}
                    </svg>
                  ) : (
                    <span style={{ padding: '0 6px', fontSize: 10, color: 'var(--muted)' }}>{dur.toFixed(1)}s</span>
                  )}
                </div>
              );
            })}
          </div>

          <div
            ref={playheadRef}
            className={`tl-playhead ${dragging ? 'dragging' : ''}`}
            style={{ left: currentTime * pxPerSec }}
            onPointerDown={startScrub}
            title="拖动调整播放时间"
          >
            <div className="tl-playhead-handle" />
            <div className="tl-playhead-line" />
          </div>
        </div>
      </div>
    </div>
  );
};

export const Timeline = React.memo(TimelineBase);
