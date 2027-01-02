import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Box, FolderPlus, ImagePlus, Search, Trash2 } from 'lucide-react';
import { mediaKind } from '../../shared/clips.mjs';
import { pickedFiles, type FolderFile } from '../lib/dropped-files';
import type { CatalogData, KwsBeat, MediaLibrary } from '../types/project';

interface BackgroundPanelProps {
  catalog: CatalogData | null;
  media: MediaLibrary | null;
  current: KwsBeat['background'] | undefined;
  onApply: (type: '2d' | '3d', value: string, name: string) => void;
  onApplyToAll: () => void;
  importing: boolean;
  onImport: (files: FolderFile[]) => void;
  onDelete: (items: Array<{ url: string; name: string }>, label: string) => void;
}

interface Entry {
  value: string;
  name: string;
  group: string;
  thumb: string;
  own?: boolean;
}

const OWN = '我的图片';
const ownGroup = (folder: string) => (folder ? `我的 · ${folder}` : OWN);
const thumbOf = (url: string) => (mediaKind(url) === 'image' ? `/api/backgrounds/thumb?src=${encodeURIComponent(url)}` : url);
const PAGE = 60;

const BackgroundPanelBase: React.FC<BackgroundPanelProps> = ({ catalog, media, current, onApply, onApplyToAll, importing, onImport, onDelete }) => {
  const [type, setType] = useState<'2d' | '3d'>(current?.type || '3d');
  const [group, setGroup] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const query = useDeferredValue(search.trim().toLowerCase());

  const entries = useMemo<Entry[]>(() => {
    if (type === '3d') return (catalog?.scenes || []).filter(s => s.kind === '3d').map(s => ({ value: s.id, name: s.name, group: s.group || '', thumb: '' }));
    return [
      ...(media?.backgrounds || []).map(a => {
        const cut = a.name.lastIndexOf('/');
        return { value: a.url, name: a.name.slice(cut + 1).replace(/\.[^.]+$/u, ''), group: ownGroup(a.name.slice(0, Math.max(0, cut))), thumb: thumbOf(a.url), own: true };
      }),
      ...(media?.external || []).filter(a => a.kind !== 'audio').map(a => ({ value: a.url, name: a.name, group: '导入的素材', thumb: thumbOf(a.url) })),
      ...(catalog?.pictures || []).map(p => ({ value: p.url, name: p.name, group: p.group, thumb: p.thumb })),
    ];
  }, [catalog, media, type]);

  const groups = useMemo(() => [...new Set(entries.map(e => e.group))].filter(Boolean), [entries]);
  const shown = entries.filter(e => (!group || e.group === group) && (!query || `${e.name} ${e.value}`.toLowerCase().includes(query)));
  const own = group && !query ? shown.filter(e => e.own) : [];
  useEffect(() => setLimit(PAGE), [type, group, query]);
  // The last picture of a category was deleted.
  useEffect(() => { if (group && !groups.includes(group)) setGroup(''); }, [group, groups]);

  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = pickedFiles(e.target.files);
    e.target.value = '';
    if (!files.length) return;
    setType('2d');
    setSearch('');
    setGroup('');
    onImport(files);
  };

  return (
    <div className="background-panel" data-drop="background">
      <div className="library-bar">
        <label className="search-box">
          <Search size={14} />
          <input placeholder="搜索地点" value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <select className="select category" value={group} onChange={e => setGroup(e.target.value)} title="分类">
          <option value="">全部分类</option>
          {groups.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </div>
      <div className="import-row">
        <button onClick={() => folderRef.current?.click()} disabled={importing} title="导入整个文件夹的图片，子文件夹会变成分类"><FolderPlus size={14} /> 导入文件夹</button>
        <button onClick={() => filesRef.current?.click()} disabled={importing} title="可以一次选多张，也可以直接拖进来"><ImagePlus size={14} /> 导入图片</button>
        <input ref={folderRef} type="file" hidden onChange={pick} {...{ webkitdirectory: '' }} />
        <input ref={filesRef} type="file" accept="image/*" multiple hidden onChange={pick} />
      </div>
      <div className="segmented in-library">
        {([['3d', '3D 场景'], ['2d', '2D 图片']] as const).map(([id, label]) => (
          <button key={id} className={type === id ? 'active' : ''} onClick={() => { setType(id); setGroup(''); }}>{label}</button>
        ))}
      </div>

      <div className={`asset-grid ${type === '2d' ? 'media' : ''}`}>
        {shown.slice(0, limit).map(entry => (
          <div
            key={entry.value} role="button" tabIndex={0}
            onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onApply(type, entry.value, entry.name); } }}
            className={`asset-item ${type === '2d' ? 'media-item' : 'scene-item'} ${current?.type === type && current.value === entry.value ? 'active' : ''}`}
            onClick={() => onApply(type, entry.value, entry.name)}
            title={`设为当前句的背景：${entry.name}`}
          >
            {type === '2d' ? (
              <span className="media-thumb">
                {mediaKind(entry.value) === 'video'
                  ? <video src={`${entry.thumb}#t=0.5`} preload="metadata" muted />
                  : <img src={entry.thumb} alt="" loading="lazy" draggable={false} />}
                {entry.own && (
                  <span className="media-actions">
                    <button onClick={e => { e.stopPropagation(); onDelete([{ url: entry.value, name: entry.name }], entry.name); }} title="从背景库删除"><Trash2 size={13} /></button>
                  </span>
                )}
              </span>
            ) : <Box size={14} />}
            <strong>{entry.name}</strong>
          </div>
        ))}
        {shown.length > limit && (
          <button className="add-dashed" onClick={() => setLimit(limit + PAGE)}>再显示 {Math.min(PAGE, shown.length - limit)} 项（共 {shown.length}）</button>
        )}
        {!shown.length && <div className="empty-note">没有匹配的背景</div>}
      </div>
      {(current?.value || own.length > 0) && (
        <div className="library-foot">
          {current?.value && <button className="text-button" onClick={onApplyToAll} title="让每一句都用当前句的背景">用于全部句子</button>}
          {own.length > 0 && <button className="text-button" onClick={() => onDelete(own.map(e => ({ url: e.value, name: e.name })), group)} title="删除这个分类里导入的图片">删除此分类（{own.length}）</button>}
        </div>
      )}
    </div>
  );
};

export const BackgroundPanel = React.memo(BackgroundPanelBase);
