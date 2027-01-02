// Copies imported files into the media folder.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { mediaKind } from '../shared/clips.mjs';

/** A name that Windows accepts for a file or a folder. */
export const safeName = name => String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 120);

const fail = message => Object.assign(new Error(message), { status: 400 });

async function sameContent(a, b) {
  const [x, y] = await Promise.all([fsp.readFile(a), fsp.readFile(b)]);
  return x.equals(y);
}

/**
 * Stores a stream as `dir/folder/name`. The same file again is the same asset; another
 * one of that name gets a number. Videos are too large to compare, their size has to do.
 */
export async function importFile({ stream, dir, folder = '', name: rawName, kinds = ['image', 'video', 'audio'] }) {
  const { name: rawStem, ext } = path.parse(path.basename(String(rawName || '')));
  const wanted = `${safeName(rawStem) || '未命名'}${ext}`;
  const kind = mediaKind(wanted);
  if (!kinds.includes(kind)) throw fail(`不支持的文件类型：${wanted}`);
  const sub = safeName(folder);
  const target = path.join(dir, sub);
  await fsp.mkdir(target, { recursive: true });
  const tmp = path.join(target, `.${crypto.randomUUID()}.tmp`);
  try {
    await pipeline(stream, fs.createWriteStream(tmp));
    const { size } = await fsp.stat(tmp);
    if (!size) throw fail(`文件是空的：${wanted}`);
    const stem = path.parse(wanted).name;
    let name = wanted;
    let known = false;
    for (let n = 2; ; n += 1) {
      const file = path.join(target, name);
      const existing = await fsp.stat(file).catch(() => null);
      if (!existing) break;
      known = existing.size === size && (kind !== 'image' || await sameContent(file, tmp));
      if (known) break;
      name = `${stem} (${n})${ext}`;
    }
    if (!known) await fsp.rename(tmp, path.join(target, name));
    return { name: sub ? `${sub}/${name}` : name, kind, known, path: (sub ? [sub, name] : [name]).map(encodeURIComponent).join('/') };
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}
