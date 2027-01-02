import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Search, Upload } from 'lucide-react';
import { mediaKind } from '../../shared/clips.mjs';
import type { CatalogData, KwsBeat, MediaLibrary } from '../types/project';

interface BackgroundPanelProps {
  catalog: CatalogData | null;
  media: MediaLibrary | null;
  current: KwsBeat['background'] | undefined;
  onApply: (type: '2d' | '3d', value: string, name: string) => void;
  onApplyToAll: () => void;
  onUpload: (file: File) => void;
}

interface Entry {
  value: string;
  name: string;
  group: string;
  thumb: string;
}

const OWN = '我的图片';
const PAGE = 60;

const BackgroundPanelBase: React.FC<BackgroundPanelProps> = ({ catalog, media, current, onApply, onApplyToAll, onUpload }) => {
  const [type, setType] = useState<'2d' | '3d'>(current?.type || '3d');
  const [group, setGroup] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const fileRef = useRef<HTMLInputElement>(null);
  const query = useDeferredValue(search.trim().toLowerCase());

  const entries = useMemo<Entry[]>(() => {
    if (type === '3d') return (catalog?.scenes || []).filter(s => s.kind === '3d').map(s => ({ value: s.id, name: s.name, group: s.group || '', thumb: '' }));
    const own = [...(media?.backgrounds || []), ...(media?.external || []).filter(a => a.kind !== 'audio')];
    return [
      ...own.map(a => ({ value: a.url, name: a.name, group: OWN, thumb: a.url })),
      ...(catalog?.pictures || []).map(p => ({ value: p.url, name: p.name, group: p.group, thumb: p.thumb })),
    ];
  }, [catalog, media, type]);

  const groups = useMemo(() => [...new Set(entries.map(e => e.group))].filter(Boolean), [entries]);
  const shown = entries.filter(e => (!group || e.group === group) && (!query || `${e.name} ${e.value}`.toLowerCase().includes(query)));
  useEffect(() => setLimit(PAGE), [type, group, query]);

  return (
    <>
      <div className="library-bar">
        <label className="search-box">
          <Search size={14} />
          <input placeholder="搜索地点，如：教室、河岸" value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <button className="icon-button framed" onClick={() => fileRef.current?.click()} title="上传自己的背景图片"><Upload size={14} /></button>
        <input
          ref={fileRef} type="file" accept="image/*" hidden
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) { setType('2d'); setGroup(''); onUpload(file); }
            e.target.value = '';
          }}
        />
      </div>
      <div className="segmented in-library">
        {([['3d', '3D 场景'], ['2d', '2D 图片']] as const).map(([id, label]) => (
          <button key={id} className={type === id ? 'active' : ''} onClick={() => { setType(id); setGroup(''); }}>{label}</button>
        ))}
      </div>
      <div className="chip-row">
        {['', ...groups].map(id => <button key={id} className={group === id ? 'active' : ''} onClick={() => setGroup(id)}>{id || '全部'}</button>)}
      </div>

      <div className={`asset-grid ${type === '2d' ? 'media' : ''}`}>
        {shown.slice(0, limit).map(entry => (
          <button
            key={entry.value}
            className={`asset-item ${type === '2d' ? 'media-item' : 'scene-item'} ${current?.type === type && current.value === entry.value ? 'active' : ''}`}
            onClick={() => onApply(type, entry.value, entry.name)}
            title={`设为当前句的背景：${entry.name}`}
          >
            {type === '2d' ? (
              <span className="media-thumb">
                {mediaKind(entry.value) === 'video'
                  ? <video src={`${entry.thumb}#t=0.5`} preload="metadata" muted />
                  : <img src={entry.thumb} alt="" loading="lazy" draggable={false} />}
              </span>
            ) : <Box size={14} />}
            <strong>{entry.name}</strong>
          </button>
        ))}
        {shown.length > limit && (
          <button className="add-dashed" onClick={() => setLimit(limit + PAGE)}>再显示 {Math.min(PAGE, shown.length - limit)} 项（共 {shown.length}）</button>
        )}
        {!shown.length && <div className="empty-note">没有匹配的背景</div>}
      </div>
      {current?.value && (
        <div className="library-foot">
          <button className="text-button" onClick={onApplyToAll} title="让每一句都用当前句的背景">把当前背景用于全部句子</button>
        </div>
      )}
    </>
  );
};

export const BackgroundPanel = React.memo(BackgroundPanelBase);
