import test from 'node:test';
import assert from 'node:assert/strict';
import { TRANSITION_SOUND, transitionProgress, transitionSounds, transitionWindow } from '../shared/transition.mjs';
import { seededRandom } from '../public/engine/core.js';
import { parseBeatCueToken, resolveBeatCueAlias } from '../public/engine/beat-cues.js';
import { faceShadowCoords } from '../public/engine/facial-effects-stage.js';
import { Object3D, Vector3 } from '../public/engine/vendor/three/build/three.module.js';

const beats = [
  { id: 'a', startTime: 0, duration: 4, transition: 'none', transitionDurationSec: 0 },
  { id: 'b', startTime: 4, duration: 3, transition: 'stripes', transitionDurationSec: 0.5 },
  { id: 'c', startTime: 7, duration: 3, transition: 'none', transitionDurationSec: 0 },
];

test('a transition lies across the cut and covers it at half time', () => {
  assert.deepEqual(transitionWindow(beats, 1), { index: 1, start: 3.5, cut: 4, end: 4.5 });
  assert.equal(transitionWindow(beats, 2), null);
  assert.equal(transitionProgress(beats, 0, 3.4), null);
  assert.equal(transitionProgress(beats, 0, 3.75), 0.25);
  assert.equal(transitionProgress(beats, 1, 4), 0.5);
  assert.equal(transitionProgress(beats, 1, 4.25), 0.75);
  assert.equal(transitionProgress(beats, 1, 4.5), null);
});

test('a transition on the first beat only opens the picture', () => {
  const first = [{ ...beats[1], startTime: 0 }];
  assert.equal(transitionProgress(first, 0, 0), 0.5);
  assert.equal(transitionProgress(first, 0, 0.6), null);
});

test('projects saved with an older transition kind get the same transition and one sound each', () => {
  const old = beats.map((beat, i) => (i ? { ...beat, transition: i === 1 ? 'clock' : 'fade', transitionDurationSec: 0.5 } : beat));
  const sounds = transitionSounds(old);
  assert.deepEqual(sounds.map(s => s.beatId), ['b', 'c']);
  for (const [i, sound] of sounds.entries()) {
    const span = transitionWindow(old, i + 1);
    assert.ok(sound.time > span.start && sound.time < span.cut);
  }
  assert.ok(TRANSITION_SOUND.durationSec > 0);
});

test('the same line always draws the same clips', () => {
  const draw = key => Array.from({ length: 5 }, seededRandom(key));
  assert.deepEqual(draw('b001|kllj|shy'), draw('b001|kllj|shy'));
  assert.notDeepEqual(draw('b001|kllj|shy'), draw('b002|kllj|shy'));
  assert.ok(draw('x').every(value => value >= 0 && value < 1));
});

test('a chosen face reaches a paired action without changing its body', () => {
  const plain = resolveBeatCueAlias('shy', 'neutral');
  const sad = resolveBeatCueAlias('shy', 'sad');
  assert.notEqual(plain, sad);
  const [own, other] = [parseBeatCueToken(plain), parseBeatCueToken(sad)];
  assert.equal(own.gesture, other.gesture);
  assert.equal(own.bodySelector, other.bodySelector);
  assert.equal(own.face, '');
  assert.equal(other.face, 'sad');
});

test('the shadow of the dark face is measured in the box of the model', () => {
  const box = new Object3D();
  box.position.set(0, 1.5, 0.1);
  box.scale.set(0.2, 0.1, 0.2);
  box.updateWorldMatrix(true, false);
  const mesh = new Object3D();
  const points = [new Vector3(0, 1.5, 0.1), new Vector3(0, 1.55, 0.1)];
  mesh.geometry = { attributes: { position: { count: 2 } }, getAttribute: () => ({ count: 2 }) };
  mesh.getVertexPosition = (index, target) => target.copy(points[index]);
  const coords = faceShadowCoords(mesh, box);
  assert.ok(Math.abs(coords[1]) < 1e-6);
  assert.ok(Math.abs(Math.abs(coords[4]) - 0.5) < 1e-6);
});
