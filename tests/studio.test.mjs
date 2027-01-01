import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compileScriptToProject, createStarterDemoProject, reflowProject, validateProject } from '../server/project-store.mjs';
import { analyzeWavBuffer, applyPronunciationRules, createTtsService, generateMockSpeechWav } from '../server/tts-service.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pronunciation engine replaces Gakumas proper nouns longest-first', () => {
  const rules = [
    { from: 'SyngUp!', to: 'シングアップ' },
    { from: 'Producer', to: 'プロデューサー' },
    { from: '花海咲季', to: 'ハナミ サキ' },
  ];
  const out = applyPronunciationRules('Producer、SyngUp!と花海咲季だよ', rules);
  assert.equal(out, 'プロデューサー、シングアップとハナミ サキだよ');
});

test('mock WAV generator and WAV analyzer round-trip cleanly', () => {
  const mock = generateMockSpeechWav('プロデューサー！おはよう！');
  assert.ok(Buffer.isBuffer(mock.wav));
  assert.ok(mock.durationSec >= 1.1);
  assert.ok(mock.lipCurve.length > 10);
  const parsed = analyzeWavBuffer(mock.wav);
  assert.ok(Math.abs(parsed.durationSec - mock.durationSec) < 0.05);
  assert.equal(parsed.sampleRate, 24000);
});

test('reflow computes deterministic startTime, speechStart, and totalDuration', () => {
  const demo = createStarterDemoProject();
  const reflowed = reflowProject(demo);
  assert.equal(reflowed.beats[0].startTime, 0);
  assert.equal(reflowed.beats[0].transitionDurationSec, 0);
  assert.ok(reflowed.beats[4].transitionDurationSec > 0);
  assert.ok(reflowed.beats[1].startTime > reflowed.beats[0].startTime);
  const last = reflowed.beats[reflowed.beats.length - 1];
  assert.ok(Math.abs(last.startTime + last.duration - reflowed.meta.totalDuration) < 0.01);
});

test('script compiler parses both Markdown and XML <beat> scripts and preserves manualOverrides on merge', () => {
  const chars = [
    { id: 'fktn', name: '藤田琴音', aliases: ['kotone', '琴音'], kind: '3d', defaultCostume: 'Default' },
    { id: 'producer', name: 'P', aliases: ['制作人'], kind: '2d-silhouette' },
  ];
  const md = `# 背景: env_3d_adv_classroom-00-00-noon
[藤田琴音|happy|glad] 早上好！ || おはよう！ || 明るく話す。
[P] 早安。 || おはよう。 || 落ち着いた声。`;
  const p1 = compileScriptToProject(md, { title: '测试', characters: chars });
  assert.equal(p1.beats.length, 2);
  assert.equal(p1.beats[0].speaker, 'fktn');
  assert.equal(p1.beats[0].ttsText, 'おはよう！');
  assert.equal(p1.beats[0].irodoriCaption, '明るく話す。');
  assert.equal(p1.beats[1].speaker, 'producer');
  assert.equal(p1.beats[1].actors[0].kind, '2d-silhouette');

  // Simulate human camera tweak then re-compile with merge
  p1.beats[0].customCamera = { x: 1, y: 15, z: 14, yaw: 0.2, pitch: 0, focal: 50 };
  p1.beats[0].manualOverrides = { camera: true };
  const p2 = compileScriptToProject(md, { title: '测试', characters: chars, existingProject: p1 });
  assert.deepEqual(p2.beats[0].customCamera, p1.beats[0].customCamera);

  const xml = `<beat speaker="kotone" cue="talk" face="happy" irodori-caption="楽しく"><display lang="zh">你好</display><tts lang="ja">こんにちは</tts></beat>`;
  const p3 = compileScriptToProject(xml, { title: 'XML测试', characters: chars });
  assert.equal(p3.beats.length, 1);
  assert.equal(p3.beats[0].speaker, 'fktn');
  assert.equal(p3.beats[0].text, '你好');
  assert.equal(p3.beats[0].ttsText, 'こんにちは');
  assert.equal(p3.beats[0].irodoriCaption, '楽しく');
});

test('validator catches unhandled English words in Japanese ttsText and invalid split layouts', () => {
  const demo = createStarterDemoProject();
  demo.beats[0].ttsText = 'HelloWorld テスト';
  demo.beats[0].layout = 'split'; // only 1 actor
  const res = validateProject(demo, { characters: [{ id: 'fktn' }, { id: 'producer' }, { id: 'kllj' }, { id: 'ssmk' }, { id: 'hkne' }], pronunciationRules: [] });
  assert.equal(res.valid, true);
  assert.ok(res.warnings.some(w => w.includes('HelloWorld')));
  assert.ok(res.warnings.some(w => w.includes('双人分屏')));
});

test('ttsService synthesizes mock WAV to disk and reuses cached fingerprint', async () => {
  const tmpProjects = await fs.mkdtemp(path.join(os.tmpdir(), 'kws-test-'));
  try {
    const svc = createTtsService({ configDir: path.join(ROOT, 'config'), projectsDir: tmpProjects });
    const r1 = await svc.synthesizeLine({
      projectId: 'unit-proj',
      beatId: 'b001',
      speaker: 'fktn',
      displayText: '制作人早安！',
      ttsText: 'Producerおはよう！',
      caption: '元気に',
      modeOverride: 'mock',
    });
    assert.equal(r1.mocked, true);
    assert.equal(r1.cached, false);
    assert.ok(r1.spokenText.includes('プロデューサー'));

    const r2 = await svc.synthesizeLine({
      projectId: 'unit-proj',
      beatId: 'b001',
      speaker: 'fktn',
      displayText: '制作人早安！',
      ttsText: 'Producerおはよう！',
      caption: '元気に',
      modeOverride: 'mock',
    });
    assert.equal(r2.cached, true);
    assert.equal(r2.fingerprint, r1.fingerprint);
  } finally {
    await fs.rm(tmpProjects, { recursive: true, force: true });
  }
});
