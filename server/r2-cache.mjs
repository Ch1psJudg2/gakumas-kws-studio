// Three-Tier Local Asset Resolver for Gakumas KWS Studio:
//   Tier 1: Read-only Kotone3D-YMM4 GakumasActors local pack (4 idols, 97 textures, 1170 VMD motions, facial effects)
//   Tier 2: Local disk R2 cache (cache/r2/<key>)
//   Tier 3: Cloudflare R2 CDN fallback with multi-connection curl Range + proxy auto-detect and atomic disk caching

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CURL_EXE = 'C:\\Windows\\System32\\curl.exe';
const HAS_CURL = fs.existsSync(CURL_EXE);
const RANGE_CHUNK_THRESHOLD = 1536 * 1024;
const RANGE_PART_COUNT = 6;
// One costume is ~17 files, and a big file is split into RANGE_PART_COUNT
// transfers. Started all at once they overwhelm a local proxy and time out.
const MAX_PARALLEL_TRANSFERS = 8;
const DOWNLOAD_ATTEMPTS = 3;
const CONNECT_TIMEOUT_SEC = 10;

const PREFIXES = ['/engine/library/file/', '/library/file/'];
const MIME_BY_EXT = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.vmd': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.json': 'application/json; charset=utf-8',
  '.obj': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.bin': 'application/octet-stream',
};

/** Runs at most `limit` jobs at a time; the rest wait in order. */
export function createLimiter(limit) {
  let active = 0;
  const waiting = [];
  // A finished job hands its place straight to the next in line, so a newcomer
  // cannot slip in between.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  };
  return async job => {
    if (active >= limit) await new Promise(resolve => waiting.push(resolve));
    else active += 1;
    try {
      return await job();
    } finally {
      release();
    }
  };
}

/** Byte sizes of every exported costume file, keyed like resource-manifest.json. */
export function outfitAssetSizes(manifest) {
  const sizes = new Map();
  const prefix = String(manifest?.r2Prefix || 'outfits').replace(/^\/+|\/+$/g, '');
  for (const outfit of manifest?.outfits || []) {
    const base = `${prefix}/${outfit.key}`;
    if (outfit.glb) sizes.set(`${base}/${outfit.key}.glb`, Number(outfit.glb[0]) || 0);
    for (const [file, size] of outfit.tex || []) sizes.set(`${base}/Texture2D/${file}`, Number(size) || 0);
    if (outfit.profile) sizes.set(outfit.profile[0], Number(outfit.profile[1]) || 0);
  }
  return sizes;
}

/** Retries a failed download. A missing file (404) is final and not retried. */
export async function withRetries(attempt, { attempts = DOWNLOAD_ATTEMPTS, delayMs = 800 } = {}) {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt(n);
    } catch (error) {
      if (error?.status === 404 || n >= attempts) throw error;
      await new Promise(resolve => setTimeout(resolve, delayMs * n));
    }
  }
}

export function createR2CacheMirror({ engineDir, cacheDir, getLocalActorPackDir }) {
  const libPath = path.join(engineDir, 'library.json');
  const library = JSON.parse(fs.readFileSync(libPath, 'utf8'));
  const manifestPath = path.join(engineDir, 'resource-manifest.json');
  const manifestAssets = fs.existsSync(manifestPath)
    ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')).assets || {})
    : {};
  const outfitManifestPath = path.join(engineDir, 'outfit-manifest.json');
  const outfitSizes = fs.existsSync(outfitManifestPath)
    ? outfitAssetSizes(JSON.parse(fs.readFileSync(outfitManifestPath, 'utf8')))
    : new Map();
  const transfer = createLimiter(MAX_PARALLEL_TRANSFERS);
  const r2Base = String(library?.r2?.baseUrl || 'https://pub-2e2f5c45d3714278ab051f56652e15a6.r2.dev').replace(/\/+$/, '');
  const inFlight = new Map();

  let cachedProxyUrl = null;
  let proxyCheckedAt = 0;

  async function detectProxyUrl() {
    const envProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy || '';
    if (envProxy) return envProxy;
    const now = Date.now();
    if (now - proxyCheckedAt < 30000 && cachedProxyUrl !== null) return cachedProxyUrl;
    proxyCheckedAt = now;
    cachedProxyUrl = await new Promise(resolve => {
      const sock = net.connect(7897, '127.0.0.1');
      let done = false;
      const finish = ok => {
        if (done) return;
        done = true;
        sock.destroy();
        resolve(ok ? 'http://127.0.0.1:7897' : '');
      };
      sock.setTimeout(400, () => finish(false));
      sock.once('connect', () => finish(true));
      sock.once('error', () => finish(false));
    });
    return cachedProxyUrl;
  }

  async function runCurlDownload(remoteUrl, outPath, { proxyUrl = '', range = '', timeoutSec = 90 } = {}) {
    const args = ['--fail', '--silent', '--show-error', '--location',
      '--connect-timeout', String(CONNECT_TIMEOUT_SEC), '--max-time', String(timeoutSec)];
    if (proxyUrl) args.push('-x', proxyUrl);
    if (range) args.push('--range', range);
    args.push('-o', outPath, remoteUrl);
    await transfer(() => execFileAsync(CURL_EXE, args, { windowsHide: true, timeout: (timeoutSec + 5) * 1000 }))
      .catch(error => {
        if (/returned error: 404\b/.test(error?.stderr || error?.message || '')) error.status = 404;
        throw error;
      });
  }

  async function downloadRangedCurl(remoteUrl, tmpPath, expectedSize, proxyUrl) {
    const partSize = Math.ceil(expectedSize / RANGE_PART_COUNT);
    const partPaths = [];
    const jobs = [];
    for (let i = 0; i < RANGE_PART_COUNT; i++) {
      const start = i * partSize;
      if (start >= expectedSize) break;
      const end = Math.min(expectedSize - 1, (i + 1) * partSize - 1);
      const partPath = `${tmpPath}.part${i}`;
      partPaths.push({ partPath, expectedLen: end - start + 1 });
      jobs.push(runCurlDownload(remoteUrl, partPath, { proxyUrl, range: `${start}-${end}`, timeoutSec: 90 }));
    }
    try {
      // Wait for every part, so none is still writing when the cleanup runs.
      const failed = (await Promise.allSettled(jobs)).find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      const out = fs.createWriteStream(tmpPath);
      try {
        for (const { partPath, expectedLen } of partPaths) {
          const st = await fsp.stat(partPath);
          if (st.size !== expectedLen) {
            throw new Error(`Range chunk size mismatch: expected ${expectedLen}, got ${st.size}`);
          }
          await pipeline(fs.createReadStream(partPath), out, { end: false });
        }
        await new Promise((resolve, reject) => {
          out.once('error', reject);
          out.end(resolve);
        });
      } catch (err) {
        out.destroy();
        throw err;
      }
    } finally {
      await Promise.all(partPaths.map(p => fsp.unlink(p.partPath).catch(() => {})));
    }
  }

  async function downloadFromR2Fast(remoteUrl, tmpPath, key) {
    const expectedSize = Number(manifestAssets?.[key]?.size) || outfitSizes.get(key) || 0;
    if (HAS_CURL) {
      const proxyUrl = await detectProxyUrl();
      const proxyChoices = proxyUrl ? [proxyUrl, ''] : [''];
      for (const px of proxyChoices) {
        try {
          if (expectedSize >= RANGE_CHUNK_THRESHOLD) {
            await downloadRangedCurl(remoteUrl, tmpPath, expectedSize, px);
            return;
          }
          await runCurlDownload(remoteUrl, tmpPath, { proxyUrl: px, timeoutSec: 90 });
          return;
        } catch (err) {
          await fsp.unlink(tmpPath).catch(() => {});
          if (err?.status === 404) throw err;
          if (px && proxyChoices.length > 1) continue;
          console.warn('[R2Cache] curl fast download failed, falling back to fetch:', key, err?.message || err);
        }
      }
    }

    const res = await fetch(remoteUrl, { signal: AbortSignal.timeout(120000) });
    if (!res.ok || !res.body) {
      throw Object.assign(new Error(`R2 upstream HTTP ${res.status} for ${key}`), { status: res.status });
    }
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpPath));
  }

  fs.mkdirSync(cacheDir, { recursive: true });

  // Index local Kotone3D-YMM4 GakumasActors pack lazily & reload if configured directory changes
  let indexedPackDir = '';
  let packIndex = new Map(); // manifestKey -> absolute file path
  let packMeta = { enabled: false, dir: '', idols: [], motionCount: 0, fileCount: 0 };

  function ensureLocalPackIndex() {
    const dir = String(typeof getLocalActorPackDir === 'function' ? getLocalActorPackDir() : '').trim();
    if (dir === indexedPackDir) return { packIndex, packMeta };
    indexedPackDir = dir;
    packIndex = new Map();
    packMeta = { enabled: false, dir, idols: [], motionCount: 0, fileCount: 0 };

    if (!dir || !fs.existsSync(dir)) return { packIndex, packMeta };

    const manifestPath = path.join(dir, 'actor-pack.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const pack = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        packMeta.idols = Object.entries(pack.characters || {}).map(([id, c]) => ({ id, name: c.name || id }));

        // 1. Map all 1,170 VMD motions (source key -> hashed local .vmd file)
        for (const m of pack.motions || []) {
          if (!m?.source || !m?.file) continue;
          const abs = path.resolve(dir, ...String(m.file).split('/'));
          if (fs.existsSync(abs)) {
            packIndex.set(m.source, abs);
            packMeta.motionCount += 1;
          }
        }

        // 2. Walk idols/, assets/, secondary-motion-profiles/ directly
        for (const sub of ['idols', 'assets', 'secondary-motion-profiles']) {
          const subRoot = path.join(dir, sub);
          if (!fs.existsSync(subRoot)) continue;
          const walkPack = cur => {
            for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
              const full = path.join(cur, entry.name);
              if (entry.isDirectory()) walkPack(full);
              else if (entry.isFile() && !entry.name.endsWith('.pmx') && !entry.name.endsWith('.bin') && !entry.name.endsWith('.names.json')) {
                const rel = path.relative(dir, full).replaceAll('\\', '/');
                packIndex.set(rel, full);
              }
            }
          };
          walkPack(subRoot);
        }

        packMeta.enabled = packIndex.size > 0;
        packMeta.fileCount = packIndex.size;
      } catch (err) {
        console.warn('[LocalActorPack] failed to load actor-pack.json:', err?.message || err);
      }
    }
    return { packIndex, packMeta };
  }

  function sanitizeKey(raw) {
    let decoded;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return '';
    }
    const clean = decoded.replace(/^\/+/, '').replaceAll('\\', '/');
    if (!clean || clean.split('/').some(seg => !seg || seg === '.' || seg === '..')) return '';
    return clean;
  }

  function localFilePath(key) {
    const resolved = path.resolve(cacheDir, ...key.split('/'));
    const rel = path.relative(cacheDir, resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
    return resolved;
  }

  async function ensureCached(key) {
    // Tier 1: Kotone3D-YMM4 GakumasActors local pack (instant disk read, 0 download)
    const { packIndex: pIdx } = ensureLocalPackIndex();
    const packHit = pIdx.get(key);
    if (packHit) {
      try {
        const st = await fsp.stat(packHit);
        if (st.isFile() && st.size > 0) return { file: packHit, size: st.size, source: 'LOCAL-PACK' };
      } catch { /* fallback to static/R2 */ }
    }

    // Tier 1.5: Static files inside public/engine (e.g. assets/, scenes/, secondary-motion-profiles/)
    const staticCandidate = path.resolve(engineDir, ...key.split('/'));
    const relStatic = path.relative(engineDir, staticCandidate);
    if (relStatic && !relStatic.startsWith('..') && !path.isAbsolute(relStatic)) {
      try {
        const st = await fsp.stat(staticCandidate);
        if (st.isFile() && st.size > 0) return { file: staticCandidate, size: st.size, source: 'ENGINE-STATIC' };
      } catch { /* fallback to cache/r2 */ }
    }

    // Tier 2: cache/r2 disk mirror
    const dest = localFilePath(key);
    if (!dest) throw new Error('Invalid R2 cache key');

    try {
      const stat = await fsp.stat(dest);
      if (stat.isFile() && stat.size > 0) return { file: dest, size: stat.size, source: 'HIT' };
    } catch { /* cache miss */ }

    if (inFlight.has(key)) return inFlight.get(key);

    // Tier 3: Fetch from R2 with parallel curl Range + proxy fallback and cache atomically
    const job = (async () => {
      const remoteUrl = `${r2Base}/${key.split('/').map(encodeURIComponent).join('/')}`;
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.${crypto.randomUUID()}.tmp`;
      try {
        await withRetries(() => downloadFromR2Fast(remoteUrl, tmp, key));
        await fsp.rename(tmp, dest);
      } catch (err) {
        await fsp.unlink(tmp).catch(() => {});
        throw err;
      }
      const stat = await fsp.stat(dest);
      return { file: dest, size: stat.size, source: 'MISS' };
    })().finally(() => {
      inFlight.delete(key);
    });

    inFlight.set(key, job);
    return job;
  }

  async function getStats() {
    let files = 0;
    let totalBytes = 0;
    async function walk(dir) {
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
          const st = await fsp.stat(full).catch(() => null);
          if (st) {
            files += 1;
            totalBytes += st.size;
          }
        }
      }
    }
    await walk(cacheDir);
    const { packMeta: lp } = ensureLocalPackIndex();
    return {
      cacheDir,
      r2Base,
      files,
      totalBytes,
      totalMB: Math.round((totalBytes / 1024 / 1024) * 10) / 10,
      localPack: lp,
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/local-library' || url.pathname === '/engine/api/local-library') {
      const { packMeta: lp } = ensureLocalPackIndex();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ enabled: true, mode: 'local-pack+r2-disk-cache', r2Base, localPack: lp }));
      return true;
    }
    if (url.pathname === '/api/r2-cache/stats') {
      const stats = await getStats();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(stats));
      return true;
    }

    const matchedPrefix = PREFIXES.find(p => url.pathname.startsWith(p));
    if (!matchedPrefix) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return true;
    }

    const key = sanitizeKey(url.pathname.slice(matchedPrefix.length));
    if (!key) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Invalid resource key');
      return true;
    }

    try {
      const hit = await ensureCached(key);
      const ext = path.extname(hit.file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
        'Content-Length': hit.size,
        'Cache-Control': 'public, max-age=86400',
        'X-KWS-Cache': hit.source,
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(hit.file).pipe(res);
    } catch (error) {
      const status = error?.status === 404 ? 404 : 502;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: error?.message || 'R2 fetch failed' }));
    }
    return true;
  }

  return { handle, getStats, ensureCached, getLocalPackMeta: () => ensureLocalPackIndex().packMeta, r2Base };
}
