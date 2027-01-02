import React, { useEffect, useImperativeHandle, useState } from 'react';
import { List, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import type { TranslateConfig } from '../types/project';

const SERVICES = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1' },
  { name: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
];

export interface TranslateSettingsHandle { save: () => Promise<TranslateConfig | null> }

export const TranslateSettings: React.FC<{ ref?: React.Ref<TranslateSettingsHandle> }> = ({ ref }) => {
  const [config, setConfig] = useState<TranslateConfig | null>(null);
  const [savedUrl, setSavedUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.getTranslateConfig().then(({ config: loaded }) => {
      setConfig(loaded);
      setSavedUrl(loaded.baseUrl);
    }).catch(e => setMessage({ ok: false, text: String(e) }));
  }, []);

  const draft = config && { baseUrl: config.baseUrl, model: config.model, notes: config.notes, apiKey };

  useImperativeHandle(ref, () => ({
    save: async () => {
      if (!draft) return null;
      const { config: saved } = await api.saveTranslateConfig(draft);
      setConfig(saved);
      setSavedUrl(saved.baseUrl);
      setApiKey('');
      return saved;
    },
  }));

  if (!config || !draft) return <p className="hint">{message?.text || '读取中…'}</p>;

  const run = async (job: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await job() });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const service = SERVICES.find(s => s.baseUrl === config.baseUrl);

  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        把中文字幕译成角色口吻的日语台词。需要一个兼容 OpenAI 接口的大模型服务；点翻译时，剧本文字会发送到你填写的这个地址。
      </p>
      <div className="field-grid">
        <div className="field">
          <label>服务</label>
          <select
            className="select"
            value={service?.name || ''}
            onChange={e => {
              const next = SERVICES.find(s => s.name === e.target.value);
              setModels([]);
              setConfig({ ...config, baseUrl: next?.baseUrl || '', model: '' });
            }}
          >
            {SERVICES.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
            <option value="">自定义</option>
          </select>
        </div>
        <div className="field">
          <label>接口地址</label>
          <input className="input" value={config.baseUrl} placeholder="https://…/v1" onChange={e => setConfig({ ...config, baseUrl: e.target.value })} />
        </div>
        <div className="field">
          <label>API Key（只存在本机，不会上传到 GitHub）</label>
          <input
            className="input" type="password" autoComplete="off" value={apiKey}
            placeholder={config.hasKey && config.baseUrl === savedUrl ? '已保存，留空则不变' : '本机 Ollama 可留空'}
            onChange={e => setApiKey(e.target.value)}
          />
        </div>
        <div className="field">
          <label>模型</label>
          <div className="with-button">
            <input className="input" list="translate-models" value={config.model} placeholder="模型名" onChange={e => setConfig({ ...config, model: e.target.value })} />
            <datalist id="translate-models">{models.map(m => <option key={m} value={m} />)}</datalist>
            <button
              className="icon-button framed" disabled={busy || !config.baseUrl} title="读取可用模型"
              onClick={() => run(async () => {
                const { models: list } = await api.listTranslateModels(draft);
                setModels(list);
                return list.length ? `读到 ${list.length} 个模型，点模型输入框选择` : '服务没有返回模型列表，请手动填写';
              })}
            ><List size={14} /></button>
          </div>
        </div>
      </div>
      <div className="field">
        <label>补充要求（可选）</label>
        <textarea
          className="textarea" value={config.notes}
          placeholder="例：本剧里咲季称制作人为「あなた」；小见爱是原创角色，读作 おみ あい，自称「うち」。"
          onChange={e => setConfig({ ...config, notes: e.target.value })}
        />
      </div>
      <button
        className="top-button" disabled={busy || !config.baseUrl || !config.model}
        onClick={() => run(async () => {
          const line = await api.testTranslate(draft);
          return `千奈：${line.zh}\n→ ${line.ja}\n朗读：${line.spoken}${line.notes.length ? `\n注意：${line.notes.join('；')}` : ''}`;
        })}
      >
        <RefreshCw size={12} /> {busy ? '请稍候…' : '试译一句'}
      </button>
      {message && <p className={`translate-message ${message.ok ? 'ok' : 'bad'}`}>{message.text}</p>}
      <p className="hint">
        角色的自称、口癖、互相的称呼在 <code>config/translation-personas.json</code>，人名读音在 <code>config/pronunciation.json</code>，都可以直接改，下次翻译或配音时生效。
      </p>
    </>
  );
};
