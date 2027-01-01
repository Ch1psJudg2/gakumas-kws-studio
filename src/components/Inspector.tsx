import React, { useMemo } from 'react';
import { Camera, Mic, Play, Plus, Trash2, Upload } from 'lucide-react';
import type {
  CatalogData,
  FilterKind,
  GazeKind,
  KwsActor,
  KwsBeat,
  LayoutKind,
  MediaLibrary,
  ShotKind,
  TransitionKind,
} from '../types/project';

interface InspectorProps {
  beat: KwsBeat | null;
  catalog: CatalogData | null;
  media: MediaLibrary | null;
  ttsBusy: boolean;
  onChangeBeat: (updater: (beat: KwsBeat) => KwsBeat) => void;
  onSynthesizeLine: (beat: KwsBeat, force?: boolean) => void;
  onPreviewAudio: (url: string) => void;
  onUploadMedia: (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', file: File) => Promise<string | null>;
  onCaptureCamera: () => void;
  onResetCamera: () => void;
  onOpenAssetBrowser: () => void;
}

const InspectorBase: React.FC<InspectorProps> = ({
  beat,
  catalog,
  media,
  ttsBusy,
  onChangeBeat,
  onSynthesizeLine,
  onPreviewAudio,
  onUploadMedia,
  onCaptureCamera,
  onResetCamera,
  onOpenAssetBrowser,
}) => {
  const idolMap = useMemo(() => new Map((catalog?.idols || []).map(i => [i.id, i])), [catalog]);
  const characters = catalog?.characters || [];

  if (!beat) {
    return (
      <aside className="right-panel panel">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">INSPECTOR</span>
            <h2>属性</h2>
          </div>
        </div>
        <div style={{ padding: 14, color: 'var(--muted)' }}>请在左侧选择一段对白。</div>
      </aside>
    );
  }

  const speakerChar = characters.find(c => c.id === beat.speaker);

  const updateActor = (index: number, patch: Partial<KwsActor>) => {
    onChangeBeat(b => ({
      ...b,
      manualOverrides: { ...(b.manualOverrides || {}), actors: true },
      actors: b.actors.map((a, i) => (i === index ? { ...a, ...patch } : a)),
    }));
  };

  const addActor = () => {
    const usedIds = new Set(beat.actors.map(a => a.id));
    const nextId = (catalog?.idols || []).find(i => !usedIds.has(i.id))?.id || 'fktn';
    const nextSlot = beat.actors.length === 0 ? 'center' : beat.actors.length === 1 ? 'right' : 'left';
    onChangeBeat(b => ({
      ...b,
      layout: b.actors.length === 1 && b.layout === 'single' ? 'duo' : b.layout,
      actors: [
        ...b.actors,
        { id: nextId, kind: '3d', slot: nextSlot, costume: 'Default', cue: 'idle', face: 'neutral', effects: [], gaze: 'camera', dimmed: false },
      ],
    }));
  };

  const removeActor = (index: number) => {
    onChangeBeat(b => ({ ...b, actors: b.actors.filter((_, i) => i !== index) }));
  };

  const toggleEffect = (actorIndex: number, eff: string) => {
    const cur = beat.actors[actorIndex]?.effects || [];
    const next = cur.includes(eff) ? cur.filter(e => e !== eff) : [...cur, eff];
    updateActor(actorIndex, { effects: next });
  };

  const handleFileUpload = async (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = await onUploadMedia(group, file);
    e.target.value = '';
    if (!url) return;
    if (group === 'backgrounds') {
      onChangeBeat(b => ({ ...b, background: { ...b.background, type: '2d', value: url } }));
    } else if (group === 'props') {
      onChangeBeat(b => ({
        ...b,
        props: [...(b.props || []), { id: `prop-${Date.now()}`, src: url, x: 0.8, y: 0.34, scale: 0.9, anim: 'pop' }],
      }));
    } else if (group === 'bgm') {
      onChangeBeat(b => ({ ...b, bgm: { action: 'play', file: url, volume: b.bgm?.volume ?? 0.38 } }));
    } else if (group === 'sfx') {
      onChangeBeat(b => ({ ...b, sfx: [...(b.sfx || []), { file: url, offsetSec: 0, volume: 0.85 }] }));
    }
  };

  return (
    <aside className="right-panel panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">INSPECTOR</span>
          <h2>属性</h2>
        </div>
      </div>

      <div className="inspector-scroll">
        {/* GSS Selection Summary Card */}
        <div className="selection-tag">
          <div>
            <strong>{beat.speakerDisplayName || speakerChar?.name || beat.speaker}</strong>
            <small>{beat.id} · {beat.startTime.toFixed(2)}s ~ {(beat.startTime + beat.duration).toFixed(2)}s</small>
          </div>
          <span style={{ fontSize: 11, color: 'var(--muted)' }}>{beat.duration.toFixed(2)}s</span>
        </div>

        {/* Section 1: Dialogue & Irodori-TTS */}
        <div className="inspector-section">
          <div className="section-title">
            <span>对白与 Irodori 配音</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="text-button" disabled={ttsBusy} onClick={() => onSynthesizeLine(beat, true)}>
                <Mic size={12} /> {ttsBusy ? '合成中' : '重录本句'}
              </button>
              {beat.voice?.audioUrl && (
                <button className="text-button" onClick={() => onPreviewAudio(beat.voice!.audioUrl!)}>
                  <Play size={12} /> 试听
                </button>
              )}
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label>说话人</label>
              <select
                className="select"
                value={beat.speaker}
                onChange={e => {
                  const nextSpeaker = e.target.value;
                  const ch = characters.find(c => c.id === nextSpeaker);
                  onChangeBeat(b => ({
                    ...b,
                    speaker: nextSpeaker,
                    irodoriCaption: b.irodoriCaption || ch?.defaultCaption || '',
                  }));
                }}
              >
                {characters.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>显示名覆盖</label>
              <input
                className="input"
                placeholder="如：？？？"
                value={beat.speakerDisplayName || ''}
                onChange={e => onChangeBeat(b => ({ ...b, speakerDisplayName: e.target.value }))}
              />
            </div>
          </div>

          <div className="field">
            <label>中文字幕</label>
            <textarea
              className="textarea"
              value={beat.text}
              onChange={e => onChangeBeat(b => ({ ...b, text: e.target.value }))}
            />
          </div>

          <div className="field">
            <label>日语配音台词 (TTS)</label>
            <textarea
              className="textarea"
              value={beat.ttsText}
              onChange={e => onChangeBeat(b => ({ ...b, ttsText: e.target.value }))}
              placeholder="输入自然日语台词..."
            />
          </div>

          <div className="field">
            <label>Irodori 语气描述 (Caption)</label>
            <input
              className="input"
              value={beat.irodoriCaption}
              onChange={e => onChangeBeat(b => ({ ...b, irodoriCaption: e.target.value }))}
              placeholder="例：少し照れながら、優しく話す。"
            />
          </div>

          <div className="field-grid">
            <div className="field">
              <label>句尾留白 (秒)</label>
              <input
                className="input"
                type="number"
                step="0.05"
                min="0"
                max="5"
                value={beat.pauseAfterSec}
                onChange={e => onChangeBeat(b => ({ ...b, pauseAfterSec: Math.max(0, Number(e.target.value) || 0) }))}
              />
            </div>
            <div className="field">
              <label>锁定时长 (留空自动)</label>
              <input
                className="input"
                type="number"
                step="0.1"
                min="0.3"
                placeholder={`${beat.duration.toFixed(2)}s`}
                value={beat.manualDurationSec ?? ''}
                onChange={e => {
                  const val = e.target.value.trim();
                  onChangeBeat(b => ({
                    ...b,
                    manualDurationSec: val ? Math.max(0.3, Number(val) || 1) : null,
                    manualOverrides: { ...(b.manualOverrides || {}), duration: Boolean(val) },
                  }));
                }}
              />
            </div>
          </div>
        </div>

        {/* Section 2: Framing & Actors (Real VMD Body & Face) */}
        <div className="inspector-section">
          <div className="section-title">
            <span>构图、角色与真实动作</span>
            <button className="text-button" onClick={onOpenAssetBrowser}>
              打开动作库…
            </button>
          </div>

          <div className="field-grid">
            <div className="field">
              <label>构图方式</label>
              <select
                className="select"
                value={beat.layout}
                onChange={e => onChangeBeat(b => ({ ...b, layout: e.target.value as LayoutKind }))}
              >
                <option value="single">单人居中</option>
                <option value="duo">双人同框</option>
                <option value="split">双人分屏</option>
                <option value="trio">三人同框</option>
                <option value="empty">纯空镜</option>
              </select>
            </div>
            <div className="field">
              <label>景别</label>
              <select
                className="select"
                value={beat.shot}
                onChange={e => onChangeBeat(b => ({ ...b, shot: e.target.value as ShotKind }))}
              >
                <option value="wide">远景 (wide)</option>
                <option value="medium">腰部以上 (medium)</option>
                <option value="bust">胸像近景 (bust)</option>
                <option value="close">面部特写 (close)</option>
                <option value="reaction">反应镜头 (reaction)</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <button className="text-button" onClick={onCaptureCamera}><Camera size={12} /> 记录当前机位</button>
            {beat.customCamera && (
              <button className="text-button" onClick={onResetCamera}>恢复预设机位</button>
            )}
          </div>

          {beat.actors.map((actor, idx) => {
            const idolInfo = idolMap.get(actor.id);
            const bodyList = (catalog?.bodyMotions || []).filter(m => m.owner === 'cmmn' || m.owner === actor.id);
            const faceList = (catalog?.faceMotions || []).filter(m => m.owner === 'cmmn' || m.owner === actor.id);

            return (
              <div key={`${actor.id}-${idx}`} className="actor-card">
                <div className="actor-card-head">
                  <strong style={{ fontSize: 11.5 }}>角色 #{idx + 1}</strong>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: 'var(--muted)' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(actor.dimmed)}
                        onChange={e => updateActor(idx, { dimmed: e.target.checked })}
                      />
                      压暗
                    </label>
                    <button className="icon-button" onClick={() => removeActor(idx)} title="移除角色">
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                <div className="field-grid">
                  <div className="field">
                    <label>角色</label>
                    <select
                      className="select"
                      value={actor.id}
                      onChange={e => {
                        const id = e.target.value;
                        const isP = id === 'producer';
                        updateActor(idx, { id, kind: isP ? '2d-silhouette' : '3d', costume: 'Default', pose: 'default' });
                      }}
                    >
                      {characters.filter(c => c.kind !== 'none').map(c => (
                        <option key={c.id} value={c.id}>{c.name}{idolMap.get(c.id)?.local ? ' [本地]' : ''}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>站位</label>
                    <select
                      className="select"
                      value={actor.slot}
                      onChange={e => updateActor(idx, { slot: e.target.value as KwsActor['slot'] })}
                    >
                      <option value="center">居中</option>
                      <option value="left">左侧</option>
                      <option value="right">右侧</option>
                    </select>
                  </div>
                </div>

                {actor.kind === '2d-silhouette' ? (
                  <div
                    className="field"
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
                  >
                    <img
                      src="/presets/producer/p.png"
                      alt="P 立绘"
                      style={{
                        height: 36,
                        width: 'auto',
                        objectFit: 'contain',
                        borderRadius: 4,
                        border: '1px solid var(--border)',
                        background: 'rgba(255,255,255,0.06)',
                        padding: 2,
                      }}
                    />
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>制作人立绘（固定黑西装剪影）</span>
                  </div>
                ) : (
                  <>
                    <div className="field-grid">
                      <div className="field">
                        <label>服装</label>
                        <select
                          className="select"
                          value={actor.costume || 'Default'}
                          onChange={e => updateActor(idx, { costume: e.target.value })}
                        >
                          {(idolInfo?.costumes || [{ id: 'Default', name: '默认服装' }]).map(c => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label>视线目标</label>
                        <select
                          className="select"
                          value={actor.gaze || 'camera'}
                          onChange={e => updateActor(idx, { gaze: e.target.value as GazeKind })}
                        >
                          <option value="camera">看向镜头</option>
                          <option value="left">看向左侧</option>
                          <option value="right">看向右侧</option>
                          <option value="down">低头思索</option>
                        </select>
                      </div>
                    </div>

                    <div className="field">
                      <label>身体动作 (真实 VMD 动作)</label>
                      <select
                        className="select"
                        value={actor.cue || 'idle'}
                        onChange={e => updateActor(idx, { cue: e.target.value })}
                      >
                        <optgroup label="快捷语义动作">
                          {(catalog?.cues || []).map(c => (
                            <option key={`q-${c}`} value={c}>{c}</option>
                          ))}
                        </optgroup>
                        <optgroup label={`真实游戏动作库 (${bodyList.length})`}>
                          {bodyList.map(m => (
                            <option key={m.id} value={m.id}>{m.label}</option>
                          ))}
                        </optgroup>
                      </select>
                    </div>

                    <div className="field">
                      <label>面部表情 (真实 VMD 表情)</label>
                      <select
                        className="select"
                        value={actor.face || 'neutral'}
                        onChange={e => updateActor(idx, { face: e.target.value })}
                      >
                        <optgroup label="快捷语义表情">
                          {(catalog?.faces || []).map(f => (
                            <option key={`f-${f}`} value={f}>{f}</option>
                          ))}
                        </optgroup>
                        <optgroup label={`真实游戏表情库 (${faceList.length})`}>
                          {faceList.map(m => (
                            <option key={m.id} value={m.id}>{m.label}</option>
                          ))}
                        </optgroup>
                      </select>
                    </div>

                    <div className="field">
                      <label>原版表情特效</label>
                      <div className="chip-row">
                        {[
                          { id: 'star-eyes', label: '星星眼' },
                          { id: 'no-highlight', label: '无高光眼' },
                          { id: 'tears', label: '眼泪' },
                          { id: 'black-lines', label: '黑线脸' },
                          { id: 'unequal-eyes', label: '>< 眼' },
                        ].map(ef => (
                          <button
                            key={ef.id}
                            type="button"
                            className={`chip ${(actor.effects || []).includes(ef.id) ? 'active' : ''}`}
                            onClick={() => toggleEffect(idx, ef.id)}
                          >
                            {ef.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            );
          })}

          <button className="add-dashed" onClick={addActor}>
            <Plus size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />添加出场角色
          </button>
        </div>

        {/* Section 3: Scene, Props, Transitions & Audio */}
        <div className="inspector-section">
          <div className="section-title">
            <span>场景、转场与音频</span>
            <label className="text-button" style={{ cursor: 'pointer' }}>
              <Upload size={11} /> 上传2D图
              <input type="file" accept="image/*" hidden onChange={e => handleFileUpload('backgrounds', e)} />
            </label>
          </div>

          <div className="field-grid">
            <div className="field">
              <label>背景模式</label>
              <select
                className="select"
                value={beat.background?.type || '3d'}
                onChange={e => onChangeBeat(b => ({
                  ...b,
                  background: { ...b.background, type: e.target.value as '3d' | '2d', value: '' },
                }))}
              >
                <option value="3d">3D 游戏场景</option>
                <option value="2d">2D 背景图片</option>
              </select>
            </div>
            <div className="field">
              <label>场景选择</label>
              {beat.background?.type === '3d' ? (
                <select
                  className="select"
                  value={beat.background?.value || ''}
                  onChange={e => onChangeBeat(b => ({ ...b, background: { type: '3d', value: e.target.value } }))}
                >
                  <option value="">（无 3D 场景）</option>
                  {beat.background?.value && !(catalog?.scenes || []).some(s => s.id === beat.background?.value) && (
                    <option value={beat.background.value}>{beat.background.value}</option>
                  )}
                  {(catalog?.scenes || []).filter(s => s.kind === '3d').map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              ) : (
                <select
                  className="select"
                  value={beat.background?.value || ''}
                  onChange={e => onChangeBeat(b => ({ ...b, background: { ...b.background, type: '2d', value: e.target.value } }))}
                >
                  <option value="">（默认渐变底）</option>
                  {(media?.backgrounds || []).map(bg => (
                    <option key={bg.url} value={bg.url}>{bg.name}</option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label>入场转场</label>
              <select
                className="select"
                value={beat.transition || 'none'}
                onChange={e => onChangeBeat(b => ({ ...b, transition: e.target.value as TransitionKind }))}
              >
                <option value="none">硬切</option>
                <option value="fade">淡入淡出</option>
                <option value="clock">时钟转场</option>
                <option value="wipe">三色条扫屏</option>
              </select>
            </div>
            <div className="field">
              <label>画面滤镜</label>
              <select
                className="select"
                value={beat.filter || 'none'}
                onChange={e => onChangeBeat(b => ({ ...b, filter: e.target.value as FilterKind }))}
              >
                <option value="none">正常</option>
                <option value="thought-vignette">心理暗角</option>
                <option value="memory-bw">回忆黑白</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label>叠加贴纸 / 道具 ({beat.props?.length || 0})</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <select
                className="select"
                value=""
                onChange={e => {
                  if (!e.target.value) return;
                  const src = e.target.value;
                  onChangeBeat(b => ({
                    ...b,
                    props: [...(b.props || []), { id: `stk-${Date.now()}`, src, x: 0.82, y: 0.30, scale: 0.78, anim: 'pop' }],
                  }));
                }}
              >
                <option value="">+ 添加贴纸或道具...</option>
                {(catalog?.stickers || []).map(st => <option key={st.url} value={st.url}>{st.name}</option>)}
                {(media?.props || []).map(pr => <option key={pr.url} value={pr.url}>[上传] {pr.name}</option>)}
              </select>
              <label className="top-button" style={{ height: 28, cursor: 'pointer' }}>
                <Upload size={11} />
                <input type="file" accept="image/*" hidden onChange={e => handleFileUpload('props', e)} />
              </label>
            </div>
            {(beat.props || []).map((pr, idx) => (
              <div key={pr.id} style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 11 }}>
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--muted)' }}>
                  {decodeURIComponent(pr.src.split('/').pop() || pr.src)}
                </span>
                <input
                  type="range"
                  min="0.1"
                  max="0.9"
                  step="0.02"
                  value={pr.x}
                  style={{ width: 62 }}
                  title="水平位置"
                  onChange={e => {
                    const x = Number(e.target.value);
                    onChangeBeat(b => ({ ...b, props: b.props.map((p, i) => (i === idx ? { ...p, x } : p)) }));
                  }}
                />
                <button
                  className="icon-button"
                  onClick={() => onChangeBeat(b => ({ ...b, props: b.props.filter((_, i) => i !== idx) }))}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>

          <div className="field-grid">
            <div className="field">
              <label>BGM 控制</label>
              <select
                className="select"
                value={beat.bgm?.action || 'keep'}
                onChange={e => onChangeBeat(b => ({ ...b, bgm: { ...b.bgm, action: e.target.value as 'keep' | 'play' | 'stop' } }))}
              >
                <option value="keep">延续 BGM</option>
                <option value="play">播放 / 切换</option>
                <option value="stop">停止 BGM</option>
              </select>
            </div>
            <div className="field">
              <label>上传 BGM / 音效</label>
              <div style={{ display: 'flex', gap: 4 }}>
                <label className="top-button" style={{ flex: 1, justifyContent: 'center', cursor: 'pointer' }}>
                  BGM<input type="file" accept="audio/*" hidden onChange={e => handleFileUpload('bgm', e)} />
                </label>
                <label className="top-button" style={{ flex: 1, justifyContent: 'center', cursor: 'pointer' }}>
                  SFX<input type="file" accept="audio/*" hidden onChange={e => handleFileUpload('sfx', e)} />
                </label>
              </div>
            </div>
          </div>

          {beat.bgm?.action === 'play' && (
            <div className="field">
              <select
                className="select"
                value={beat.bgm?.file || ''}
                onChange={e => onChangeBeat(b => ({ ...b, bgm: { ...b.bgm, file: e.target.value } }))}
              >
                <option value="">选择 BGM 文件...</option>
                {(media?.bgm || []).map(m => <option key={m.url} value={m.url}>{m.name}</option>)}
              </select>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};

export const Inspector = React.memo(InspectorBase);
