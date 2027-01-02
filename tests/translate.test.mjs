import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPronunciationRules } from '../server/tts-service.mjs';
import { patchBeat } from '../server/project-store.mjs';
import { buildSystemPrompt, createTranslateService, lineProblems, parseAnswer, tidyLine } from '../server/translate-service.mjs';

const read = name => JSON.parse(fs.readFileSync(new URL(`../config/${name}`, import.meta.url), 'utf8'));
const personas = read('translation-personas.json');
const { characters } = read('characters.json');
const { rules } = read('pronunciation.json');

function service(answers) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kws-translate-'));
  fs.writeFileSync(path.join(configDir, 'translation-personas.json'), JSON.stringify(personas));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, body: init.body && JSON.parse(init.body) });
    const next = answers.shift();
    if (typeof next === 'number') return { ok: false, status: next, text: async () => 'nope' };
    return { ok: true, json: async () => ({ choices: [{ message: { content: next } }] }) };
  };
  return { calls, configDir, ...createTranslateService({ configDir, getCharacters: () => characters, getPronunciation: () => ({ rules }), fetchImpl }) };
}
const answer = lines => JSON.stringify({ lines: Object.entries(lines).map(([id, ja]) => ({ id, ja })) });
const settings = { baseUrl: 'https://llm.example/v1/', model: 'm', apiKey: 'test-key' };

test('every character has a persona, and names end up with their official reading', () => {
  for (const { id } of characters) assert.ok(personas.characters[id], id);
  const readings = { 冰渡香名江: 'ヒワタリ カナエ', 贺阳燐羽: 'カヤ リンハ', 秦谷美铃: 'ハタヤ ミスズ', 紫云清夏: 'シウン スミカ', 根绪亚纱里: 'ネオ アサリ', 仓本千奈: 'クラモト チナ' };
  for (const [zh, kana] of Object.entries(readings)) {
    assert.equal(applyPronunciationRules(tidyLine(zh, personas), rules), kana);
  }
  assert.equal(applyPronunciationRules('星南お姉さまと広ちゃんと燕先輩', rules), 'セナお姉さまとヒロチャンとツバメセンパイ');
});

test('the prompt carries the cards and mutual names of those involved only', () => {
  const beats = [{ id: 'a', speaker: 'kcna', text: '香名江，茶好了吗？', actors: [{ id: 'kcna' }] }];
  const prompt = buildSystemPrompt(beats, personas, characters, '小见爱读作おみあい');
  for (const part of ['ですわ', 'わたくし', '「先生」', '氷渡香名江→「香名江」', 'ひわたり かなえ', '千奈お嬢様', '小见爱读作おみあい']) assert.ok(prompt.includes(part), part);
  assert.ok(!prompt.includes('Pっち'));
});

test('speech out of character is noticed', () => {
  const ok = (who, ja) => assert.deepEqual(lineProblems(ja, who, personas), [], ja);
  const bad = (who, ja) => assert.ok(lineProblems(ja, who, personas).length, ja);
  ok('kcna', '先生！香名江の紅茶は絶品ですわ！');
  ok('kcna', 'わたくし、もう限界ですの……。');
  ok('kcna', 'えっ！？');
  bad('kcna', '先生、とても美味しいです！');
  bad('kcna', '私も頑張りますわ！');
  bad('kcna', 'プロデューサー、おはようございますわ！');
  bad('ssmk', 'プロデューサー、遊びに行こうよ！');
  ok('ssmk', 'Pっち、あたしと遊びに行こうよ！');
  bad('hrnm', 'プロデューサーさん、疲れてない？');
  ok('hrnm', 'プロデューサーくん、疲れてない？');
  ok('atbm', '貴様、プロデューサーならば覚悟を見せろ！');
  ok('fktn', 'オレンジジュース飲みたぁい！');
  bad('fktn', '你好你好你好');
});

test('names, labels and bracketed readings are repaired', () => {
  assert.equal(tidyLine('倉本千奈：冰渡香名江（ひわたり かなえ）、おいで。', personas), '氷渡香名江、おいで。');
  assert.equal(tidyLine('（……まずいな）', personas), '（……まずいな）');
});

test('answers are read from code blocks and after thinking', () => {
  assert.equal(parseAnswer('<think>{x}</think>```json\n{"lines":[{"id":"a","ja":"はい"}]}\n```').get('a'), 'はい');
  assert.throws(() => parseAnswer('sorry'), /格式/);
});

test('a line out of character is sent back once and the better one is kept', async () => {
  const s = service([answer({ b: '先生、美味しいです！', c: 'センパイ、はい。' }), answer({ b: '先生、美味しいですわ！' })]);
  await s.saveConfig(settings);
  const beats = [
    { id: 'a', speaker: 'producer', text: '喝茶吗', ttsText: 'お茶、飲みますか。', actors: [] },
    { id: 'b', speaker: 'kcna', text: '制作人，真好喝！', actors: [] },
    { id: 'c', speaker: 'kllj', text: '制作人，好的。', actors: [] },
  ];
  const { results, missing } = await s.translate({ beats, beatIds: ['b', 'c'] });
  assert.deepEqual(results.map(r => r.ja), ['先生、美味しいですわ！', 'センパイ、はい。']);
  assert.equal(missing, 0);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[0].url, 'https://llm.example/v1/chat/completions');
  assert.equal(s.calls[0].auth, 'Bearer test-key');
  assert.match(s.calls[0].body.messages[1].content, /お茶、飲みますか/);
  assert.match(s.calls[1].body.messages.at(-1).content, /^.*\nb（倉本千奈）/u);
  assert.doesNotMatch(s.calls[1].body.messages.at(-1).content, /葛城/);
});

test('lines already translated survive a later failure', async () => {
  const beats = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, speaker: 'hski', text: '走吧', actors: [] }));
  const s = service([answer(Object.fromEntries(beats.slice(0, 30).map(b => [b.id, '行くわよ！']))), 429]);
  await s.saveConfig(settings);
  const out = await s.translate({ beats, beatIds: beats.map(b => b.id) });
  assert.equal(out.results.length, 30);
  assert.equal(out.missing, 10);
  assert.match(out.error, /额度/);
});

test('the key is never handed out and never follows to another service', async () => {
  const s = service([401]);
  assert.equal(s.getConfig().ready, false);
  await assert.rejects(s.translate({ beats: [], beatIds: [] }), /中译日/);
  const saved = await s.saveConfig(settings);
  assert.ok(saved.ready && saved.hasKey);
  assert.ok(!JSON.stringify(saved).includes('test-key'));
  await assert.rejects(s.translate({ beats: [{ id: 'a', speaker: 'hski', text: '走吧' }], beatIds: ['a'] }), /API Key 不正确/);
  assert.equal((await s.saveConfig({ model: 'other' })).hasKey, true);
  const moved = await s.saveConfig({ baseUrl: 'https://elsewhere.example/v1' });
  assert.equal(moved.hasKey, false);
  assert.equal(moved.ready, false);
  assert.equal((await s.saveConfig({ baseUrl: 'http://127.0.0.1:11434/v1' })).ready, true);
});

test('Japanese patched in by an agent counts as written by hand', () => {
  const beat = { id: 'a', text: '走吧', ttsText: '行こう', ttsSourceText: '走吧' };
  assert.equal(patchBeat(beat, { ttsText: '行くわよ', id: 'z' }).ttsSourceText, undefined);
  assert.equal(patchBeat(beat, { text: '跑吧', id: 'z' }).ttsSourceText, '走吧');
  assert.equal(patchBeat(beat, { id: 'z' }).id, 'a');
});
