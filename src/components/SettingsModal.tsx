import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FolderSearch, RefreshCw, Save, X } from 'lucide-react';
import { api } from '../lib/api';
import { TranslateSettings, type TranslateSettingsHandle } from './TranslateSettings';
import type { CharacterMeta, TtsConfig } from '../types/project';

export type SettingsTab = 'tts' | 'translate' | 'assets' | 'dmm';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  onConfigSaved: (cfg: TtsConfig) => void;
  onMediaUpdated: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, initialTab = 'tts', onClose, onConfigSaved, onMediaUpdated }) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const translateRef = useRef<TranslateSettingsHandle>(null);
  const [saveMessage, setSaveMessage] = useState('');
  const [config, setConfig] = useState<TtsConfig | null>(null);
  const [characters, setCharacters] = useState<CharacterMeta[]>([]);
  const [pronCount, setPronCount] = useState(0);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const [dmmScan, setDmmScan] = useState<{ ok: boolean; error?: string; counts?: Record<string, number>; hasUnityPy?: boolean } | null>(null);
  const [dmmBusy, setDmmBusy] = useState(false);
  const [dmmMsg, setDmmMsg] = useState('');

  const [health, setHealth] = useState<{
    r2: {
      files: number;
      totalMB: number;
      cacheDir: string;
      localPack?: { enabled: boolean; dir: string; idols: Array<{ id: string; name: string }>; motionCount: number; fileCount: number };
    };
    export: { found: boolean; path: string; version: string; nvenc: boolean };
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSaveMessage('');
    api.getTtsConfig().then(res => {
      setConfig(res.config);
      setCharacters(res.characters);
      setPronCount(res.pronunciationCount);
    });
    api.health().then(h => setHealth(h)).catch(() => {});
  }, [open, initialTab]);

  if (!open || !config) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      await translateRef.current?.save();
      const res = await api.saveTtsConfig(config);
      onConfigSaved(res.config);
      const h = await api.health().catch(() => null);
      if (h) setHealth(h);
      setSaveMessage('设置已保存');
    } catch (e) {
      setSaveMessage(`保存失败：${e instanceof Error ? e.message : e}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestTts = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testTts(config);
      setTestResult({ ok: res.ok, message: res.message });
    } catch (e) {
      setTestResult({ ok: false, message: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const handleScanDmm = async () => {
    setDmmBusy(true);
    setDmmMsg('');
    try {
      setDmmScan(await api.scanDmm(config.dmmGameDir));
    } finally {
      setDmmBusy(false);
    }
  };

  const handleExtractDmmBg = async () => {
    setDmmBusy(true);
    setDmmMsg('正在只读提取官方 2D 场景背景...');
    try {
      const res = await api.extractDmmBackgrounds(config.dmmGameDir, 40);
      if (res.ok) {
        setDmmMsg(`成功提取 ${res.exportedCount} 张 2D 背景至媒体库`);
        onMediaUpdated();
      } else {
        setDmmMsg(`提取失败：${res.error}`);
      }
    } finally {
      setDmmBusy(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <span>工坊设置</span>
          <button className="icon-button" onClick={onClose}><X size={15} /></button>
        </div>

        <div className="modal-tabs">
          <button className={`modal-tab ${tab === 'tts' ? 'active' : ''}`} onClick={() => setTab('tts')}>
            Irodori-TTS 配音
          </button>
          <button className={`modal-tab ${tab === 'translate' ? 'active' : ''}`} onClick={() => setTab('translate')}>
            中译日
          </button>
          <button className={`modal-tab ${tab === 'assets' ? 'active' : ''}`} onClick={() => setTab('assets')}>
            本地角色资源包 & FFmpeg
          </button>
          <button className={`modal-tab ${tab === 'dmm' ? 'active' : ''}`} onClick={() => setTab('dmm')}>
            DMM 游戏目录扫描
          </button>
        </div>

        <div className="modal-body">
          {tab === 'tts' && (
            <>
              <div className="field-grid">
                <div className="field">
                  <label>配音模式</label>
                  <select
                    className="select"
                    value={config.mode}
                    onChange={e => setConfig({ ...config, mode: e.target.value as TtsConfig['mode'] })}
                  >
                    <option value="mock">占位模式（按台词估算时长 + 口型）</option>
                    <option value="irodori">本机 Irodori-TTS 实时合成</option>
                  </select>
                </div>
                <div className="field">
                  <label>接口协议</label>
                  <select
                    className="select"
                    value={config.protocol}
                    onChange={e => setConfig({ ...config, protocol: e.target.value as TtsConfig['protocol'] })}
                  >
                    <option value="openai">OpenAI 兼容 API（支持 Caption）</option>
                    <option value="gradio">Gradio WebUI API</option>
                  </select>
                </div>
              </div>

              <div className="field-grid">
                <div className="field">
                  <label>本地服务地址 (Base URL)</label>
                  <input
                    className="input"
                    value={config.baseUrl}
                    onChange={e => setConfig({ ...config, baseUrl: e.target.value })}
                    placeholder="http://127.0.0.1:7862"
                  />
                </div>
                <div className="field">
                  <label>Model ID</label>
                  <input
                    className="input"
                    value={config.model}
                    onChange={e => setConfig({ ...config, model: e.target.value })}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', margin: '8px 0', fontSize: 11.5, color: 'var(--muted)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input type="checkbox" checked={config.enableCaption} onChange={e => setConfig({ ...config, enableCaption: e.target.checked })} />
                  传递日语语气描述 (irodori-caption)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input type="checkbox" checked={config.applyPronunciationRules} onChange={e => setConfig({ ...config, applyPronunciationRules: e.target.checked })} />
                  启用 {pronCount} 条专名假名替换词典
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input type="checkbox" checked={config.fallbackToMockOnOffline} onChange={e => setConfig({ ...config, fallbackToMockOnOffline: e.target.checked })} />
                  服务离线时回退占位时长
                </label>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                <button className="top-button" onClick={handleTestTts} disabled={testing}>
                  <RefreshCw size={12} /> {testing ? '正在启动，最多等半分钟…' : config.mode === 'irodori' ? '启动并检测服务' : '检测连接'}
                </button>
                {testResult && (
                  <span style={{ display: 'flex', flex: 1, alignItems: 'center', gap: 5, fontSize: 11.5, color: testResult.ok ? '#8fd1ac' : '#f5a08e' }}>
                    {testResult.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                    {testResult.message}
                  </span>
                )}
              </div>

              <div style={{ padding: 8, borderRadius: 4, background: '#17191b', border: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', marginBottom: 12 }}>
                启动本机 Caption 服务命令：
                <code style={{ display: 'block', marginTop: 4, color: 'var(--accent-text)', userSelect: 'all' }}>
                  python tools/irodori-caption-server.py --install-dir "你的Irodori目录" --checkpoint "模型路径.safetensors" --port 7862
                </code>
              </div>

              <div className="section-title">角色 Voice ID 映射（对应 voices/ 下音源名）</div>
              <div className="field-grid">
                {characters.filter(c => c.kind !== 'none').map(ch => (
                  <div key={ch.id} className="field" style={{ margin: '2px 0' }}>
                    <label>{ch.name} ({ch.id})</label>
                    <input
                      className="input"
                      placeholder="留空用 none"
                      value={config.voices?.[ch.id] || ''}
                      onChange={e => setConfig({
                        ...config,
                        voices: { ...config.voices, [ch.id]: e.target.value },
                      })}
                    />
                  </div>
                ))}
              </div>
            </>
          )}

          <div hidden={tab !== 'translate'}><TranslateSettings ref={translateRef} /></div>

          {tab === 'assets' && (
            <>
              <div className="field">
                <label>Kotone3D-YMM4 本地角色包目录（Tier-1 优先直读，含 actor-pack.json）</label>
                <input
                  className="input"
                  value={config.localActorPackDir || ''}
                  onChange={e => setConfig({ ...config, localActorPackDir: e.target.value })}
                  placeholder="d:\Kotone3D-YMM4-V1.0-正式版\plugin\Kotone3D.YMM4\GakumasActors"
                />
              </div>
              <div style={{ padding: 10, borderRadius: 4, background: '#17191b', border: '1px solid var(--line)', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.6, marginBottom: 12 }}>
                本地角色包状态：{health?.r2?.localPack?.enabled
                  ? <span style={{ color: '#8fd1ac' }}>已直连（{health.r2.localPack.idols.map(i => i.name).join('、')} · {health.r2.localPack.motionCount} 条 VMD 动作）</span>
                  : <span style={{ color: '#f5a08e' }}>未挂载或目录无效</span>}<br />
                二级磁盘缓存目录：<code>{health?.r2?.cacheDir || 'cache/r2'}</code>（已缓存 {health?.r2?.files ?? 0} 个文件 · {health?.r2?.totalMB ?? 0} MB）
              </div>

              <div className="section-title">FFmpeg 导出设置</div>
              <div style={{ fontSize: 11.5, color: health?.export?.found ? '#8fd1ac' : '#f5a08e', marginBottom: 8 }}>
                {health?.export?.found
                  ? `已就绪：${health.export.version}（NVIDIA NVENC：${health.export.nvenc ? '支持' : '未启用'}）`
                  : '未检测到 ffmpeg'}
              </div>
              <div className="field-grid">
                <div className="field">
                  <label>FFmpeg 路径</label>
                  <input className="input" value={config.ffmpegPath} onChange={e => setConfig({ ...config, ffmpegPath: e.target.value })} />
                </div>
                <div className="field">
                  <label>编码器</label>
                  <select
                    className="select"
                    value={config.exportEncoder}
                    onChange={e => setConfig({ ...config, exportEncoder: e.target.value as TtsConfig['exportEncoder'] })}
                  >
                    <option value="auto">自动（优先 RTX NVENC）</option>
                    <option value="nvenc">NVIDIA h264_nvenc</option>
                    <option value="libx264">libx264 软件编码</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {tab === 'dmm' && (
            <>
              <p style={{ color: 'var(--muted)', marginTop: 0, lineHeight: 1.55 }}>
                只读扫描本机 DMM PC 版《学园偶像大师》安装目录，用于提取官方高清 2D ADV 场景背景到工坊媒体库（绝不修改游戏目录）。
              </p>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input
                  className="input"
                  value={config.dmmGameDir || ''}
                  onChange={e => setConfig({ ...config, dmmGameDir: e.target.value })}
                  placeholder="例：D:\DMMGames\gakumas"
                />
                <button className="top-button" onClick={handleScanDmm} disabled={dmmBusy}>
                  <FolderSearch size={13} /> {dmmBusy ? '扫描中...' : '只读扫描'}
                </button>
              </div>
              {dmmScan && (
                <div style={{ padding: 10, borderRadius: 4, background: '#17191b', border: '1px solid var(--line)' }}>
                  {dmmScan.ok ? (
                    <>
                      <div style={{ color: '#8fd1ac', marginBottom: 8 }}>
                        检测到：2D 背景 {dmmScan.counts?.backgrounds2d || 0} · BGM {dmmScan.counts?.bgm || 0} · 音效 {dmmScan.counts?.sfx || 0}
                      </div>
                      <button className="top-button primary" onClick={handleExtractDmmBg} disabled={dmmBusy}>
                        提取前 40 张 2D 背景到媒体库
                      </button>
                    </>
                  ) : (
                    <div style={{ color: '#f5a08e' }}>{dmmScan.error}</div>
                  )}
                </div>
              )}
              {dmmMsg && <div style={{ marginTop: 8, color: 'var(--accent-text)' }}>{dmmMsg}</div>}
            </>
          )}
        </div>

        <div className="modal-foot">
          <span className="save-note">{saveMessage}</span>
          <button className="top-button" onClick={onClose}>关闭</button>
          <button className="top-button primary" onClick={handleSave} disabled={saving}>
            <Save size={12} /> {saving ? '保存中...' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
};
