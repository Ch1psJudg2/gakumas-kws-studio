// The built-in backgrounds: 3D scenes and the 2D pictures of the game, with their
// Chinese names, and small previews of the pictures for the library panel.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createLimiter } from './r2-cache.mjs';

const execFileAsync = promisify(execFile);
const PICTURES = 'backgrounds_2d/';
const TIME = /-(morning|noon|evening|night|other)$/;
const TIME_LABELS = { morning: '清晨', noon: '白天', evening: '傍晚', night: '夜晚', other: '特殊' };
const TIME_ORDER = Object.keys(TIME_LABELS);
const SCENE_GROUPS = { adv: '剧情', home: '主界面', dress: '主界面', gasha: '演出', lesson: '课程', live: '演出', prod: '培育' };
const PICTURE_GROUPS = { school: '学园', dormitory: '宿舍', outschool: '校外', other: '其他', hall: '会场' };

const readText = (engineDir, file) => {
  const full = path.join(engineDir, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
};

function readLabels(engineDir) {
  return new Map([...readText(engineDir, 'beat-background-labels.js').matchAll(/'(env_[^']+)':\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
}

function describe(name, labels, fallback = '') {
  const time = name.match(TIME)?.[1] || '';
  const label = labels.get(name.replace(TIME, '')) || fallback || name.replace(/^env_[23]d_(?:adv_)?/, '');
  return { name: time && labels.has(name.replace(TIME, '')) ? `${label}（${TIME_LABELS[time]}）` : label, time };
}

const SCENE_GROUP_ORDER = ['剧情', '主界面', '课程', '培育', '演出'];
const PICTURE_GROUP_ORDER = ['学园', '宿舍', '校外', '会场', '其他'];
const inGroups = order => (a, b) => order.indexOf(a.group) - order.indexOf(b.group) || byPlace(a, b);

const byPlace = (a, b) => a.place.localeCompare(b.place) || TIME_ORDER.indexOf(a.time) - TIME_ORDER.indexOf(b.time);

/**
 * The scenes that can be used. One that the stage does not know would be shown as an
 * empty white picture, so only those of beat-scene-assets.js are listed.
 */
export function listScenes(engineDir, library) {
  const labels = readLabels(engineDir);
  const known = new Set([...readText(engineDir, 'beat-scene-assets.js').matchAll(/"name": "([^"]+)"/g)].map(m => m[1]));
  const seen = new Set();
  const scenes = [];
  for (const scene of library.scenes || []) {
    const id = String(scene.path || '').split('/')[0] || String(scene.id || '');
    if (!id || seen.has(id) || (known.size && !known.has(id))) continue;
    seen.add(id);
    const { name, time } = describe(id, labels, scene.name);
    scenes.push({
      id, shortId: scene.id, name, time, kind: '3d',
      group: SCENE_GROUPS[id.match(/^env_3d_([a-z]+)_/)?.[1]] || '其他',
      place: id.replace(TIME, ''),
    });
  }
  return scenes.sort(inGroups(SCENE_GROUP_ORDER)).map(({ place, ...scene }) => scene);
}

/** The pictures of the game. The files are loaded when one is used. */
export function listPictures(engineDir) {
  const labels = readLabels(engineDir);
  const names = [...readText(engineDir, 'beat-backgrounds.js').matchAll(/'(env_2d_[^']+)\.png'/g)].map(m => m[1]);
  return [...new Set(names)].map(id => ({
    id,
    ...describe(id, labels),
    group: PICTURE_GROUPS[id.match(/^env_2d_[a-z]+_([a-z]+)-/)?.[1]] || '其他',
    url: `/engine/library/file/${PICTURES}${id}.png`,
    thumb: `/api/backgrounds/thumb/${id}.jpg`,
    place: id.replace(TIME, ''),
  })).sort(inGroups(PICTURE_GROUP_ORDER)).map(({ place, ...picture }) => picture);
}

/** Small JPEGs of the pictures, made once and kept. The originals are several MB each. */
export function createThumbnails({ dir, ensureCached, getFfmpegPath }) {
  const pending = new Map();
  const limit = createLimiter(3);

  async function make(id, file, source) {
    const ffmpeg = await getFfmpegPath();
    if (!ffmpeg) return source;
    await fsp.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `${id}.${crypto.randomUUID()}.tmp.jpg`);
    try {
      await execFileAsync(ffmpeg, ['-v', 'error', '-y', '-i', source, '-vf', 'scale=320:-2', '-frames:v', '1', '-q:v', '4', tmp], { windowsHide: true, timeout: 30000 });
      await fsp.rename(tmp, file);
      return file;
    } catch {
      await fsp.rm(tmp, { force: true });
      return source;
    }
  }

  async function preview(id, getSource) {
    const file = path.join(dir, `${id}.jpg`);
    if (fs.existsSync(file)) return file;
    if (!pending.has(id)) pending.set(id, limit(async () => make(id, file, await getSource())).finally(() => pending.delete(id)));
    return pending.get(id);
  }

  /** Path of the preview of a built-in picture, or of the picture itself without ffmpeg. */
  async function thumbnail(id) {
    if (!/^env_2d_[a-z0-9_-]+$/.test(id)) throw Object.assign(new Error('没有这张背景'), { status: 404 });
    return preview(id, async () => (await ensureCached(`${PICTURES}${id}.png`)).file);
  }

  /** The same for a picture of the user. A changed file gets a new preview. */
  thumbnail.ofFile = async file => {
    const { size, mtimeMs } = await fsp.stat(file);
    const key = crypto.createHash('sha1').update(`${file}|${size}|${mtimeMs}`).digest('hex').slice(0, 20);
    return preview(`own-${key}`, async () => file);
  };

  return thumbnail;
}
