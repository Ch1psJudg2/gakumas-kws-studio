import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter, outfitAssetSizes, withRetries } from '../server/r2-cache.mjs';
import { textureUsesColorSpace } from '../public/engine/gakumas-materials.js';
import { SceneDirector } from '../public/engine/scene-director.js';
import { FacialEffectsStage, drapeQuad, parseObj, projectOntoTriangles, unityTransform } from '../public/engine/facial-effects-stage.js';
import { BufferGeometry, Float32BufferAttribute, Matrix4, Triangle, Vector3 } from '../public/engine/vendor/three/build/three.module.js';

test('downloads never exceed the parallel limit and all finish', async () => {
  const limited = createLimiter(3);
  let active = 0;
  let peak = 0;
  const job = async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active -= 1;
    return 1;
  };
  // The second call arrives just as a place is freed and must not jump in.
  const results = await Promise.all(Array.from({ length: 20 }, () => limited(job).then(() => limited(job))));
  assert.equal(results.length, 20);
  assert.equal(peak, 3);
  await assert.rejects(limited(async () => { throw new Error('x'); }));
  assert.equal(await limited(async () => 'free'), 'free');
});

test('a failed download is retried, a missing file is not', async () => {
  let calls = 0;
  const flaky = async () => { calls += 1; if (calls < 3) throw new Error('timeout'); return 'ok'; };
  assert.equal(await withRetries(flaky, { attempts: 3, delayMs: 0 }), 'ok');
  calls = 0;
  const missing = async () => { calls += 1; throw Object.assign(new Error('gone'), { status: 404 }); };
  await assert.rejects(withRetries(missing, { attempts: 3, delayMs: 0 }), /gone/);
  assert.equal(calls, 1);
});

test('outfit files get their expected size from the outfit manifest', () => {
  const sizes = outfitAssetSizes({ r2Prefix: 'outfits', outfits: [{ key: 'a-1', glb: [10, 'x'], tex: [['t.png', 5]], profile: ['p/a.json', 7] }] });
  assert.deepEqual([...sizes], [['outfits/a-1/a-1.glb', 10], ['outfits/a-1/Texture2D/t.png', 5], ['p/a.json', 7]]);
});

test('only the default nasr and krnh packs read def maps as linear data', () => {
  const url = (pack, kind) => `/engine/library/file/${pack}/Texture2D/t_${kind}.png`;
  for (const id of ['nasr', 'krnh']) {
    assert.equal(textureUsesColorSpace('def', url(`idols/${id}`, 'def')), false);
    assert.equal(textureUsesColorSpace('def', url(`outfits/${id}-cstm-0069`, 'def')), true);
    assert.equal(textureUsesColorSpace('base', url(`idols/${id}`, 'col')), textureUsesColorSpace('base'));
  }
  assert.equal(textureUsesColorSpace('def', url('idols/hmsz', 'def')), true);
});

test('a costume that failed to load is dropped so it can be tried again', () => {
  const director = new SceneDirector(null, null);
  const entry = costume => ({ present: true, view: { idolId: 'hmsz', costume, dispose() { this.gone = true; } }, player: { dispose() {} } });
  const worn = entry('Default');
  const broken = entry('Other');
  director.costumeEntries.set('hmsz:Default', worn).set('hmsz:Other', broken);
  director.entries.set('hmsz', broken);
  director.discardEntry('hmsz:Other', broken);
  assert.equal(director.costumeEntries.has('hmsz:Other'), false);
  assert.equal(director.entries.get('hmsz'), worn);
  assert.equal(broken.view.gone, true);
});

test('prefab coordinates are mirrored from Unity to three', () => {
  assert.deepEqual(unityTransform({ position: [1, 2, 3], quaternion: [0.1, 0.2, 0.3, 0.9] }),
    { position: [-1, 2, 3], quaternion: [0.1, -0.2, -0.3, 0.9] });
  const geometry = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nvn 0 0 1\nf 1/1/1 2/2/1 3/3/1\n');
  const { position } = geometry.attributes;
  const [a, b, c] = [0, 1, 2].map(index => new Vector3().fromBufferAttribute(position, index));
  assert.ok([a, b, c].some(point => point.x === -1), 'x is mirrored');
  // Mirroring flips the winding; it has to be flipped back to face +z.
  assert.ok(new Triangle(a, b, c).getNormal(new Vector3()).z > 0);
});

test('a tear mesh lands just above the skin under it', () => {
  const skin = [new Triangle(new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(0, 1, 0))];
  const tear = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([0, 0, 0.3, 0.1, 0, -0.2], 3));
  const fitted = projectOntoTriangles(tear, new Matrix4(), skin, 0.01).getAttribute('position');
  for (const index of [0, 1]) assert.ok(Math.abs(fitted.getZ(index) - 0.01) < 1e-6);
  assert.ok(Math.abs(fitted.getX(1) - 0.1) < 1e-6);
  assert.ok(Math.abs(tear.getAttribute('position').getZ(0) - 0.3) < 1e-6, 'the shared mesh is untouched');
});

test('>< hides the real eyes only while the frame is drawn', () => {
  const mesh = {
    morphTargetDictionary: { 'b_eye.eye_002': 0, 'b_iris.iris_001': 1, 'b_eye.eye_014': 2, 'b_mouth.mouth_001': 3 },
    morphTargetInfluences: [0.4, 0.5, 0, 0.6],
  };
  const stage = { effectGroups: new Map([['futougou', [{}]]]), materialEntries: [{ mesh }, { mesh }] };
  const { applyDrawMorphs } = FacialEffectsStage.prototype;
  const restore = applyDrawMorphs.call(stage);
  assert.deepEqual(mesh.morphTargetInfluences, [0, 0, 1, 0.6]);
  restore();
  assert.deepEqual(mesh.morphTargetInfluences, [0.4, 0.5, 0, 0.6]);
  stage.effectGroups.clear();
  assert.equal(applyDrawMorphs.call(stage), null);
});

test('a flat quad follows the face and keeps its picture the right way round', () => {
  const quad = parseObj('v 1 -1 0\nv 1 1 0\nv -1 1 0\nv -1 -1 0\nvt 0 1\nvt 0 0.5\nvt 0.5 0.5\nvt 0.5 1\nf 1/1 2/2 3/3\nf 1/1 3/3 4/4\n');
  // A slope that is 0.5 in front of the flat quad at x = 1 and 0.5 behind it at x = -1.
  const slope = [new Triangle(new Vector3(-9, -9, -4.5), new Vector3(9, -9, 4.5), new Vector3(0, 18, 0))];
  const draped = drapeQuad(quad, new Matrix4(), slope, 0.01, 4);
  const { position, uv } = draped.attributes;
  const uvAt = (geometry, x, y) => {
    const points = geometry.attributes.position;
    for (let i = 0; i < points.count; i += 1) {
      if (Math.abs(points.getX(i) - x) < 1e-6 && Math.abs(points.getY(i) - y) < 1e-6) return [geometry.attributes.uv.getX(i), geometry.attributes.uv.getY(i)];
    }
    return null;
  };
  for (let i = 0; i < position.count; i += 1) assert.ok(Math.abs(position.getZ(i) - (position.getX(i) * 0.5 + 0.01)) < 1e-6);
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) assert.deepEqual(uvAt(draped, x, y), uvAt(quad, x, y));
  assert.deepEqual(uvAt(draped, 0, 0), [0.25, 0.75]);
  assert.equal(uv.count, 25);
});
