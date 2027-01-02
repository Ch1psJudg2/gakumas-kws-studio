import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createThumbnails, listPictures, listScenes } from '../server/backgrounds.mjs';
import { videoArgs } from '../server/export-service.mjs';
import { exportBitrate } from '../shared/export-quality.mjs';
import { frameAt, frameSeconds } from '../shared/frame-times.mjs';
import { actorShotView, framesActor } from '../public/engine/beat-shot-framing.js';
import { resolveBeatBackgroundAsset, sceneDirName } from '../public/engine/beat-background-assets.js';

const ENGINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'engine');
const library = JSON.parse(fs.readFileSync(path.join(ENGINE, 'library.json'), 'utf8'));
const manifest = fs.readFileSync(path.join(ENGINE, 'resource-manifest.json'), 'utf8');

test('every listed scene can be drawn by the stage', () => {
  const scenes = listScenes(ENGINE, library);
  assert.ok(scenes.length > 80);
  for (const scene of scenes) {
    const asset = resolveBeatBackgroundAsset(scene.id);
    assert.ok(asset.matched && asset.kind === '3d' && asset.name === scene.id, scene.id);
    assert.ok(manifest.includes(`"scenes/${scene.id}/scene.glb"`), scene.id);
  }
  assert.ok(scenes.some(s => s.id === 'env_3d_home_classroom-00-00-noon'));
  assert.equal(new Set(scenes.map(s => s.id)).size, scenes.length);
});

test('the ids of older projects still name a scene', () => {
  for (const scene of listScenes(ENGINE, library)) assert.equal(sceneDirName(scene.shortId), scene.id);
  assert.equal(sceneDirName('env_3d_home_classroom-noon'), 'env_3d_home_classroom-00-00-noon');
});

test('every listed picture has a file and a Chinese name', () => {
  const pictures = listPictures(ENGINE);
  assert.ok(pictures.length > 200);
  for (const picture of pictures) {
    assert.ok(manifest.includes(`"backgrounds_2d/${picture.id}.png"`), picture.id);
    assert.match(picture.name, /[\u4e00-\u9fa5]/);
  }
});

test('a picture preview is made once, and only for known names', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kws-thumb-'));
  let loads = 0;
  const thumbnail = createThumbnails({
    dir, getFfmpegPath: async () => '',
    ensureCached: async () => { loads += 1; return { file: path.join(dir, 'full.png') }; },
  });
  const files = await Promise.all([thumbnail('env_2d_adv_school-00-noon'), thumbnail('env_2d_adv_school-00-noon')]);
  assert.deepEqual(files, [path.join(dir, 'full.png'), path.join(dir, 'full.png')]);
  assert.equal(loads, 1);
  await assert.rejects(thumbnail('../secret'), { status: 404 });
  fs.rmSync(dir, { recursive: true });
});

test('an animated picture shows the frame of its time and repeats', () => {
  const ends = [0.1, 0.3, 0.6];
  assert.deepEqual([0, 0.05, 0.1, 0.29, 0.3, 0.59, 0.6, 0.95].map(t => frameAt(ends, t)), [0, 0, 1, 1, 2, 2, 0, 2]);
  assert.equal(frameAt([0.1], 5), 0);
  assert.equal(frameSeconds(0), 0.1);
  assert.equal(frameSeconds(40000), 0.04);
});

test('the close-up fills the picture with the face', () => {
  const edges = (view, scale) => {
    const half = Math.tan(view.fov * Math.PI / 360) * view.position[2];
    return [(view.position[1] + half) / scale, (view.position[1] - half) / scale];
  };
  const [top, bottom] = edges(actorShotView('close', { height: 1.6, footY: 0 }, { scale: 12.5 }), 12.5);
  assert.ok(top > 1.6 && top < 1.65, `${top}`);
  assert.ok(bottom > 1.15 && bottom < 1.3, `${bottom}`);
  assert.equal(framesActor('close', { genericShot: true }, 1), true);
  assert.equal(framesActor('close', { genericShot: true }, 2), false);
  assert.equal(framesActor('medium', { genericShot: true }, 1), false);
  assert.equal(framesActor('medium', null, 1), true);
});

test('H.264 of the page is not encoded again', () => {
  const base = { fps: 60, width: 1920, height: 1080, output: 'out.mp4' };
  const copied = videoArgs({ ...base, source: 'h264', nvenc: true, quality: 'standard' }).join(' ');
  assert.match(copied, /-f h264 -framerate 60 -i pipe:0 -c:v copy/);
  assert.doesNotMatch(copied, /nvenc|libx264/);
  assert.match(videoArgs({ ...base, source: 'mjpeg', nvenc: true, quality: 'high' }).join(' '), /h264_nvenc.* -cq 23 /);
  assert.match(videoArgs({ ...base, source: 'mjpeg', nvenc: false, quality: 'small' }).join(' '), /libx264.* -crf 24 /);
  assert.ok(exportBitrate('small', 60) < exportBitrate('standard', 60));
  assert.ok(exportBitrate('standard', 30) < exportBitrate('standard', 60));
});
