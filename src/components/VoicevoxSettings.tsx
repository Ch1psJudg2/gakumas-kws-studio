import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import type { CharacterMeta, TtsConfig } from '../types/project';

interface VoicevoxSettingsProps {
  config: TtsConfig;
  characters: CharacterMeta[];
  onChange: (config: TtsConfig) => void;
}

const PREFIX = 'voicevox:';
const FIRST_VOICE = `${PREFIX}青山龍星/ノーマル`;
const label = (voice: string) => voice.slice(PREFIX.length).replace('/', '（') + '）';

const TONES: Array<{ key: 'speed' | 'pitch' | 'intonation'; label: string; min: number; max: number }> = [
  { key: 'speed', label: '语速', min: 0.5, max: 2 },
  { key: 'pitch', label: '音高', min: -0.15, max: 0.15 },
  { key: 'intonation', label: '抑扬', min: 0, max: 2 },
];

/** The VOICEVOX connection, and which engine speaks for each character. */
export const VoicevoxSettings: React.FC<VoicevoxSettingsProps> = ({ config, characters, onChange }) => {
  const [voices, setVoices] = useState<string[]>([]);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const voicevox = config.voicevox;

  const check = async () => {
    setBusy(true);
    setResult(null);
    try {
      const found = (await api.listVoicevoxVoices(voicevox)).voices;
      setVoices(found.map(v => v.voice));
      const missing = [...new Set(Object.values(config.voices))].filter(v => v.startsWith(PREFIX) && !found.some(f => f.voice === v));
      setResult(missing.length
        ? { ok: false, message: `已连接，但没有找到：${missing.map(label).join('、')}` }
        : { ok: true, message: `已连接，共 ${found.length} 种声音` });
    } catch (e) {
      setResult({ ok: false, message: `${e instanceof Error ? e.message : e} 请先打开 VOICEVOX 软件。` });
    } finally {
      setBusy(false);
    }
  };

  const setVoice = (id: string, voice: string) => onChange({ ...config, voices: { ...config.voices, [id]: voice } });

  return (
    <>
      <div className="section-title">VOICEVOX</div>
      <div className="voicevox-row">
        <input
          className="input" value={voicevox.baseUrl} placeholder="http://127.0.0.1:50021" title="VOICEVOX 引擎地址"
          onChange={e => onChange({ ...config, voicevox: { ...voicevox, baseUrl: e.target.value } })}
        />
        <button className="top-button" onClick={check} disabled={busy}><RefreshCw size={12} /> {busy ? '检测中…' : '检测 VOICEVOX'}</button>
      </div>
      {result && (
        <p className={`voicevox-result ${result.ok ? 'ok' : 'bad'}`}>
          {result.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />} {result.message}
        </p>
      )}
      <div className="field-grid three">
        {TONES.map(tone => (
          <div key={tone.key} className="field">
            <label>{tone.label}<span>{Number(voicevox[tone.key]).toFixed(2)}</span></label>
            <input
              type="range" min={tone.min} max={tone.max} step="0.01" value={voicevox[tone.key]}
              onChange={e => onChange({ ...config, voicevox: { ...voicevox, [tone.key]: Number(e.target.value) } })}
            />
          </div>
        ))}
      </div>
      <p className="hint">发布作品时，请按 VOICEVOX 的规定署名，例如“VOICEVOX:青山龍星”。</p>

      <div className="section-title">每个角色用谁的声音</div>
      <div className="field-grid">
        {characters.map(ch => {
          const voice = config.voices?.[ch.id] || '';
          const useVoicevox = voice.startsWith(PREFIX);
          return (
            <div key={ch.id} className="field">
              <label>{ch.name} ({ch.id})</label>
              <div className="voice-row">
                <select
                  className="select" value={useVoicevox ? 'voicevox' : 'irodori'} title="配音引擎"
                  onChange={e => setVoice(ch.id, e.target.value === 'voicevox' ? (voices.includes(FIRST_VOICE) ? FIRST_VOICE : voices[0] || FIRST_VOICE) : 'none')}
                >
                  <option value="irodori">Irodori</option>
                  <option value="voicevox">VOICEVOX</option>
                </select>
                {useVoicevox ? (
                  <select className="select" value={voice} onChange={e => setVoice(ch.id, e.target.value)} title={voices.length ? '' : '先点“检测 VOICEVOX”，才会列出全部声音'}>
                    {[...new Set([voice, ...voices])].map(v => <option key={v} value={v}>{label(v)}</option>)}
                  </select>
                ) : (
                  <input className="input" placeholder="voices/ 下的音源名" value={voice === 'none' ? '' : voice} onChange={e => setVoice(ch.id, e.target.value || 'none')} />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};
