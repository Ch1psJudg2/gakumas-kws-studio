import React from 'react';
import { Trash2, X } from 'lucide-react';
import { DEFAULT_TEXT_Y } from '../lib/compositor';
import { DraftField } from './DraftField';
import { VolumeControl } from './VolumeControl';
import type { CharacterMeta, KwsClip } from '../types/project';

interface ClipInspectorProps {
  clip: KwsClip;
  characters: CharacterMeta[];
  onChange: (id: string, patch: Partial<KwsClip>, tag?: string) => void;
  onRaise: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const TITLES = { text: '附加字幕', image: '图片素材', video: '视频素材', audio: '音频素材' };

const Slider: React.FC<{ label: string; min: number; max: number; value: number; onChange: (value: number) => void }> = ({ label, min, max, value, onChange }) => (
  <div className="field">
    <label>{label}<span>{Math.round(value * 100)}%</span></label>
    <input type="range" min={min} max={max} step="0.01" value={value} onChange={e => onChange(Number(e.target.value))} />
  </div>
);

export const ClipInspector: React.FC<ClipInspectorProps> = ({ clip, characters, onChange, onRaise, onDelete, onClose }) => {
  const set = (patch: Partial<KwsClip>, tag?: string) => onChange(clip.id, patch, tag && `${clip.id}-${tag}`);
  const cover = clip.fit === 'cover';
  const sound = clip.kind === 'audio' || clip.kind === 'video';
  const longest = clip.sourceSec ? clip.sourceSec - (clip.trimSec || 0) : Infinity;

  return (
    <aside className="right-panel panel">
      <div className="inspector-scroll">
        <div className="selection-tag">
          <strong>{TITLES[clip.kind]}</strong>
          <span>{clip.startTime.toFixed(2)}s – {(clip.startTime + clip.length).toFixed(2)}s</span>
          <button className="icon-button" onClick={onClose} title="返回对白设置 (Esc)"><X size={14} /></button>
        </div>

        {clip.kind === 'text' ? (
          <section className="inspector-section">
            <div className="section-title"><span>字幕</span></div>
            <div className="field">
              <label>文字</label>
              <DraftField key={`${clip.id}-text`} multiline value={clip.text || ''} onCommit={text => set({ text })} />
            </div>
            <div className="field">
              <label>颜色跟随角色</label>
              <select className="select" value={clip.speaker || ''} onChange={e => set({ speaker: e.target.value })}>
                <option value="">默认深灰</option>
                {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </section>
        ) : <p className="clip-name">{clip.name}</p>}

        {clip.kind !== 'audio' && (
          <section className="inspector-section">
            <div className="section-title"><span>画面位置</span><button className="text-button" onClick={() => onRaise(clip.id)} title="和其他素材重叠时显示在最上面">移到最上层</button></div>
            {clip.kind !== 'text' && (
              <div className="segmented">
                <button className={cover ? 'active' : ''} onClick={() => set({ fit: 'cover' })}>铺满画面</button>
                <button className={cover ? '' : 'active'} onClick={() => set({ fit: 'free' })}>画中画</button>
              </div>
            )}
            {!cover && (
              <>
                <Slider label="水平" min={0} max={1} value={clip.x ?? 0.5} onChange={x => set({ x }, 'x')} />
                <Slider label="垂直" min={0} max={1} value={clip.y ?? (clip.kind === 'text' ? DEFAULT_TEXT_Y : 0.5)} onChange={y => set({ y }, 'y')} />
                <Slider label="大小" min={0.2} max={3} value={clip.scale || 1} onChange={scale => set({ scale }, 'scale')} />
                <p className="hint">也可以直接在预览画面上拖动，滚轮调大小</p>
              </>
            )}
          </section>
        )}

        {sound && (
          <section className="inspector-section">
            <div className="section-title"><span>音量</span></div>
            <VolumeControl key={clip.id} volume={clip.volume ?? 1} onChange={volume => set({ volume }, 'volume')} />
          </section>
        )}

        <section className="inspector-section">
          <div className="section-title"><span>时长</span></div>
          <div className="field">
            <label>显示多久（秒）</label>
            <input
              className="input" type="number" min="0.1" step="0.1" value={clip.durationSec ?? ''} placeholder={`到这一句结束 ${clip.length.toFixed(2)}`}
              onChange={e => set({ durationSec: Number(e.target.value) > 0 ? Math.min(longest, Number(e.target.value)) : sound ? clip.durationSec : undefined }, 'duration')}
            />
          </div>
          <button className="top-button wide" onClick={() => onDelete(clip.id)}><Trash2 size={13} /> 删除这个片段 (Delete)</button>
        </section>
      </div>
    </aside>
  );
};
