import type { CatalogData, KwsProject, MediaAsset, MediaLibrary, ProjectSummary, TranslateConfig, TtsConfig } from '../types/project';

export class ApiError extends Error {
  constructor(message: string, readonly code = '') {
    super(message);
  }
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  }).catch(error => {
    if (init?.signal?.aborted) throw error;
    throw new ApiError('工坊的后台服务没有响应，可能已经关掉了。请重新启动工坊，再刷新页面。', 'studio-offline');
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error, code } = data as { error?: string; code?: string };
    throw new ApiError(error || `HTTP ${res.status}`, code);
  }
  return data as T;
}

type TranslatePatch = Partial<Pick<TranslateConfig, 'baseUrl' | 'model' | 'notes'>> & { apiKey?: string };

export const api = {
  health: () => jsonFetch<{
    ok: boolean;
    port: number;
    r2: {
      files: number;
      totalMB: number;
      cacheDir: string;
      r2Base: string;
      localPack?: { enabled: boolean; dir: string; idols: Array<{ id: string; name: string }>; motionCount: number; fileCount: number };
    };
    export: { found: boolean; path: string; version: string; nvenc: boolean };
    ttsMode: string;
  }>('/api/health'),

  getCatalog: () => jsonFetch<CatalogData>('/api/catalog'),
  getMedia: () => jsonFetch<{ media: MediaLibrary }>('/api/media'),

  uploadMedia: async (group: 'backgrounds' | 'props' | 'bgm' | 'sfx', file: File) => {
    const buf = await file.arrayBuffer();
    const res = await fetch(`/api/media/${group}/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: buf,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `上传失败 HTTP ${res.status}`);
    return data as { name: string; url: string };
  },

  importMedia: async (file: File) => {
    const res = await fetch(`/api/media/external/import?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `导入失败 HTTP ${res.status}`);
    return data as MediaAsset;
  },
  importBackground: async (file: File, folder: string) => {
    const query = new URLSearchParams({ name: file.name, folder });
    const res = await fetch(`/api/media/backgrounds/import?${query}`, { method: 'POST', body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `导入失败 HTTP ${res.status}`);
    return data as MediaAsset & { known: boolean };
  },
  deleteMedia: (url: string) => jsonFetch<{ deleted: string }>(url, { method: 'DELETE' }),

  listProjects: () => jsonFetch<{ projects: ProjectSummary[] }>('/api/projects'),
  getProject: (id: string) => jsonFetch<{ project: KwsProject }>(`/api/projects/${encodeURIComponent(id)}`),
  saveProject: (id: string, doc: KwsProject) =>
    jsonFetch<{ project: KwsProject }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(doc),
    }),
  createProject: (doc: Partial<KwsProject>) =>
    jsonFetch<{ project: KwsProject }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(doc),
    }),
  deleteProject: (id: string) =>
    jsonFetch<{ deleted: string }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  reflowProject: (id: string, doc?: KwsProject) =>
    jsonFetch<{ project: KwsProject }>(`/api/projects/${encodeURIComponent(id)}/reflow`, {
      method: 'POST',
      body: JSON.stringify(doc || {}),
    }),
  validateProject: (id: string, doc?: KwsProject) =>
    jsonFetch<{ valid: boolean; errors: string[]; warnings: string[]; stats: Record<string, number> }>(
      `/api/projects/${encodeURIComponent(id)}/validate`,
      { method: 'POST', body: JSON.stringify(doc || {}) }
    ),
  compileScript: (payload: { script: string; title?: string; mergeProjectId?: string; save?: boolean; projectId?: string }) =>
    jsonFetch<{ project: KwsProject }>('/api/projects/compile', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getTtsConfig: () =>
    jsonFetch<{ config: TtsConfig; characters: CatalogData['characters']; pronunciationCount: number }>('/api/tts/config'),
  saveTtsConfig: (patch: Partial<TtsConfig>) =>
    jsonFetch<{ config: TtsConfig }>('/api/tts/config', { method: 'PUT', body: JSON.stringify(patch) }),
  testTts: (config?: Partial<TtsConfig>) =>
    jsonFetch<{ ok: boolean; mode: string; protocol?: string; message: string; models?: string[] }>('/api/tts/test', {
      method: 'POST',
      body: JSON.stringify({ config }),
    }),
  listVoicevoxVoices: (config?: Partial<TtsConfig['voicevox']>) =>
    jsonFetch<{ voices: Array<{ voice: string; name: string; style: string }> }>('/api/tts/voicevox/voices', { method: 'POST', body: JSON.stringify({ config }) }),
  synthesizeLine: (payload: {
    projectId: string;
    beatId: string;
    speaker: string;
    displayText: string;
    ttsText: string;
    caption: string;
    force?: boolean;
  }, signal?: AbortSignal) =>
    jsonFetch<{
      audioRelPath: string;
      audioUrl: string;
      durationSec: number;
      lipCurve: number[];
      fingerprint: string;
      mocked: boolean;
      spokenText: string;
      voiceId: string;
      cached: boolean;
    }>('/api/tts/synthesize', { method: 'POST', body: JSON.stringify(payload), signal }),

  getPronunciation: () => jsonFetch<{ rules: Array<{ from: string; to: string }> }>('/api/tts/pronunciation'),

  getTranslateConfig: () => jsonFetch<{ config: TranslateConfig }>('/api/translate/config'),
  saveTranslateConfig: (patch: TranslatePatch) =>
    jsonFetch<{ config: TranslateConfig }>('/api/translate/config', { method: 'PUT', body: JSON.stringify(patch) }),
  listTranslateModels: (patch: TranslatePatch) =>
    jsonFetch<{ models: string[] }>('/api/translate/models', { method: 'POST', body: JSON.stringify(patch) }),
  testTranslate: (patch: TranslatePatch) =>
    jsonFetch<{ zh: string; ja: string; spoken: string; notes: string[] }>('/api/translate/test', { method: 'POST', body: JSON.stringify(patch) }),
  translate: (payload: { beats: KwsProject['beats']; beatIds: string[] }, signal?: AbortSignal) =>
    jsonFetch<{ results: Array<{ beatId: string; text: string; ja: string; notes: string[] }>; missing: number; error: string }>('/api/translate', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        beatIds: payload.beatIds,
        beats: payload.beats.map(({ id, speaker, text, ttsText, actors }) => ({ id, speaker, text, ttsText, actors: actors.map(a => ({ id: a.id })) })),
      }),
    }),

  scanDmm: (gameDir: string) =>
    jsonFetch<{
      ok: boolean;
      error?: string;
      gameDir?: string;
      hasUnityPy?: boolean;
      counts?: Record<string, number>;
    }>('/api/dmm/scan', { method: 'POST', body: JSON.stringify({ gameDir }) }),
  extractDmmBackgrounds: (gameDir: string, limit = 30) =>
    jsonFetch<{ ok: boolean; error?: string; exportedCount?: number; outDir?: string }>('/api/dmm/extract-bg', {
      method: 'POST',
      body: JSON.stringify({ gameDir, limit }),
    }),

  exportCapabilities: () =>
    jsonFetch<{ found: boolean; path: string; version: string; nvenc: boolean }>('/api/export/capabilities'),
  exportStart: (payload: { projectId: string; project: KwsProject; fps: number; width: number; height: number; encoder?: string; quality?: string; imageFormat?: 'mjpeg' | 'png' | 'h264' }) =>
    jsonFetch<{ sessionId: string; encoder: string }>('/api/export/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exportFrame: async (sessionId: string, blob: Blob, frames = 1) => {
    const res = await fetch(`/api/export/${encodeURIComponent(sessionId)}/frame?frames=${frames}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `帧上传失败 HTTP ${res.status}`);
    }
    return res.json();
  },
  exportFinish: (sessionId: string) =>
    jsonFetch<{
      fileName: string;
      filePath: string;
      url: string;
      sizeMB: number;
      frames: number;
      encoder: string;
      elapsedSec: number;
    }>(`/api/export/${encodeURIComponent(sessionId)}/finish`, { method: 'POST', body: '{}' }),
  exportCancel: (sessionId: string) =>
    jsonFetch<{ ok: boolean }>(`/api/export/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST', body: '{}' }),
};
