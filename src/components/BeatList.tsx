import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, FileCode2, Plus, Search, Trash2 } from 'lucide-react';
import type { CharacterMeta, KwsBeat } from '../types/project';

interface BeatListProps {
  beats: KwsBeat[];
  selectedBeatId: string;
  characters: CharacterMeta[];
  onSelect: (beat: KwsBeat) => void;
  onAdd: () => void;
  onDuplicate: (beatId: string) => void;
  onDelete: (beatId: string) => void;
  onMove: (beatId: string, dir: -1 | 1) => void;
  onOpenScriptImport: () => void;
}

const BeatListBase: React.FC<BeatListProps> = ({
  beats,
  selectedBeatId,
  characters,
  onSelect,
  onAdd,
  onDuplicate,
  onDelete,
  onMove,
  onOpenScriptImport,
}) => {
  const [query, setQuery] = useState('');
  const charMap = useMemo(() => new Map(characters.map(c => [c.id, c])), [characters]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return beats.map((b, idx) => ({ b, idx }));
    return beats
      .map((b, idx) => ({ b, idx }))
      .filter(({ b }) => {
        const ch = charMap.get(b.speaker);
        return `${b.id} ${ch?.name || b.speaker} ${b.text}`.toLowerCase().includes(q);
      });
  }, [beats, query, charMap]);

  return (
    <aside className="left-panel panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">SEQUENCE</span>
          <h2>分镜序列</h2>
        </div>
        <button className="icon-button" onClick={onAdd} title="在当前句后新增一段">
          <Plus size={15} />
        </button>
      </div>

      <div className="search-box">
        <Search size={13} />
        <input
          placeholder="搜索角色或台词..."
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      <div className="tree-label">
        <span>当前工程</span>
        <span>{String(beats.length).padStart(2, '0')}</span>
      </div>

      <div className="sequence-list">
        {filtered.map(({ b, idx }) => {
          const ch = charMap.get(b.speaker);
          const selected = b.id === selectedBeatId;
          const speakerName = b.speakerDisplayName || ch?.name || b.speaker;
          return (
            <div
              key={b.id}
              className={`seq-row ${selected ? 'selected' : ''}`}
              onClick={() => onSelect(b)}
            >
              <span className="seq-index">{String(idx + 1).padStart(2, '0')}</span>
              <div className="seq-body">
                <div className="seq-head">
                  <span className="seq-speaker">{speakerName}</span>
                  <span className="seq-meta">
                    {b.layout === 'split' ? '分屏 · ' : ''}
                    {b.duration.toFixed(1)}s
                  </span>
                </div>
                <div className="seq-text">{b.text || '（无字幕 / 空镜）'}</div>
                {selected && (
                  <div className="seq-actions" onClick={e => e.stopPropagation()}>
                    <button className="icon-button" onClick={() => onMove(b.id, -1)} disabled={idx === 0} title="上移">
                      <ArrowUp size={11} />
                    </button>
                    <button className="icon-button" onClick={() => onMove(b.id, 1)} disabled={idx === beats.length - 1} title="下移">
                      <ArrowDown size={11} />
                    </button>
                    <button className="icon-button" onClick={() => onDuplicate(b.id)} title="复制">
                      <Copy size={11} />
                    </button>
                    <button className="icon-button" onClick={() => onDelete(b.id)} disabled={beats.length <= 1} title="删除">
                      <Trash2 size={11} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="left-bottom">
        <button className="asset-manage-btn" onClick={onOpenScriptImport}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <FileCode2 size={14} /> 剧本导入 / JSON 源码
          </span>
          <span style={{ color: 'var(--muted)' }}>⌘</span>
        </button>
      </div>
    </aside>
  );
};

export const BeatList = React.memo(BeatListBase);
