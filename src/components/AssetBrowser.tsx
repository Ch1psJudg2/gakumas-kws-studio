import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { CatalogData, KwsActor } from '../types/project';

export type AssetKind = 'body' | 'face' | 'sticker';

interface AssetBrowserProps {
  kind: AssetKind;
  catalog: CatalogData | null;
  actors: KwsActor[];
  onApply: (kind: AssetKind, value: string, actorIndex: number) => void;
}

const PAGE = 120;

const AssetBrowserBase: React.FC<AssetBrowserProps> = ({ kind, catalog, actors, onApply }) => {
  const [ownerFilter, setOwnerFilter] = useState<'auto' | 'all' | 'cmmn'>('auto');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [target, setTarget] = useState(-1);
  const query = useDeferredValue(search.trim().toLowerCase());

  const stageActors = actors.map((actor, index) => ({ actor, index })).filter(({ actor }) => actor.kind === '3d');
  const active = stageActors.find(entry => entry.index === target) || stageActors[0];
  const activeId = active?.actor.id || '';
  const current = kind === 'body' ? active?.actor.cue : active?.actor.face;
  const nameOf = (id: string) => catalog?.characters.find(c => c.id === id)?.name || id;

  useEffect(() => setLimit(PAGE), [kind, ownerFilter, query, activeId]);

  const items = useMemo(() => {
    if (kind === 'sticker') {
      return (catalog?.stickers || [])
        .filter(s => !query || s.name.toLowerCase().includes(query))
        .map(s => ({ value: s.url, label: s.name, note: '', url: s.url }));
    }
    return ((kind === 'body' ? catalog?.bodyMotions : catalog?.faceMotions) || [])
      .filter(m => {
        if (ownerFilter === 'cmmn' && m.owner !== 'cmmn') return false;
        if (ownerFilter === 'auto' && activeId && m.owner !== 'cmmn' && m.owner !== activeId) return false;
        return !query || `${m.label} ${m.id} ${m.owner}`.toLowerCase().includes(query);
      })
      .map(m => ({ value: m.id, label: m.label, note: m.owner === 'cmmn' ? '通用' : '专属', url: '' }));
  }, [catalog, kind, ownerFilter, query, activeId]);

  return (
    <>
      <div className="library-bar">
        <label className="search-box">
          <Search size={14} />
          <input
            placeholder={kind === 'sticker' ? '搜索贴纸' : '搜索名称或编号，如：吃惊、思考'}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </label>
        {kind !== 'sticker' && (
          <select className="select compact" value={ownerFilter} onChange={e => setOwnerFilter(e.target.value as typeof ownerFilter)}>
            <option value="auto">当前角色可用</option>
            <option value="cmmn">仅通用</option>
            <option value="all">全部角色</option>
          </select>
        )}
      </div>

      {kind !== 'sticker' && stageActors.length > 1 && (
        <div className="segmented in-library">
          {stageActors.map(({ actor, index }) => (
            <button key={index} className={index === active?.index ? 'active' : ''} onClick={() => setTarget(index)}>{nameOf(actor.id)}</button>
          ))}
        </div>
      )}

      <div className={`asset-grid ${kind === 'sticker' ? 'pictures' : ''}`}>
        {items.slice(0, limit).map(item => (
          <button
            key={item.value}
            className={`asset-item ${kind !== 'sticker' && item.value === current ? 'active' : ''}`}
            disabled={kind !== 'sticker' && !active}
            onClick={() => onApply(kind, item.value, active?.index ?? 0)}
            title={kind === 'sticker' ? `添加到当前画面：${item.label}` : item.value}
          >
            {item.url && <img src={item.url} alt="" loading="lazy" />}
            <strong>{item.label}</strong>
            {item.note && <small>{item.note}</small>}
          </button>
        ))}
        {items.length > limit && (
          <button className="add-dashed" onClick={() => setLimit(limit + PAGE)}>再显示 {Math.min(PAGE, items.length - limit)} 项（共 {items.length}）</button>
        )}
        {!items.length && <div className="empty-note">没有匹配的素材</div>}
      </div>
    </>
  );
};

export const AssetBrowser = React.memo(AssetBrowserBase);
