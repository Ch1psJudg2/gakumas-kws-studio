import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, FileCode2, Plus, Search, Trash2 } from 'lucide-react';
import type { CharacterMeta, KwsBeat } from '../types/project';

interface BeatActions {
  onSelect: (beatId: string) => void;
  onDuplicate: (beatId: string) => void;
  onDelete: (beatId: string) => void;
  onMove: (beatId: string, dir: -1 | 1) => void;
}

interface BeatListProps extends BeatActions {
  beats: KwsBeat[];
  selectedBeatId: string;
  characters: CharacterMeta[];
  onAdd: () => void;
  onOpenScriptImport: () => void;
}

interface BeatRowProps extends BeatActions {
  beat: KwsBeat;
  index: number;
  last: boolean;
  selected: boolean;
  speaker: CharacterMeta | undefined;
}

const BeatRow = React.memo<BeatRowProps>(({ beat, index, last, selected, speaker, onSelect, onDuplicate, onDelete, onMove }) => {
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <div ref={rowRef} className={`seq-row ${selected ? 'selected' : ''}`} onClick={() => onSelect(beat.id)}>
      <span className="seq-index">{index + 1}</span>
      <div className="seq-body">
        <div className="seq-head">
          <span className="seq-dot" style={{ background: speaker?.pillColor || '#71717a' }} />
          <span className="seq-speaker">{beat.speakerDisplayName || speaker?.name || beat.speaker}</span>
          <span className="seq-meta">{beat.layout === 'split' ? '分屏 ' : ''}{beat.duration.toFixed(1)}s</span>
        </div>
        <div className="seq-text">{beat.text || '（无字幕 / 空镜）'}</div>
        {selected && (
          <div className="seq-actions" onClick={e => e.stopPropagation()}>
            <button className="icon-button" onClick={() => onMove(beat.id, -1)} disabled={index === 0} title="上移"><ArrowUp size={13} /></button>
            <button className="icon-button" onClick={() => onMove(beat.id, 1)} disabled={last} title="下移"><ArrowDown size={13} /></button>
            <button className="icon-button" onClick={() => onDuplicate(beat.id)} title="复制"><Copy size={13} /></button>
            <button className="icon-button" onClick={() => onDelete(beat.id)} disabled={index === 0 && last} title="删除"><Trash2 size={13} /></button>
          </div>
        )}
      </div>
    </div>
  );
});

const BeatListBase: React.FC<BeatListProps> = ({ beats, selectedBeatId, characters, onAdd, onOpenScriptImport, ...actions }) => {
  const [query, setQuery] = useState('');
  const charMap = useMemo(() => new Map(characters.map(c => [c.id, c])), [characters]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = beats.map((beat, index) => ({ beat, index }));
    if (!q) return all;
    return all.filter(({ beat }) =>
      `${beat.id} ${charMap.get(beat.speaker)?.name || beat.speaker} ${beat.text}`.toLowerCase().includes(q));
  }, [beats, query, charMap]);

  return (
    <>
      <div className="library-bar">
        <label className="search-box">
          <Search size={14} />
          <input placeholder="搜索角色或台词" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <button className="icon-button framed" onClick={onOpenScriptImport} title="导入剧本 / 查看 JSON 源码"><FileCode2 size={15} /></button>
        <button className="icon-button framed" onClick={onAdd} title="在当前句后新增一段"><Plus size={16} /></button>
      </div>
      <div className="sequence-list">
        {rows.map(({ beat, index }) => (
          <BeatRow
            key={beat.id}
            beat={beat}
            index={index}
            last={index === beats.length - 1}
            selected={beat.id === selectedBeatId}
            speaker={charMap.get(beat.speaker)}
            {...actions}
          />
        ))}
        {!rows.length && <div className="empty-note">没有匹配的台词</div>}
      </div>
    </>
  );
};

export const BeatList = React.memo(BeatListBase);
