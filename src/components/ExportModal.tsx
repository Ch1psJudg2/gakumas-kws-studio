import React, { useEffect, useRef, useState } from 'react';
import { Download, Film, StopCircle, X } from 'lucide-react';
import { api } from '../lib/api';
import { composeStudioFrame } from '../lib/compositor';
import { createH264Sink, createJpegSink, h264Config } from '../lib/frame-encoder';
import { EXPORT_QUALITIES, exportBitrate, type ExportQualityId } from '../../shared/export-quality.mjs';
import type { UnityStageClient } from '../lib/unity-stage-bridge';
import type { CharacterMeta, KwsProject, StageBridgeAPI } from '../types/project';

const WIDTH = 1920;
const HEIGHT = 1080;
const AUDIO_BITRATE = 256e3;

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  project: KwsProject;
  characters: CharacterMeta[];
  stageBridge: StageBridgeAPI | null;
  unityActive?: boolean;
  unityClient?: UnityStageClient | null;
}

export const ExportModal: React.FC<ExportModalProps> = ({ open, onClose, project, characters, stageBridge, unityActive = false, unityClient = null }) => {
  const [fps, setFps] = useState(project.meta.fps || 60);
  const [encoder, setEncoder] = useState<'auto' | 'nvenc' | 'libx264'>('auto');
  const [quality, setQuality] = useState<ExportQualityId>('standard');
  const [caps, setCaps] = useState<{ found: boolean; version: string; nvenc: boolean } | null>(null);
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [percent, setPercent] = useState(0);
  const [result, setResult] = useState<{ fileName: string; filePath: string; url: string; sizeMB: number; frames: number; encoder: string; elapsedSec: number } | null>(null);
  const [error, setError] = useState('');
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    setResult(null);
    setPercent(0);
    setStatusText('');
    api.exportCapabilities().then(setCaps).catch(() => {});
  }, [open]);

  if (!open) return null;

  const totalDur = Math.max(0.5, project.meta.totalDuration || 1);
  const totalFrames = Math.max(1, Math.ceil(totalDur * fps));

  /** Renders and sends every frame. False when the user stopped it. */
  const renderFrames = async (canvas: HTMLCanvasElement, config: VideoEncoderConfig | null): Promise<Awaited<ReturnType<typeof api.exportFinish>> | null> => {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 合成画布');
    const unity = unityActive ? unityClient : null;
    const started = await api.exportStart({
      projectId: project.id, project, fps, width: WIDTH, height: HEIGHT, encoder, quality,
      imageFormat: unity ? 'png' : config ? 'h264' : 'mjpeg',
    });
    const sid = started.sessionId;
    const send = (data: Blob, frames: number) => api.exportFrame(sid, data, frames);
    const sink = unity ? null : config ? createH264Sink(config, fps, send) : createJpegSink(send);
    const startedAt = performance.now();
    try {
      for (let f = 0; f < totalFrames; f++) {
        if (cancelRef.current) {
          await api.exportCancel(sid).catch(() => {});
          return null;
        }
        const timeSec = f / fps;
        if (unity) {
          await unity.exportFrame(sid, { project, timeSec, characters, frameIndex: f, fps, width: WIDTH, height: HEIGHT });
        } else {
          await composeStudioFrame({
            ctx, project, timeSec, characters, stageBridge,
            playing: false, seek: true, deterministic: true, deltaSec: 1 / fps, fps,
          });
          await sink?.add(canvas, f);
        }

        if (f % 15 === 0 || f === totalFrames - 1) {
          const perFrame = (performance.now() - startedAt) / (f + 1);
          const left = Math.ceil((perFrame * (totalFrames - f - 1)) / 1000);
          setPercent(Math.round(((f + 1) / totalFrames) * 95));
          setStatusText(`第 ${f + 1} / ${totalFrames} 帧 · 每秒 ${Math.round(1000 / perFrame)} 帧${f > fps ? ` · 约剩 ${left >= 60 ? `${Math.floor(left / 60)} 分 ` : ''}${left % 60} 秒` : ''}`);
        }
      }
      await sink?.finish();
      setStatusText('正在混音与封装 MP4...');
      return await api.exportFinish(sid);
    } catch (err) {
      await api.exportCancel(sid).catch(() => {});
      throw err;
    } finally {
      sink?.close();
    }
  };

  const handleStart = async () => {
    setRunning(true);
    setError('');
    setResult(null);
    setPercent(0);
    setStatusText('正在准备编码器...');
    cancelRef.current = false;

    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const useUnity = Boolean(unityActive && unityClient);
    try {
      if (useUnity) unityClient?.resetCache();
      else stageBridge?.setStageSize(WIDTH, HEIGHT);
      const config = useUnity || encoder !== 'auto' ? null : await h264Config(WIDTH, HEIGHT, fps, exportBitrate(quality, fps));
      const done = await renderFrames(canvas, config).catch(err => {
        if (!config || cancelRef.current) throw err;
        // The encoder of the browser can be refused by the graphics card at any time.
        console.warn('[Export] browser encoder failed, using ffmpeg:', err);
        return renderFrames(canvas, null);
      });
      setPercent(done ? 100 : 0);
      setStatusText(done ? '导出完成' : '已取消导出');
      setResult(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!useUnity) stageBridge?.resetStageSize();
      // Gives the memory of the picture back at once.
      canvas.width = canvas.height = 0;
      setRunning(false);
    }
  };

  return (
    <div className="overlay" onClick={running ? undefined : onClose}>
      <div className="modal" style={{ width: 'min(560px, 94vw)' }} onClick={e => e.stopPropagation()}>
        <div className="modal-head">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Film size={15} /> 导出 1080p MP4
          </span>
          <button className="icon-button" onClick={onClose} disabled={running}><X size={15} /></button>
        </div>

        <div className="modal-body">
          <div className="field-grid">
            <div className="field">
              <label>分辨率与帧率</label>
              <select className="select" value={fps} onChange={e => setFps(Number(e.target.value))} disabled={running}>
                <option value={60}>1920×1080 · 60 FPS（推荐）</option>
                <option value={30}>1920×1080 · 30 FPS</option>
              </select>
            </div>
            <div className="field">
              <label>视频编码器</label>
              <select className="select" value={encoder} onChange={e => setEncoder(e.target.value as typeof encoder)} disabled={running}>
                <option value="auto">自动（最快）</option>
                <option value="nvenc" disabled={!caps?.nvenc}>ffmpeg · NVIDIA NVENC</option>
                <option value="libx264">ffmpeg · CPU x264（最小）</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label>画质</label>
            <div className="segmented">
              {EXPORT_QUALITIES.map(q => (
                <button key={q.id} className={quality === q.id ? 'active' : ''} onClick={() => setQuality(q.id)} disabled={running}>{q.label}</button>
              ))}
            </div>
          </div>

          <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 10 }}>
            总帧数：{totalFrames} 帧（{totalDur.toFixed(2)}s） · 预计最大约 {Math.ceil(((exportBitrate(quality, fps) + AUDIO_BITRATE) * totalDur) / 8 / 1048576)} MB · FFmpeg：
            <span style={{ color: caps?.found ? '#8fd1ac' : '#f5a08e', marginLeft: 4 }}>
              {caps?.found ? `已就绪${caps.nvenc ? ' (NVENC)' : ''}` : '未检测到'}
            </span>
          </div>

          {(running || percent > 0) && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5, fontSize: 11.5 }}>
                <span>{statusText}</span>
                <strong>{percent}%</strong>
              </div>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${percent}%` }} />
              </div>
            </div>
          )}

          {error && (
            <div style={{ padding: 9, borderRadius: 4, background: '#3b2422', color: '#f5a08e', marginBottom: 10 }}>
              {error}
            </div>
          )}

          {result && (
            <div style={{ padding: 10, borderRadius: 4, background: '#1c2a24', border: '1px solid #3f6653' }}>
              <div style={{ color: '#9ed9b9', fontWeight: 600, marginBottom: 6 }}>
                导出成功：{result.sizeMB} MB · {result.frames} 帧 · {result.encoder} · {result.elapsedSec}s
              </div>
              <video src={result.url} controls style={{ width: '100%', borderRadius: 4, marginBottom: 8, background: '#000' }} />
              <a className="top-button primary" href={result.url} download={result.fileName} style={{ textDecoration: 'none' }}>
                <Download size={13} /> 下载 MP4
              </a>
            </div>
          )}
        </div>

        <div className="modal-foot">
          {running ? (
            <button className="top-button" onClick={() => { cancelRef.current = true; }}>
              <StopCircle size={13} /> 取消导出
            </button>
          ) : (
            <>
              <button className="top-button" onClick={onClose}>关闭</button>
              <button className="top-button primary" onClick={handleStart} disabled={!caps?.found}>
                <Film size={13} /> 开始导出
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
