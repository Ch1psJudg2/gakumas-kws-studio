import React, { useMemo, useState } from 'react';
import type { CatalogData, KwsBeat, MotionEntry } from '../types/project';

interface AssetBrowserProps {
  catalog: CatalogData | null;
  selectedBeat: KwsBeat | null;
  onApplyBodyMotion: (motionId: string) => void;
  onApplyFaceMotion: (faceId: string) => void;
  onAddSticker: (url: string) => void;
}

const AssetBrowserBase: React.FC<AssetBrowserProps> = ({
  catalog,
  selectedBeat,
  onApplyBodyMotion,
  onApplyFaceMotion,
  onAddSticker,
}) => {
  const [kind, setKind] = useState<'body' | 'face' | 'sticker'>('body');
  const [ownerFilter, setOwnerFilter] = useState<'auto' | 'all' | 'cmmn'>('auto');
  const [search, setSearch] = useState('');

  const activeActorId = selectedBeat?.actors.find(a => a.kind === '3d')?.id || '';

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (kind === 'sticker') {
      return (catalog?.stickers || [])
        .filter(s => !q || s.name.toLowerCase().includes(q))
        .slice(0, 120);
    }

    const list: MotionEntry[] = kind === 'body' ? (catalog?.bodyMotions || []) : (catalog?.faceMotions || []);
    return list
      .filter(m => {
        if (ownerFilter === 'cmmn' && m.owner !== 'cmmn') return false;
        if (ownerFilter === 'auto' && activeActorId && m.owner !== 'cmmn' && m.owner !== activeActorId) return false;
        if (q && !`${m.label} ${m.id} ${m.owner}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .slice(0, 160);
  }, [catalog, kind, ownerFilter, search, activeActorId]);

  return (
    <div className="asset-browser">
      <div className="asset-filter-bar">
        <select value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
          <option value="body">真实身体动作 ({catalog?.bodyMotions?.length || 0})</option>
          <option value="face">真实面部表情 ({catalog?.faceMotions?.length || 0})</option>
          <option value="sticker">表情贴纸 ({catalog?.stickers?.length || 0})</option>
        </select>

        {kind !== 'sticker' && (
          <select value={ownerFilter} onChange={e => setOwnerFilter(e.target.value as typeof ownerFilter)}>
            <option value="auto">当前角色可用{activeActorId ? ` (${activeActorId}+通用)` : ''}</option>
            <option value="cmmn">仅通用动作</option>
            <option value="all">全部角色库</option>
          </select>
        )}

        <input
          style={{ flex: 1, minWidth: 160 }}
          placeholder="搜索中文名称或编号（如：高兴 / 吃惊 / 眯眼 / 思考 / 坐）..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />

        <span style={{ color: 'var(--muted)', fontSize: 10.5 }}>
          点击即应用到当前句（显示前 {items.length} 项）
        </span>
      </div>

      <div className="asset-grid">
        {kind === 'sticker'
          ? (items as Array<{ name: string; url: string }>).map(st => (
              <button
                key={st.url}
                type="button"
                className="asset-item"
                onClick={() => onAddSticker(st.url)}
                title="点击叠加到当前画面"
              >
                <strong>{st.name}</strong>
                <small>表情贴纸 · 点击叠加</small>
              </button>
            ))
          : (items as MotionEntry[]).map(m => (
              <button
                key={m.id}
                type="button"
                className="asset-item"
                onClick={() => (kind === 'body' ? onApplyBodyMotion(m.id) : onApplyFaceMotion(m.id))}
                title={m.id}
              >
                <strong>{m.label}</strong>
                <small>
                  {m.local ? '本地包 · ' : ''}
                  {m.owner} · {m.id}
                </small>
              </button>
            ))}
      </div>
    </div>
  );
};

export const AssetBrowser = React.memo(AssetBrowserBase);
