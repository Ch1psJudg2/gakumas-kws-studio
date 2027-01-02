import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createThumbnails } from '../server/backgrounds.mjs';
import { importFile, safeName } from '../server/media-import.mjs';
import { folderOf } from '../shared/background-folders.mjs';

const tempDir = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kws-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('subfolders become categories', () => {
  assert.equal(folderOf(''), '');
  assert.equal(folderOf('/教室.png'), '');
  assert.equal(folderOf('背景库/教室.png'), '背景库');
  assert.equal(folderOf('/背景库/校园/教室.png'), '校园');
  assert.equal(folderOf('背景库/校园/夜晚/教室.png'), '校园 - 夜晚');
});

test('the same picture is stored once, another of that name gets a number', async t => {
  const dir = tempDir(t);
  const add = (text, folder = '校园') => importFile({ stream: Readable.from([Buffer.from(text)]), dir, folder, name: '教室 1.png', kinds: ['image'] });
  const first = await add('aaaa');
  assert.deepEqual([first.name, first.known], ['校园/教室 1.png', false]);
  assert.equal(decodeURIComponent(first.path), '校园/教室 1.png');
  assert.equal((await add('aaaa')).known, true);
  // Same size, other picture: an uncompressed BMP of the same dimensions, for instance.
  assert.equal((await add('bbbb')).name, '校园/教室 1 (2).png');
  assert.equal((await add('bbbb')).known, true);
  assert.equal((await add('aaaa', '')).name, '教室 1.png');
  assert.deepEqual(fs.readdirSync(path.join(dir, '校园')).sort(), ['教室 1 (2).png', '教室 1.png']);
});

test('an import cannot leave the media folder or bring other files', async t => {
  const dir = tempDir(t);
  const add = (name, folder, text = 'x') => importFile({ stream: Readable.from(text ? [Buffer.from(text)] : []), dir, folder, name, kinds: ['image'] });
  const { name } = await add('../../evil.png', '../../..');
  assert.ok(path.resolve(dir, name).startsWith(dir + path.sep), name);
  await assert.rejects(add('tool.exe', ''), { status: 400 });
  await assert.rejects(add('film.mp4', ''), { status: 400 });
  await assert.rejects(add('empty.png', '', ''), { status: 400 });
  assert.equal(safeName(' a:b?. '), 'a_b_');
});

test('a changed picture of the user gets a new preview', async t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'a.png');
  const made = [];
  const thumbnail = createThumbnails({ dir, ensureCached: async () => assert.fail(), getFfmpegPath: async () => { made.push(1); return ''; } });
  fs.writeFileSync(file, 'one');
  assert.equal(await thumbnail.ofFile(file), file);
  fs.writeFileSync(file, 'three');
  assert.equal(await thumbnail.ofFile(file), file);
  assert.equal(made.length, 2);
});
