import React, { useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { MAX_DB, MIN_DB, formatDb, fromDb, parseDb, toDb } from '../lib/decibel';

interface VolumeProps {
  volume: number;
  onChange: (volume: number) => void;
}

// Calls back once the pointer moves, until the button is released.
export function trackPointer(e: React.PointerEvent, onMove: (dx: number, dy: number) => void, onEnd: (moved: boolean) => void) {
  const { clientX, clientY } = e;
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < 3) return;
    moved = true;
    onMove(ev.clientX - clientX, ev.clientY - clientY);
  };
  const end = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    onEnd(moved);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

const DB_PER_PX = 0.5;
// Close to unchanged counts as unchanged, so that 0 dB is easy to hit.
const settle = (db: number) => (Math.abs(db) < 0.5 ? 0 : Math.round(db * 2) / 2);

/** Slider, step buttons and a number that can be typed or dragged sideways. */
export const VolumeControl: React.FC<VolumeProps> = ({ volume, onChange }) => {
  const [typed, setTyped] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const db = toDb(volume);
  const set = (value: number) => onChange(fromDb(Math.max(MIN_DB, Math.min(MAX_DB, value))));
  const commit = () => {
    const value = typed === null || cancelledRef.current ? null : parseDb(typed);
    cancelledRef.current = false;
    if (value !== null) set(value);
    setTyped(null);
  };

  return (
    <div className="volume">
      <input type="range" min={MIN_DB} max={MAX_DB} step="0.5" value={db} onChange={e => set(settle(Number(e.target.value)))} onDoubleClick={() => set(0)} title="双击恢复 0 dB" />
      <div className="volume-number">
        <button className="icon-button" onClick={() => set(Math.round(db) - 1)} title="减 1 dB"><Minus size={12} /></button>
        <input
          className="input" value={typed ?? formatDb(volume)} title="左右拖动，或直接输入，例如 -6、+3"
          onFocus={e => { setTyped(formatDb(volume).replace(' dB', '')); const el = e.target; requestAnimationFrame(() => el.select()); }}
          onChange={e => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') { cancelledRef.current = true; e.currentTarget.blur(); }
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const next = (parseDb(typed ?? '') ?? db) + (e.key === 'ArrowUp' ? 1 : -1);
              set(next);
              setTyped(String(Math.round(next * 10) / 10));
            }
          }}
          onPointerDown={e => {
            const field = e.currentTarget;
            if (e.button !== 0 || document.activeElement === field) return;
            e.preventDefault();
            trackPointer(e, dx => set(settle(db + dx * DB_PER_PX)), moved => { if (!moved) field.focus(); });
          }}
        />
        <button className="icon-button" onClick={() => set(Math.round(db) + 1)} title="加 1 dB"><Plus size={12} /></button>
      </div>
    </div>
  );
};

// Height of the line in a clip: 0 dB sits at a third, quiet ones get closer and closer.
const lineTop = (db: number) => (db >= 0 ? 0.34 - 0.26 * (db / MAX_DB) : 0.34 + 0.58 * (1 - 10 ** (db / 40)));

/** The level line across a sound on the timeline. Drag it up or down; a double click resets it. */
export const VolumeLine: React.FC<VolumeProps & { onGrab: () => void }> = ({ volume, onChange, onGrab }) => {
  const [dragging, setDragging] = useState(false);
  const db = toDb(volume);
  return (
    <div
      className={`tl-volume${dragging ? ' dragging' : ''}`}
      style={{ top: `${lineTop(db) * 100}%` }}
      title="上下拖动调音量，双击恢复 0 dB"
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        onGrab();
        setDragging(true);
        trackPointer(e, (_, dy) => onChange(fromDb(Math.max(MIN_DB, settle(db - dy * DB_PER_PX)))), () => setDragging(false));
      }}
      onDoubleClick={e => { e.stopPropagation(); onChange(1); }}
    >
      {(dragging || Math.abs(db) >= 0.05) && <em>{formatDb(volume)}</em>}
    </div>
  );
};
