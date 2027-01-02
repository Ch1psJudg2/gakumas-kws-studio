import React, { useRef, useState } from 'react';
import { Image as ImageIcon, Music, Plus, Trash2, Upload } from 'lucide-react';
import type { MediaAsset } from '../types/project';

// What is being dragged out of the panel. Files from the desktop come as files.
export const ASSET_DRAG_TYPE = 'application/x-kws-asset';

interface MediaPanelProps {
  assets: MediaAsset[];
  onImport: (files: File[]) => void;
  onAdd: (asset: MediaAsset) => void;
  onUseAsBackground: (asset: MediaAsset) => void;
  onDelete: (asset: MediaAsset) => void;
}

const FILTERS: Array<['' | MediaAsset['kind'], string]> = [['', '全部'], ['video', '视频'], ['image', '图片'], ['audio', '音频']];

const MediaPanelBase: React.FC<MediaPanelProps> = ({ assets, onImport, onAdd, onUseAsBackground, onDelete }) => {
  const [filter, setFilter] = useState<'' | MediaAsset['kind']>('');
  const fileRef = useRef<HTMLInputElement>(null);
  const shown = assets.filter(asset => !filter || asset.kind === filter);

  return (
    <>
      <div className="library-bar">
        <div className="segmented">
          {FILTERS.map(([id, label]) => <button key={id} className={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>{label}</button>)}
        </div>
        <button className="icon-button framed" onClick={() => fileRef.current?.click()} title="导入文件"><Upload size={14} /></button>
        <input
          ref={fileRef} type="file" multiple hidden accept="image/*,video/*,audio/*"
          onChange={e => { onImport([...(e.target.files || [])]); e.target.value = ''; }}
        />
      </div>
      <div className="asset-grid media">
        {shown.map(asset => (
          <div
            key={asset.url} className="asset-item media-item" draggable title={`拖到时间轴或画面上：${asset.name}`}
            onDragStart={e => {
              e.dataTransfer.setData(ASSET_DRAG_TYPE, JSON.stringify(asset));
              e.dataTransfer.effectAllowed = 'copy';
            }}
          >
            <div className="media-thumb">
              {asset.kind === 'image' && <img src={asset.url} alt="" loading="lazy" draggable={false} />}
              {asset.kind === 'video' && <video src={`${asset.url}#t=0.5`} preload="metadata" muted />}
              {asset.kind === 'audio' && <Music size={22} />}
              <span className="media-actions">
                <button onClick={() => onAdd(asset)} title="加到时间轴的播放头位置"><Plus size={13} /></button>
                {asset.kind !== 'audio' && <button onClick={() => onUseAsBackground(asset)} title="设为当前句的背景（人物在前）"><ImageIcon size={13} /></button>}
                <button onClick={() => onDelete(asset)} title="从素材库删除"><Trash2 size={13} /></button>
              </span>
            </div>
            <strong>{asset.name}</strong>
          </div>
        ))}
        <button className="add-dashed" onClick={() => fileRef.current?.click()}>
          <Upload size={12} /> 把视频、图片、音频拖到窗口里，或点这里选择
        </button>
      </div>
    </>
  );
};

export const MediaPanel = React.memo(MediaPanelBase);
