import React, { useEffect, useState } from 'react';
import { Code2, X } from 'lucide-react';
import { api } from '../lib/api';
import type { KwsProject } from '../types/project';

interface ScriptImportModalProps {
  open: boolean;
  onClose: () => void;
  project: KwsProject;
  onApplyProject: (next: KwsProject) => void;
}

const SAMPLE_MD = `# 背景: env_3d_adv_classroom-00-00-noon
[藤田琴音|mot_all_chr_cmmn_glad-b-001_in_f|mot_all_chr_fktn_koufun-001_in_b] 制作人！今天排练状态绝佳哦！ || プロデューサー！今日のレッスン絶好調だよ！ || 明るく元気いっぱいに話す。
[P] 辛苦了琴音，记得补充水分。 || お疲れ様ことね、水分補給を忘れるなよ。 || 落ち着いた優しい成人男性の声。
# 滤镜: 心理
[月村手毬|mot_all_chr_cmmn_angry-003_in_f|mot_all_chr_cmmn_angry-003_in_b] （……哼，为什么制作人只夸她一个人。） || ……ふん、なんでプロデューサーはあいつばかり褒めるのよ。 || 少し拗ねて不機嫌そうに呟く。`;

export const ScriptImportModal: React.FC<ScriptImportModalProps> = ({ open, onClose, project, onApplyProject }) => {
  const [mode, setMode] = useState<'script' | 'json'>('script');
  const [scriptText, setScriptText] = useState(SAMPLE_MD);
  const [jsonText, setJsonText] = useState('');
  const [mergeExisting, setMergeExisting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setJsonText(JSON.stringify(project, null, 2));
  }, [open, project]);

  if (!open) return null;

  const handleCompile = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.compileScript({
        script: scriptText,
        title: project.meta.title,
        mergeProjectId: mergeExisting ? project.id : undefined,
        projectId: project.id,
        save: true,
      });
      onApplyProject(res.project);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleApplyJson = () => {
    try {
      const parsed = JSON.parse(jsonText) as KwsProject;
      if (!Array.isArray(parsed.beats)) throw new Error('JSON 缺少 beats 数组');
      onApplyProject(parsed);
      onClose();
    } catch (e) {
      setError(`JSON 格式错误：${String(e)}`);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Code2 size={15} /> 剧本导入 / 工程 JSON 源码
          </span>
          <button className="icon-button" onClick={onClose}><X size={15} /></button>
        </div>

        <div className="modal-tabs">
          <button className={`modal-tab ${mode === 'script' ? 'active' : ''}`} onClick={() => setMode('script')}>
            Markdown / XML Beat 剧本编译
          </button>
          <button className={`modal-tab ${mode === 'json' ? 'active' : ''}`} onClick={() => setMode('json')}>
            .kws.json 工程源码
          </button>
        </div>

        <div className="modal-body">
          {mode === 'script' ? (
            <>
              <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 8, lineHeight: 1.55 }}>
                支持 <code>[角色名|表情|动作] 中文字幕 || 日语配音 || Irodori语气描述</code> 或 <code>&lt;beat ...&gt;</code> XML 格式。
              </div>
              <textarea
                className="textarea"
                style={{ minHeight: 290, fontFamily: 'Consolas, monospace', fontSize: 11.5 }}
                value={scriptText}
                onChange={e => setScriptText(e.target.value)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontSize: 11.5, color: 'var(--muted)' }}>
                <input type="checkbox" checked={mergeExisting} onChange={e => setMergeExisting(e.target.checked)} />
                保留相同 Beat ID 下的人工微调机位与未改动配音缓存
              </label>
            </>
          ) : (
            <textarea
              className="textarea"
              style={{ minHeight: 330, fontFamily: 'Consolas, monospace', fontSize: 11.5 }}
              value={jsonText}
              onChange={e => setJsonText(e.target.value)}
            />
          )}
          {error && <div style={{ marginTop: 8, color: '#f5a08e' }}>{error}</div>}
        </div>

        <div className="modal-foot">
          <button className="top-button" onClick={onClose}>取消</button>
          {mode === 'script' ? (
            <button className="top-button primary" onClick={handleCompile} disabled={busy}>
              {busy ? '编译中...' : '编译并载入'}
            </button>
          ) : (
            <button className="top-button primary" onClick={handleApplyJson}>应用 JSON</button>
          )}
        </div>
      </div>
    </div>
  );
};
