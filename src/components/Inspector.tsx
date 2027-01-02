import React, { useMemo } from 'react';
import { Camera, Languages, Library, Mic, Play, Plus, RotateCcw, SlidersHorizontal, Trash2, Upload } from 'lucide-react';
import { mediaKind } from '../../shared/clips.mjs';
import { DEFAULT_FILTER_STRENGTH } from '../lib/compositor';
import { DraftField } from './DraftField';
import { VolumeControl } from './VolumeControl';
import type {
  CatalogData,
  FilterKind,
  GazeKind,
  KwsActor,
  KwsBeat,
  KwsClip,
  LayoutKind,
  MediaLibrary,
  MotionEntry,
  ShotKind,
} from '../types/project';

export type InspectorTab = 'line' | 'actors' | 'picture' | 'audio';

const TABS: Array<{ id: InspectorTab; label: string }> = [
  { id: 'line', label: '对白' },
  { id: 'actors', label: '角色' },
  { id: 'picture', label: '画面' },
  { id: 'audio', label: '音频' },
];

const FACIAL_EFFECTS = [
  { id: 'star-eyes', label: '星星眼' },
  { id: 'no-highlight', label: '无高光眼' },
  { id: 'tears', label: '眼泪' },
  { id: 'black-face', label: '黑脸' },
  { id: 'black-lines', label: '黑线脸' },
  { id: 'unequal-eyes', label: '>< 眼' },
];

interface InspectorProps {
  beat: KwsBeat | null;
  tab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  catalog: CatalogData | null;
  media: MediaLibrary | null;
  job: 'voice' | 'translate' | 'import' | null;
  mockVoice: boolean;
  pronunciation: Array<{ from: string; to: string }>;
  // Changes with the same tag that follow closely become one undo step.
  onChangeBeat: (beatId: string, updater: (beat: KwsBeat) => KwsBeat, tag?: string) => void;
  // Extra subtitles that start in this line
  subtitles: KwsClip[];
  onAddSubtitle: () => void;
  onChangeClip: (id: string, patch: Partial<KwsClip>, tag?: string) => void;
  onPickClip: (clip: KwsClip, seek: boolean) => void;
  onDeleteClip: (id: string) => void;
  // Gives every line the value that this one has.
  onShareVoiceVolume: (volume: number) => void;
  onShareFilterStrength: (filter: FilterKind, strength: number) => void;
  onVoiceLine: (beatId: string) => void;
  onTranslateLine: (beatId: string) => void;
  onPreviewAudio: (url: string) => void;
  onUploadMedia: (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', file: File) => Promise<string | null>;
  onCaptureCamera: () => void;
  onResetCamera: () => void;
  onOpenLibrary: (kind: 'body' | 'face' | 'sticker' | 'background') => void;
}

const Field: React.FC<{ label: string; value?: string; children: React.ReactNode }> = ({ label, value, children }) => (
  <div className="field">
    <label>{label}{value && <span>{value}</span>}</label>
    {children}
  </div>
);

const Section: React.FC<{ title: string; action?: React.ReactNode; children: React.ReactNode }> = ({ title, action, children }) => (
  <section className="inspector-section">
    <div className="section-title"><span>{title}</span>{action}</div>
    {children}
  </section>
);

// Over a thousand entries per list: kept out of every redraw that does not
// change the list itself.
const MotionOptions = React.memo<{ items: MotionEntry[] }>(({ items }) => (
  <>{items.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</>
));

const fileLabel = (path: string) => {
  const name = path.split('/').pop() || path;
  try { return decodeURIComponent(name); } catch { return name; }
};

// The words that the voice gets in kana, longest first as the server does it.
function nameReadings(text: string, rules: InspectorProps['pronunciation']) {
  let rest = text;
  const found: string[] = [];
  for (const rule of [...rules].sort((a, b) => b.from.length - a.from.length)) {
    if (!rule.from || rule.from === rule.to || !/[一-龠A-Za-z]/u.test(rule.from) || !rest.includes(rule.from)) continue;
    rest = rest.split(rule.from).join('\n');
    found.push(`${rule.from}＝${rule.to}`);
  }
  return found;
}

interface ActorCardProps {
  actor: KwsActor;
  index: number;
  catalog: CatalogData | null;
  onPatch: (index: number, patch: Partial<KwsActor>) => void;
  onRemove: (index: number) => void;
  onOpenLibrary: InspectorProps['onOpenLibrary'];
}

const ActorCard: React.FC<ActorCardProps> = ({ actor, index, catalog, onPatch, onRemove, onOpenLibrary }) => {
  const usable = (list: MotionEntry[] | undefined) => (list || []).filter(m => m.owner === 'cmmn' || m.owner === actor.id);
  const bodies = useMemo(() => usable(catalog?.bodyMotions), [catalog, actor.id]);
  const faces = useMemo(() => usable(catalog?.faceMotions), [catalog, actor.id]);
  const idol = catalog?.idols.find(i => i.id === actor.id);
  const effects = actor.effects || [];

  return (
    <div className="actor-card">
      <div className="actor-card-head">
        <strong>角色 {index + 1}</strong>
        <label className="switch-label">压暗
          <input type="checkbox" className="switch" checked={Boolean(actor.dimmed)} onChange={e => onPatch(index, { dimmed: e.target.checked })} />
        </label>
        <button className="icon-button" onClick={() => onRemove(index)} title="移除角色"><Trash2 size={13} /></button>
      </div>

      <div className="field-grid">
        <Field label="角色">
          <select
            className="select"
            value={actor.id}
            onChange={e => onPatch(index, { id: e.target.value, kind: e.target.value === 'producer' ? '2d-silhouette' : '3d', costume: 'Default', pose: 'default' })}
          >
            {(catalog?.characters || []).filter(c => c.kind !== 'none').map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="站位">
          <select className="select" value={actor.slot} onChange={e => onPatch(index, { slot: e.target.value as KwsActor['slot'] })}>
            <option value="left">左侧</option>
            <option value="center">居中</option>
            <option value="right">右侧</option>
          </select>
        </Field>
      </div>

      {actor.kind === '2d-silhouette' ? (
        <div className="producer-note"><img src="/presets/producer/p.png" alt="" />制作人立绘（固定黑西装剪影）</div>
      ) : (
        <>
          <div className="field-grid">
            <Field label="服装">
              <select className="select" value={actor.costume || 'Default'} onChange={e => onPatch(index, { costume: e.target.value })}>
                {(idol?.costumes || [{ id: 'Default', name: '默认服装' }]).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="视线">
              <select className="select" value={actor.gaze || 'camera'} onChange={e => onPatch(index, { gaze: e.target.value as GazeKind })}>
                <option value="camera">看镜头</option>
                <option value="left">看左侧</option>
                <option value="right">看右侧</option>
                <option value="down">低头</option>
              </select>
            </Field>
          </div>

          <Field label="身体动作">
            <div className="with-button">
              <select className="select" value={actor.cue || 'idle'} onChange={e => onPatch(index, { cue: e.target.value })}>
                <optgroup label="快捷动作">{(catalog?.cues || []).map(c => <option key={c} value={c}>{c}</option>)}</optgroup>
                <optgroup label={`游戏动作库 (${bodies.length})`}><MotionOptions items={bodies} /></optgroup>
              </select>
              <button className="icon-button framed" onClick={() => onOpenLibrary('body')} title="在左侧动作库里挑选"><Library size={14} /></button>
            </div>
          </Field>

          <Field label="面部表情">
            <div className="with-button">
              <select className="select" value={actor.face || 'neutral'} onChange={e => onPatch(index, { face: e.target.value })}>
                <optgroup label="快捷表情">
                  {(catalog?.faces || []).map(f => <option key={f} value={f}>{f === 'neutral' ? 'neutral（成套动作用自带表情）' : f}</option>)}
                </optgroup>
                <optgroup label={`游戏表情库 (${faces.length})`}><MotionOptions items={faces} /></optgroup>
              </select>
              <button className="icon-button framed" onClick={() => onOpenLibrary('face')} title="在左侧表情库里挑选"><Library size={14} /></button>
            </div>
          </Field>

          <Field label="表情特效">
            <div className="chip-row">
              {FACIAL_EFFECTS.map(effect => {
                const on = effects.includes(effect.id);
                return (
                  <button
                    key={effect.id}
                    className={`chip ${on ? 'active' : ''}`}
                    onClick={() => onPatch(index, { effects: on ? effects.filter(id => id !== effect.id) : [...effects, effect.id] })}
                  >{effect.label}</button>
                );
              })}
            </div>
          </Field>
        </>
      )}
    </div>
  );
};

const InspectorBase: React.FC<InspectorProps> = ({
  beat, tab, onTab, catalog, media, job, mockVoice, pronunciation, onChangeBeat, onVoiceLine, onTranslateLine, onPreviewAudio,
  subtitles, onAddSubtitle, onChangeClip, onPickClip, onDeleteClip, onShareVoiceVolume, onShareFilterStrength,
  onUploadMedia, onCaptureCamera, onResetCamera, onOpenLibrary,
}) => {
  const characters = catalog?.characters || [];
  const readings = useMemo(() => nameReadings(beat?.ttsText || '', pronunciation), [beat?.ttsText, pronunciation]);

  if (!beat) {
    return <aside className="right-panel panel"><div className="empty-note">在左侧或时间轴上选择一段对白</div></aside>;
  }

  const change = (updater: (b: KwsBeat) => KwsBeat, tag?: string) => onChangeBeat(beat.id, updater, tag && `${beat.id}:${tag}`);
  const set = (patch: Partial<KwsBeat>, tag?: string) => change(b => ({ ...b, ...patch }), tag);

  const patchActor = (index: number, patch: Partial<KwsActor>) => change(b => ({
    ...b,
    manualOverrides: { ...(b.manualOverrides || {}), actors: true },
    actors: b.actors.map((a, i) => (i === index ? { ...a, ...patch } : a)),
  }));

  const addActor = () => {
    const used = new Set(beat.actors.map(a => a.id));
    const id = (catalog?.idols || []).find(i => !used.has(i.id))?.id || 'fktn';
    change(b => ({
      ...b,
      layout: b.actors.length === 1 && b.layout === 'single' ? 'duo' : b.layout,
      actors: [
        ...b.actors,
        { id, kind: '3d', slot: b.actors.length === 0 ? 'center' : b.actors.length === 1 ? 'right' : 'left', costume: 'Default', cue: 'idle', face: 'neutral', effects: [], gaze: 'camera', dimmed: false },
      ],
    }));
  };

  const upload = async (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    const url = await onUploadMedia(group, file);
    input.value = '';
    if (!url) return;
    if (group === 'backgrounds') change(b => ({ ...b, background: { ...b.background, type: '2d', value: url } }));
    else if (group === 'props') change(b => ({ ...b, props: [...(b.props || []), { id: `prop-${Date.now()}`, src: url, x: 0.8, y: 0.34, scale: 0.9, anim: 'pop' }] }));
    else if (group === 'bgm') change(b => ({ ...b, bgm: { action: 'play', file: url, volume: b.bgm?.volume ?? 0.38 } }));
    else change(b => ({ ...b, sfx: [...(b.sfx || []), { file: url, offsetSec: 0, volume: 0.85 }] }));
  };

  const uploadButton = (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', accept: string, label: string) => (
    <label className="text-button"><Upload size={12} /> {label}<input type="file" accept={accept} hidden onChange={e => upload(group, e)} /></label>
  );

  const transitionOn = Boolean(beat.transition && beat.transition !== 'none');
  const transitionSec = (beat.transitionDurationSec || 0.55) * 2;
  const is3d = (beat.background?.type || '3d') === '3d';
  const scene = beat.background?.value || '';

  return (
    <aside className="right-panel panel">
      <div className="panel-tabs">
        {TABS.map(t => <button key={t.id} className={t.id === tab ? 'active' : ''} onClick={() => onTab(t.id)}>{t.label}</button>)}
      </div>

      <div className="inspector-scroll">
        <div className="selection-tag">
          <strong>{beat.speakerDisplayName || characters.find(c => c.id === beat.speaker)?.name || beat.speaker}</strong>
          <span>{beat.startTime.toFixed(2)}s – {(beat.startTime + beat.duration).toFixed(2)}s</span>
        </div>

        {tab === 'line' && (
          <>
            <Section title="台词">
              <div className="field-grid">
                <Field label="说话人">
                  <select
                    className="select"
                    value={beat.speaker}
                    onChange={e => {
                      const speaker = e.target.value;
                      const caption = characters.find(c => c.id === speaker)?.defaultCaption || '';
                      change(b => ({ ...b, speaker, irodoriCaption: b.irodoriCaption || caption }));
                    }}
                  >
                    {characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="显示名">
                  <DraftField key={`${beat.id}-name`} placeholder="默认用角色名" value={beat.speakerDisplayName || ''} onCommit={v => set({ speakerDisplayName: v })} />
                </Field>
              </div>
              <Field label="中文字幕">
                <DraftField key={`${beat.id}-text`} multiline value={beat.text} onCommit={v => set({ text: v })} />
              </Field>
            </Section>

            <Section title="附加字幕" action={<button className="text-button" onClick={onAddSubtitle}><Plus size={12} /> 加一条</button>}>
              {subtitles.map(clip => (
                <div key={clip.id} className="subtitle-row">
                  <DraftField key={`${clip.id}-row`} value={clip.text || ''} placeholder="字幕文字" onCommit={text => onChangeClip(clip.id, { text })} />
                  <button className="icon-button framed" onClick={() => onPickClip(clip, true)} title="调整位置、颜色和时长"><SlidersHorizontal size={13} /></button>
                  <button className="icon-button framed" onClick={() => onDeleteClip(clip.id)} title="删除"><Trash2 size={13} /></button>
                </div>
              ))}
              {!subtitles.length && <p className="hint">同一个画面要显示多条字幕时用，只显示文字，不会配音</p>}
            </Section>

            <Section
              title="配音"
              action={
                <button
                  className="text-button" title="只给选中的这一句配音"
                  disabled={Boolean(job) || !(beat.ttsText || beat.text).trim()} onClick={() => onVoiceLine(beat.id)}
                >
                  <Mic size={12} /> {job === 'voice' ? '配音中…' : `配音${mockVoice ? '（占位）' : ''}`}
                </button>
              }
            >
              <Field label="日语台词">
                <DraftField
                  key={`${beat.id}-tts`} multiline value={beat.ttsText} placeholder="自己填写，或点下面的按钮从中文翻译"
                  onCommit={v => set({ ttsText: v, ttsSourceText: undefined })}
                />
              </Field>
              <button className="top-button wide" disabled={Boolean(job) || !beat.text.trim()} onClick={() => onTranslateLine(beat.id)}>
                <Languages size={14} /> {job === 'translate' ? '翻译中…' : beat.ttsText.trim() ? '按角色口吻重新翻译' : '按角色口吻译成日语'}
              </button>
              {beat.ttsText.trim() && beat.ttsSourceText !== undefined && beat.ttsSourceText !== beat.text && (
                <p className="hint warn">中文字幕改过了，这句日语还是旧的</p>
              )}
              {readings.length > 0 && <p className="hint">配音读音：{readings.join('、')}</p>}
              <Field label="语气描述">
                <DraftField key={`${beat.id}-caption`} value={beat.irodoriCaption} placeholder="例：少し照れながら、優しく話す。" onCommit={v => set({ irodoriCaption: v })} />
              </Field>
            </Section>

            <Section title="时长">
              <div className="field-grid">
                <Field label="句尾留白（秒）">
                  <input
                    className="input" type="number" step="0.05" min="0" max="5" value={beat.pauseAfterSec}
                    onChange={e => set({ pauseAfterSec: Math.max(0, Number(e.target.value) || 0) }, 'pause')}
                  />
                </Field>
                <Field label="锁定时长（秒）">
                  <input
                    className="input" type="number" step="0.1" min="0.3" placeholder={`自动 ${beat.duration.toFixed(2)}`} value={beat.manualDurationSec ?? ''}
                    onChange={e => {
                      const text = e.target.value.trim();
                      change(b => ({
                        ...b,
                        manualDurationSec: text ? Math.max(0.3, Number(text) || 1) : null,
                        manualOverrides: { ...(b.manualOverrides || {}), duration: Boolean(text) },
                      }), 'duration');
                    }}
                  />
                </Field>
              </div>
            </Section>
          </>
        )}

        {tab === 'actors' && (
          <>
            <Section title="构图">
              <div className="field-grid">
                <Field label="构图方式">
                  <select className="select" value={beat.layout} onChange={e => set({ layout: e.target.value as LayoutKind })}>
                    <option value="single">单人居中</option>
                    <option value="duo">双人同框</option>
                    <option value="split">双人分屏</option>
                    <option value="trio">三人同框</option>
                    <option value="empty">空镜</option>
                  </select>
                </Field>
                <Field label="景别">
                  <select className="select" value={beat.shot} onChange={e => set({ shot: e.target.value as ShotKind })}>
                    <option value="wide">远景</option>
                    <option value="medium">腰部以上</option>
                    <option value="bust">胸像近景</option>
                    <option value="close">面部特写</option>
                    <option value="reaction">反应镜头</option>
                  </select>
                </Field>
              </div>
              <div className="section-actions">
                <button className="text-button" onClick={onCaptureCamera}><Camera size={12} /> 记录当前机位</button>
                {beat.customCamera && <button className="text-button" onClick={onResetCamera}><RotateCcw size={12} /> 恢复预设机位</button>}
              </div>
            </Section>
            <Section title="出场角色">
              {beat.actors.map((actor, index) => (
                <ActorCard
                  key={`${beat.id}-${index}`}
                  actor={actor}
                  index={index}
                  catalog={catalog}
                  onPatch={patchActor}
                  onRemove={i => change(b => ({ ...b, actors: b.actors.filter((_, k) => k !== i) }))}
                  onOpenLibrary={onOpenLibrary}
                />
              ))}
              <button className="add-dashed" onClick={addActor}><Plus size={12} /> 添加角色</button>
            </Section>
          </>
        )}

        {tab === 'picture' && (
          <>
            <Section
              title="彩条转场"
              action={<input type="checkbox" className="switch" checked={transitionOn} onChange={e => set({ transition: e.target.checked ? 'stripes' : 'none' })} title="在这一句开头加入转场" />}
            >
              {transitionOn ? (
                <Field label="转场时长" value={`${transitionSec.toFixed(1)}s`}>
                  <input
                    type="range" min="0.6" max="2" step="0.1" value={transitionSec}
                    onChange={e => set({ transitionDurationSec: Number(e.target.value) / 2 }, 'transition')}
                  />
                </Field>
              ) : <p className="hint">关闭时与上一句直接硬切</p>}
            </Section>

            <Section title="背景" action={uploadButton('backgrounds', 'image/*', '上传图片')}>
              <div className="segmented">
                <button className={is3d ? 'active' : ''} onClick={() => { if (!is3d) set({ background: { ...beat.background, type: '3d', value: '' } }); }}>3D 场景</button>
                <button className={is3d ? '' : 'active'} onClick={() => { if (is3d) set({ background: { ...beat.background, type: '2d', value: '' } }); }}>图片 / 视频</button>
              </div>
              <Field label={is3d ? '场景' : '图片'}>
                <select className="select" value={scene} onChange={e => set({ background: { ...beat.background, type: is3d ? '3d' : '2d', value: e.target.value } })}>
                  <option value="">{is3d ? '无场景' : '默认渐变底'}</option>
                  {is3d && scene && !(catalog?.scenes || []).some(s => s.id === scene) && <option value={scene}>{scene}</option>}
                  {is3d
                    ? (catalog?.scenes || []).filter(s => s.kind === '3d').map(s => <option key={s.id} value={s.id}>{s.name}</option>)
                    : [
                      ...[...(media?.backgrounds || []), ...(media?.external || []).filter(a => a.kind !== 'audio')]
                        .map(bg => <option key={bg.url} value={bg.url}>{mediaKind(bg.name) === 'video' ? '▶ ' : ''}{bg.name}</option>),
                      ...(catalog?.pictures || []).map(p => <option key={p.url} value={p.url}>{p.name}</option>),
                    ]}
                </select>
              </Field>
              <button className="text-button" onClick={() => onOpenLibrary('background')}>在左侧看图选择</button>
            </Section>

            <Section title="滤镜">
              <div className="segmented">
                {([['none', '正常'], ['thought-vignette', '内心独白'], ['memory-bw', '回忆黑白']] as Array<[FilterKind, string]>).map(([id, label]) => (
                  <button key={id} className={(beat.filter || 'none') === id ? 'active' : ''} onClick={() => set({ filter: id })}>{label}</button>
                ))}
              </div>
              {beat.filter && beat.filter !== 'none' && (
                <>
                  <Field label="暗角强度" value={`${Math.round((beat.filterStrength ?? DEFAULT_FILTER_STRENGTH) * 100)}%`}>
                    <input
                      type="range" min="0" max="1" step="0.01" value={beat.filterStrength ?? DEFAULT_FILTER_STRENGTH} title="双击恢复默认"
                      onChange={e => set({ filterStrength: Number(e.target.value) }, 'filter-strength')}
                      onDoubleClick={() => set({ filterStrength: undefined })}
                    />
                  </Field>
                  <button className="text-button" onClick={() => onShareFilterStrength(beat.filter, beat.filterStrength ?? DEFAULT_FILTER_STRENGTH)}>
                    套用到所有{beat.filter === 'thought-vignette' ? '内心独白' : '回忆黑白'}
                  </button>
                </>
              )}
            </Section>

            <Section
              title="贴纸与道具"
              action={
                <span className="section-actions">
                  <button className="text-button" onClick={() => onOpenLibrary('sticker')}><Library size={12} /> 贴纸库</button>
                  {uploadButton('props', 'image/*', '上传')}
                </span>
              }
            >
              {(beat.props || []).map((prop, index) => {
                const patch = (next: Partial<typeof prop>, tag: string) =>
                  change(b => ({ ...b, props: b.props.map((p, i) => (i === index ? { ...p, ...next } : p)) }), `${prop.id}-${tag}`);
                return (
                  <div key={prop.id} className="prop-card">
                    <div className="prop-head">
                      <img src={prop.src} alt="" />
                      <span>{fileLabel(prop.src)}</span>
                      <button className="icon-button" onClick={() => change(b => ({ ...b, props: b.props.filter((_, i) => i !== index) }))} title="移除"><Trash2 size={13} /></button>
                    </div>
                    <label>水平<input type="range" min="0.05" max="0.95" step="0.01" value={prop.x} onChange={e => patch({ x: Number(e.target.value) }, 'x')} /></label>
                    <label>垂直<input type="range" min="0.05" max="0.95" step="0.01" value={prop.y} onChange={e => patch({ y: Number(e.target.value) }, 'y')} /></label>
                    <label>大小<input type="range" min="0.2" max="2.5" step="0.05" value={prop.scale} onChange={e => patch({ scale: Number(e.target.value) }, 'scale')} /></label>
                  </div>
                );
              })}
              {!beat.props?.length && <p className="hint">还没有贴纸，从左侧贴纸库点一下就会加进来</p>}
            </Section>
          </>
        )}

        {tab === 'audio' && (
          <>
            <Section title="角色配音音量" action={<button className="text-button" onClick={() => onShareVoiceVolume(beat.voiceVolume ?? 1)}>套用到所有句子</button>}>
              <VolumeControl key={`${beat.id}-voice`} volume={beat.voiceVolume ?? 1} onChange={voiceVolume => set({ voiceVolume }, 'voice-volume')} />
            </Section>
            <Section title="背景音乐" action={uploadButton('bgm', 'audio/*', '上传')}>
              <div className="segmented">
                {([['keep', '延续'], ['play', '播放'], ['stop', '停止']] as Array<[KwsBeat['bgm']['action'], string]>).map(([id, label]) => (
                  <button key={id} className={(beat.bgm?.action || 'keep') === id ? 'active' : ''} onClick={() => set({ bgm: { ...beat.bgm, action: id } })}>{label}</button>
                ))}
              </div>
              {beat.bgm?.action === 'play' && (
                <>
                  <Field label="音乐">
                    <select className="select" value={beat.bgm.file || ''} onChange={e => set({ bgm: { ...beat.bgm, file: e.target.value } })}>
                      <option value="">选择音乐…</option>
                      {[...(media?.bgm || []), ...(media?.external || []).filter(a => a.kind === 'audio')].map(m => <option key={m.url} value={m.url}>{m.name}</option>)}
                    </select>
                  </Field>
                  <Field label="音量">
                    <VolumeControl key={`${beat.id}-bgm`} volume={beat.bgm.volume ?? 0.35} onChange={volume => set({ bgm: { ...beat.bgm, volume } }, 'bgm-volume')} />
                  </Field>
                </>
              )}
            </Section>
            <Section title="音效" action={uploadButton('sfx', 'audio/*', '上传')}>
              {(beat.sfx || []).map((sfx, index) => (
                <div key={`${sfx.file}-${index}`} className="prop-head">
                  <button className="icon-button" onClick={() => onPreviewAudio(sfx.file)} title="试听"><Play size={13} /></button>
                  <span>{fileLabel(sfx.file)}</span>
                  <button className="icon-button" onClick={() => change(b => ({ ...b, sfx: b.sfx.filter((_, i) => i !== index) }))} title="移除"><Trash2 size={13} /></button>
                </div>
              ))}
              <p className="hint">转场音效会跟着彩条转场自动播放，不用另外添加</p>
            </Section>
          </>
        )}
      </div>
    </aside>
  );
};

export const Inspector = React.memo(InspectorBase);
