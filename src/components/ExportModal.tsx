import React, { useEffect, useRef, useState } from 'react';
import { Download, Film, StopCircle, X } from 'lucide-react';
import { api } from '../lib/api';
import { composeStudioFrame } from '../lib/compositor';
import type { UnityStageClient } from '../lib/unity-stage-bridge';
import type { CharacterMeta, KwsProject, StageBridgeAPI } from '../types/project';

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

  const handleStart = async () => {
    setRunning(true);
    setError('');
    setResult(null);
    setPercent(0);
    cancelRef.current = false;

    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setError('无法创建 2D 合成画布');
      setRunning(false);
      return;
    }

    let sid = '';
    const useUnity = Boolean(unityActive && unityClient);
    try {
      setStatusText(useUnity ? '正在启动 FFmpeg (Unity 原生 PNG 管道)...' : '正在启动 FFmpeg 编码...');
      const started = await api.exportStart({
        projectId: project.id,
        project,
        fps,
        width: 1920,
        height: 1080,
        encoder,
        imageFormat: useUnity ? 'png' : 'mjpeg',
      });
      sid = started.sessionId;
      if (useUnity) unityClient?.resetCache();
      else stageBridge?.setStageSize(1920, 1080);

      for (let f = 0; f < totalFrames; f++) {
        if (cancelRef.current) {
          await api.exportCancel(sid).catch(() => {});
          setStatusText('已取消导出');
          setRunning(false);
          if (!useUnity) stageBridge?.resetStageSize();
          return;
        }
        const timeSec = f / fps;
        if (useUnity && unityClient) {
          await unityClient.exportFrame(sid, {
            project,
            timeSec,
            characters,
            frameIndex: f,
            fps,
            width: 1920,
            height: 1080,
          });
        } else {
          await composeStudioFrame({
            ctx,
            project,
            timeSec,
            characters,
            stageBridge,
            playing: false,
            seek: true,
            deterministic: true,
            deltaSec: 1 / fps,
            fps,
          });

          const blob = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(b => (b ? resolve(b) : reject(new Error('帧编码失败'))), 'image/jpeg', 0.94);
          });
          await api.exportFrame(sid, blob);
        }

        if (f % 3 === 0 || f === totalFrames - 1) {
          setPercent(Math.round(((f + 1) / totalFrames) * 92));
          setStatusText(`${useUnity ? 'Unity 原生' : '逐帧'}渲染 (${started.encoder})：${f + 1} / ${totalFrames} 帧`);
        }
      }

      setPercent(95);
      setStatusText('正在混音与封装 MP4...');
      const done = await api.exportFinish(sid);
      setPercent(100);
      setStatusText('导出完成');
      setResult(done);
    } catch (err) {
      if (sid) await api.exportCancel(sid).catch(() => {});
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      stageBridge?.resetStageSize();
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
                <option value="auto">自动（{caps?.nvenc ? 'RTX NVENC' : 'libx264'}）</option>
                <option value="nvenc" disabled={!caps?.nvenc}>NVIDIA h264_nvenc</option>
                <option value="libx264">CPU libx264</option>
              </select>
            </div>
          </div>

          <div style={{ fontSize: 11.5, color: 'var(--muted)', marginBottom: 10 }}>
            总帧数：{totalFrames} 帧（{totalDur.toFixed(2)}s） · FFmpeg：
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
