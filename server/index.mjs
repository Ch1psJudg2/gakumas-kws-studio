// Gakumas KWS Studio Local Server (127.0.0.1:4180)
// Serves: R2 Disk Cache, Project Store, Irodori-TTS Adapter, Media Library,
// DMM Read-Only Scanner, FFmpeg 1080p MP4 Export, and Static Studio Frontend.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

import { createDmmScanner } from './dmm-scanner.mjs';
import { createExportService, resolveFfmpegPath } from './export-service.mjs';
import { compileScriptToProject, createProjectStore, reflowProject, validateProject } from './project-store.mjs';
import { createThumbnails } from './backgrounds.mjs';
import { importFile } from './media-import.mjs';
import { createR2CacheMirror } from './r2-cache.mjs';
import { mediaKind } from '../shared/clips.mjs';
import { createTranslateService } from './translate-service.mjs';
import { createTtsService, orderBeatsForBatchSynthesis } from './tts-service.mjs';
import { createUnityHostService } from './unity-host-service.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.KWS_PORT || process.env.PORT || 4180);

const dirs = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  distDir: path.join(ROOT, 'dist'),
  engineDir: path.join(ROOT, 'public', 'engine'),
  configDir: path.join(ROOT, 'config'),
  projectsDir: path.join(ROOT, 'projects'),
  mediaDir: path.join(ROOT, 'media'),
  cacheDir: path.join(ROOT, 'cache', 'r2'),
  exportsDir: path.join(ROOT, 'exports'),
  toolsDir: path.join(ROOT, 'tools'),
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.vmd': 'application/octet-stream',
  '.obj': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const ttsService = createTtsService({ configDir: dirs.configDir, projectsDir: dirs.projectsDir });
const translateService = createTranslateService({
  configDir: dirs.configDir,
  getCharacters: () => ttsService.getCharacters(),
  getPronunciation: () => ttsService.getPronunciation(),
});
const r2Cache = createR2CacheMirror({
  engineDir: dirs.engineDir,
  cacheDir: dirs.cacheDir,
  getLocalActorPackDir: () => ttsService.getConfig().localActorPackDir || '',
});
const projectStore = createProjectStore({
  projectsDir: dirs.projectsDir,
  engineDir: dirs.engineDir,
  configDir: dirs.configDir,
  mediaDir: dirs.mediaDir,
  getLocalActorPackDir: () => ttsService.getConfig().localActorPackDir || '',
});
const exportService = createExportService({
  exportsDir: dirs.exportsDir,
  projectsDir: dirs.projectsDir,
  mediaDir: dirs.mediaDir,
  getTtsConfig: () => ttsService.getConfig(),
});
let thumbFfmpeg = { configured: null, path: '' };
const backgroundThumbnail = createThumbnails({
  dir: path.join(dirs.cacheDir, '..', 'thumbs'),
  ensureCached: key => r2Cache.ensureCached(key),
  getFfmpegPath: async () => {
    const configured = ttsService.getConfig().ffmpegPath || 'ffmpeg';
    if (!thumbFfmpeg.path || thumbFfmpeg.configured !== configured) {
      thumbFfmpeg = { configured, path: (await resolveFfmpegPath(configured)).path };
    }
    return thumbFfmpeg.path;
  },
});
const dmmScanner = createDmmScanner({ toolsDir: dirs.toolsDir, mediaDir: dirs.mediaDir });
const unityHost = createUnityHostService({ rootDir: ROOT });

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function readBody(req, maxBytes = 32 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req, maxBytes = 16 * 1024 * 1024) {
  const buf = await readBody(req, maxBytes);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

async function serveStaticFile(req, res, filePath) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ['.html', '.js', '.mjs', '.css', '.json'].includes(ext) ? 'no-cache' : 'public, max-age=300',
      'Accept-Ranges': 'bytes',
    };
    // Videos can only be sought when parts of the file can be asked for.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2]) && stat.size) {
      const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
        return true;
      }
      res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
      if (req.method === 'HEAD') res.end();
      else pipeline(fs.createReadStream(filePath, { start, end }), res).catch(() => {});
      return true;
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req.method === 'HEAD') res.end();
    else pipeline(fs.createReadStream(filePath), res).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function safeSubPath(baseDir, rawRel) {
  let decoded;
  try { decoded = decodeURIComponent(rawRel); } catch { return ''; }
  const clean = decoded.replace(/^\/+/, '').replaceAll('\\', '/');
  if (clean.split('/').some(seg => !seg || seg === '.' || seg === '..')) return '';
  const resolved = path.resolve(baseDir, ...clean.split('/'));
  const rel = path.relative(baseDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return resolved;
}

const server = http.createServer(async (req, res) => {
  try {
    // Allow local dev origin cleanly
    const origin = req.headers.origin;
    if (origin && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    // 1. R2 Local Disk Cache Mirror
    if (await r2Cache.handle(req, res)) return;

    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const p = url.pathname;

    // 2. Health & Capabilities
    if (p === '/api/health' && req.method === 'GET') {
      const [r2Stats, exportCaps] = await Promise.all([r2Cache.getStats(), exportService.getCapabilities()]);
      return sendJson(res, 200, { ok: true, port: PORT, r2: r2Stats, export: exportCaps, ttsMode: ttsService.getConfig().mode, unity: unityHost.getStatus() });
    }

    // 2b. Native Unity 6 (D3D11) Stage Host API
    if (p === '/api/unity/status' && req.method === 'GET') {
      return sendJson(res, 200, unityHost.getStatus());
    }
    if (p === '/api/unity/attach' && req.method === 'POST') {
      const body = await readJson(req);
      const status = await unityHost.start({ hwnd: body.hwnd || '' });
      return sendJson(res, 200, status);
    }
    if (p === '/api/unity/bounds' && req.method === 'POST') {
      const body = await readJson(req);
      const result = await unityHost.setBounds(body);
      return sendJson(res, result?.ok === false ? 503 : 200, result);
    }
    if (p === '/api/unity/frame' && req.method === 'POST') {
      const body = await readJson(req, 8 * 1024 * 1024);
      const result = await unityHost.sendFrame(body);
      return sendJson(res, result?.ok === false ? 503 : 200, result);
    }
    if (p === '/api/unity/export-frame' && req.method === 'POST') {
      const body = await readJson(req, 8 * 1024 * 1024);
      if (!body.sessionId) return sendJson(res, 400, { error: '缺少 sessionId' });
      const png = await unityHost.captureFrame(body, Number(body.width) || 1920, Number(body.height) || 1080);
      const written = await exportService.writeFrame(body.sessionId, png);
      return sendJson(res, 200, written);
    }
    if (p === '/api/unity/stop' && req.method === 'POST') {
      await unityHost.stop();
      return sendJson(res, 200, unityHost.getStatus());
    }

    // 3. Unified Asset Catalog
    if (p === '/api/catalog' && req.method === 'GET') {
      return sendJson(res, 200, projectStore.getServerCatalog());
    }
    if (p === '/api/backgrounds/thumb' && req.method === 'GET') {
      const src = String(url.searchParams.get('src') || '');
      const file = /^\/media\/(external|backgrounds)\//.test(src) && mediaKind(src) === 'image' ? safeSubPath(dirs.mediaDir, src.slice('/media/'.length)) : '';
      if (file && fs.existsSync(file) && await serveStaticFile(req, res, await backgroundThumbnail.ofFile(file))) return;
      return sendJson(res, 404, { error: '没有这张背景' });
    }
    const thumbMatch = p.match(/^\/api\/backgrounds\/thumb\/([^/]+)\.jpg$/);
    if (thumbMatch && req.method === 'GET') {
      if (await serveStaticFile(req, res, await backgroundThumbnail(thumbMatch[1]))) return;
      return sendJson(res, 404, { error: '没有这张背景' });
    }

    // 4. Projects CRUD + Reflow + Validate + Script Compile
    if (p === '/api/projects' && req.method === 'GET') {
      return sendJson(res, 200, { projects: await projectStore.listProjects() });
    }
    if (p === '/api/projects' && req.method === 'POST') {
      const body = await readJson(req);
      const saved = await projectStore.saveProject(body.id || body.meta?.title, body);
      return sendJson(res, 200, { project: saved });
    }
    if (p === '/api/projects/compile' && req.method === 'POST') {
      const body = await readJson(req);
      const chars = ttsService.getCharacters();
      let existing = null;
      if (body.mergeProjectId) {
        existing = await projectStore.getProject(body.mergeProjectId).catch(() => null);
      }
      const compiled = compileScriptToProject(body.script || '', {
        title: body.title || existing?.meta?.title || '新建怪文书',
        characters: chars,
        existingProject: existing,
      });
      if (body.save) {
        const saved = await projectStore.saveProject(body.projectId || compiled.id, compiled);
        return sendJson(res, 200, { project: saved });
      }
      return sendJson(res, 200, { project: compiled });
    }

    const projMatch = p.match(/^\/api\/projects\/([^/]+)(?:\/(validate|reflow))?$/);
    if (projMatch) {
      const projectId = decodeURIComponent(projMatch[1]);
      const action = projMatch[2] || '';
      if (!action && req.method === 'GET') {
        const proj = await projectStore.getProject(projectId);
        return sendJson(res, 200, { project: proj });
      }
      if (!action && req.method === 'PUT') {
        const body = await readJson(req);
        const saved = await projectStore.saveProject(projectId, body);
        return sendJson(res, 200, { project: saved });
      }
      if (!action && req.method === 'DELETE') {
        return sendJson(res, 200, await projectStore.deleteProject(projectId));
      }
      if (action === 'reflow' && req.method === 'POST') {
        const body = await readJson(req);
        const doc = body.beats ? body : await projectStore.getProject(projectId);
        const reflowed = reflowProject(doc);
        if (body.save !== false) await projectStore.saveProject(projectId, reflowed);
        return sendJson(res, 200, { project: reflowed });
      }
      if (action === 'validate' && req.method === 'POST') {
        const body = await readJson(req);
        const doc = body.beats ? body : await projectStore.getProject(projectId);
        const result = validateProject(doc, {
          characters: ttsService.getCharacters(),
          pronunciationRules: ttsService.getPronunciation().rules,
        });
        return sendJson(res, 200, result);
      }
    }

    // 5. Irodori-TTS API
    if (p === '/api/tts/config' && req.method === 'GET') {
      return sendJson(res, 200, {
        config: ttsService.getConfig(),
        characters: ttsService.getCharacters(),
        pronunciationCount: ttsService.getPronunciation().rules.length,
      });
    }
    if (p === '/api/tts/config' && req.method === 'PUT') {
      const body = await readJson(req);
      const saved = await ttsService.saveConfig(body);
      return sendJson(res, 200, { config: saved });
    }
    if (p === '/api/tts/pronunciation' && req.method === 'GET') {
      return sendJson(res, 200, ttsService.getPronunciation());
    }
    if (p === '/api/tts/pronunciation' && req.method === 'PUT') {
      const body = await readJson(req);
      return sendJson(res, 200, await ttsService.savePronunciation(body.rules || []));
    }
    if (p === '/api/tts/test' && req.method === 'POST') {
      const body = await readJson(req);
      return sendJson(res, 200, await ttsService.testConnection(body.config || null));
    }
    if (p === '/api/tts/voicevox/voices' && req.method === 'POST') {
      return sendJson(res, 200, { voices: await ttsService.listVoicevox((await readJson(req)).config) });
    }
    if (p === '/api/tts/synthesize' && req.method === 'POST') {
      const body = await readJson(req);
      const resTts = await ttsService.synthesizeLine(body);
      return sendJson(res, 200, resTts);
    }
    if (p === '/api/tts/batch' && req.method === 'POST') {
      const body = await readJson(req);
      const projectId = body.projectId;
      if (!projectId) return sendJson(res, 400, { error: '缺少 projectId' });
      const project = body.project || await projectStore.getProject(projectId);
      const beatIds = Array.isArray(body.beatIds) && body.beatIds.length ? new Set(body.beatIds) : null;
      const beats = project.beats || [];
      const eligible = beats.filter(beat => {
        if (beatIds && !beatIds.has(beat.id)) return false;
        if (beat.speaker === 'narrator' && !beat.ttsText) return false;
        return Boolean(String(beat.ttsText || beat.text || '').trim());
      });
      const resultByBeatId = new Map();

      for (const beat of orderBeatsForBatchSynthesis(eligible)) {
        try {
          const r = await ttsService.synthesizeLine({
            projectId,
            beatId: beat.id,
            speaker: beat.speaker,
            displayText: beat.text,
            ttsText: beat.ttsText,
            caption: beat.irodoriCaption,
            force: Boolean(body.force),
            modeOverride: body.modeOverride || null,
          });
          beat.voice = {
            status: r.mocked ? 'mock' : 'ready',
            audioRelPath: r.audioRelPath,
            audioUrl: r.audioUrl,
            durationSec: r.durationSec,
            lipCurve: r.lipCurve,
            fingerprint: r.fingerprint,
            mocked: r.mocked,
            spokenText: r.spokenText,
            voiceId: r.voiceId,
          };
          resultByBeatId.set(beat.id, { beatId: beat.id, ok: true, durationSec: r.durationSec, mocked: r.mocked, cached: r.cached });
        } catch (err) {
          beat.voice = { ...(beat.voice || {}), status: 'error', error: err?.message || String(err) };
          resultByBeatId.set(beat.id, { beatId: beat.id, ok: false, error: err?.message || String(err) });
        }
      }
      const results = eligible.map(b => resultByBeatId.get(b.id));

      const saved = await projectStore.saveProject(projectId, reflowProject(project));
      return sendJson(res, 200, { project: saved, results });
    }

    // 5b. Chinese -> Japanese lines
    if (p === '/api/translate/config' && req.method === 'GET') {
      return sendJson(res, 200, { config: translateService.getConfig() });
    }
    if (p === '/api/translate/config' && req.method === 'PUT') {
      return sendJson(res, 200, { config: await translateService.saveConfig(await readJson(req)) });
    }
    if (p === '/api/translate/models' && req.method === 'POST') {
      return sendJson(res, 200, { models: await translateService.listModels(await readJson(req)) });
    }
    if (p === '/api/translate/test' && req.method === 'POST') {
      return sendJson(res, 200, await translateService.test(await readJson(req)));
    }
    if (p === '/api/translate' && req.method === 'POST') {
      return sendJson(res, 200, await translateService.translate(await readJson(req)));
    }

    // 6. Media Library (List + Upload)
    if (p === '/api/media' && req.method === 'GET') {
      return sendJson(res, 200, { media: await projectStore.listMedia() });
    }
    const uploadMatch = p.match(/^\/api\/media\/(backgrounds|props|bgm|sfx)\/upload$/);
    if (uploadMatch && req.method === 'POST') {
      const group = uploadMatch[1];
      const rawName = decodeURIComponent(url.searchParams.get('name') || `asset-${Date.now()}`);
      const safeName = path.basename(rawName).replace(/[\\/:*?"<>|]/g, '_');
      const data = await readBody(req, 64 * 1024 * 1024);
      const dir = path.join(dirs.mediaDir, group);
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(path.join(dir, safeName), data);
      return sendJson(res, 200, {
        name: safeName,
        url: `/media/${group}/${encodeURIComponent(safeName)}`,
      });
    }

    // Files chosen in or dropped into the editor: written straight to disk, videos can be large
    const importMatch = p.match(/^\/api\/media\/(external|backgrounds)\/import$/);
    if (importMatch && req.method === 'POST') {
      const group = importMatch[1];
      const { path: rel, ...asset } = await importFile({
        stream: req,
        dir: path.join(dirs.mediaDir, group),
        name: url.searchParams.get('name'),
        ...(group === 'backgrounds' ? { folder: url.searchParams.get('folder') || '', kinds: ['image'] } : {}),
      });
      return sendJson(res, 200, { ...asset, url: `/media/${group}/${rel}` });
    }
    const ownMatch = p.match(/^\/media\/(external|backgrounds)\//);
    if (ownMatch && req.method === 'DELETE') {
      const base = path.join(dirs.mediaDir, ownMatch[1]);
      const file = safeSubPath(base, p.slice(ownMatch[0].length));
      if (!file) return sendJson(res, 400, { error: '文件名无效' });
      const users = await projectStore.projectsUsing(p);
      if (users.length) return sendJson(res, 409, { error: `还在工程“${users[0]}”里使用，请先在那里换掉并保存` });
      await fsp.rm(file, { force: true });
      // Removes the category with its last picture; a folder that is not empty stays.
      if (path.dirname(file) !== base) await fsp.rmdir(path.dirname(file)).catch(() => {});
      return sendJson(res, 200, { deleted: p });
    }

    // 7. DMM PC Game Read-Only Scanner
    if (p === '/api/dmm/scan' && req.method === 'POST') {
      const body = await readJson(req);
      const gameDir = body.gameDir || ttsService.getConfig().dmmGameDir;
      if (body.gameDir) await ttsService.saveConfig({ dmmGameDir: body.gameDir });
      return sendJson(res, 200, await dmmScanner.scan(gameDir));
    }
    if (p === '/api/dmm/extract-bg' && req.method === 'POST') {
      const body = await readJson(req);
      const gameDir = body.gameDir || ttsService.getConfig().dmmGameDir;
      return sendJson(res, 200, await dmmScanner.extractBackgrounds(gameDir, Number(body.limit) || 30));
    }

    // 8. FFmpeg 1080p MP4 Export
    if (p === '/api/export/capabilities' && req.method === 'GET') {
      return sendJson(res, 200, await exportService.getCapabilities());
    }
    if (p === '/api/export/start' && req.method === 'POST') {
      const body = await readJson(req);
      const proj = body.project || (body.projectId ? await projectStore.getProject(body.projectId) : null);
      if (!proj) return sendJson(res, 400, { error: '缺少工程数据' });
      const resStart = await exportService.startSession({
        projectId: body.projectId || proj.id,
        project: reflowProject(proj),
        fps: Number(body.fps) || 30,
        width: Number(body.width) || 1920,
        height: Number(body.height) || 1080,
        encoder: body.encoder || ttsService.getConfig().exportEncoder || 'auto',
        imageFormat: body.imageFormat || 'mjpeg',
        quality: body.quality,
      });
      return sendJson(res, 200, resStart);
    }
    const expFrameMatch = p.match(/^\/api\/export\/([^/]+)\/(frame|finish|cancel)$/);
    if (expFrameMatch && req.method === 'POST') {
      const sid = decodeURIComponent(expFrameMatch[1]);
      const action = expFrameMatch[2];
      if (action === 'frame') {
        const buf = await readBody(req, 16 * 1024 * 1024);
        const frames = Math.max(1, Math.floor(Number(url.searchParams.get('frames'))) || 1);
        return sendJson(res, 200, await exportService.writeFrame(sid, buf, frames));
      }
      if (action === 'finish') {
        return sendJson(res, 200, await exportService.finishSession(sid));
      }
      if (action === 'cancel') {
        return sendJson(res, 200, await exportService.cancelSession(sid));
      }
    }

    // 9. Static file serving: /media/*, /projects-files/*, /exports/*, /engine/*, /presets/*, dist/*
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p.startsWith('/media/')) {
        const f = safeSubPath(dirs.mediaDir, p.slice('/media/'.length));
        if (f && await serveStaticFile(req, res, f)) return;
      }
      if (p.startsWith('/projects-files/')) {
        const f = safeSubPath(dirs.projectsDir, p.slice('/projects-files/'.length));
        if (f && await serveStaticFile(req, res, f)) return;
      }
      if (p.startsWith('/exports/')) {
        const f = safeSubPath(dirs.exportsDir, p.slice('/exports/'.length));
        if (f && await serveStaticFile(req, res, f)) return;
      }
      // Serve public/ files (including /engine/* and /presets/*)
      const pubFile = safeSubPath(dirs.publicDir, p);
      if (pubFile && await serveStaticFile(req, res, pubFile)) return;

      // Serve built dist/ SPA files
      const distFile = p === '/' ? path.join(dirs.distDir, 'index.html') : safeSubPath(dirs.distDir, p);
      if (distFile && await serveStaticFile(req, res, distFile)) return;

      // SPA fallback to dist/index.html
      const fallback = path.join(dirs.distDir, 'index.html');
      if (fs.existsSync(fallback) && !p.startsWith('/api/')) {
        if (await serveStaticFile(req, res, fallback)) return;
      }
    }

    sendJson(res, 404, { error: `Not Found: ${p}` });
  } catch (err) {
    const status = err?.status || 500;
    console.error('[KWS Server Error]', err);
    if (!res.headersSent) {
      sendJson(res, status, { error: err?.message || 'Internal Server Error', code: err?.code });
    }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n✨ 初星怪文书工坊 (Gakumas KWS Studio) 本地服务已启动`);
  console.log(`   地址: http://127.0.0.1:${PORT}/`);
  console.log(`   R2 缓存目录: ${dirs.cacheDir}`);
  console.log(`   工程目录: ${dirs.projectsDir}\n`);
});
