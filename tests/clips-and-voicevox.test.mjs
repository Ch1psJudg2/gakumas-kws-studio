import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { clipFilter } from '../server/export-service.mjs';
import { compileScriptToProject, reflowProject } from '../server/project-store.mjs';
import { createTtsService } from '../server/tts-service.mjs';
import { anchorAt, backgroundStart, layClips, mediaKind } from '../shared/clips.mjs';

const beats = [
  { id: 'a', startTime: 0, duration: 4 },
  { id: 'b', startTime: 4, duration: 3 },
];

test('files are told apart by their extension', () => {
  assert.equal(mediaKind('片头 1.MP4'), 'video');
  assert.equal(mediaKind('/media/external/a%20b.png?x=1'), 'image');
  assert.equal(mediaKind('bgm.flac'), 'audio');
  assert.equal(mediaKind('setup.exe'), '');
});

test('a clip moves along with its line and survives the loss of it', () => {
  const clip = { id: 'c', kind: 'image', beatId: 'b', offsetSec: 1, durationSec: 5 };
  const [placed] = layClips([clip], beats);
  assert.deepEqual([placed.startTime, placed.length], [5, 5]);

  const [later] = layClips([placed], [{ ...beats[0], duration: 6 }, { ...beats[1], startTime: 6 }]);
  assert.equal(later.startTime, 7);

  const [orphan] = layClips([{ ...placed, startTime: 2 }], [beats[0]]);
  assert.deepEqual([orphan.beatId, orphan.startTime], ['a', 2]);

  assert.equal(layClips([placed], beats)[0], placed, 'an unchanged clip stays the same object');
});

test('a subtitle without a duration lasts as long as its line', () => {
  const [clip] = layClips([{ id: 't', kind: 'text', beatId: 'b', offsetSec: 1 }], beats);
  assert.equal(clip.length, 2);
  assert.deepEqual(anchorAt(beats, 99), { beatId: 'b', offsetSec: 95 });
});

test('a background video runs on across lines that share it', () => {
  const video = { type: '2d', value: '/media/external/v.mp4' };
  const shared = [{ ...beats[0], background: video }, { ...beats[1], background: video }];
  assert.equal(backgroundStart(shared, 1), 0);
  assert.equal(backgroundStart([{ ...beats[0], background: { type: '3d', value: 'x' } }, shared[1]], 1), 4);
});

test('compiling the script again keeps what was placed on the timeline', () => {
  const first = compileScriptToProject('[fktn] 你好 || こんにちは', {});
  const withClip = reflowProject({ ...first, clips: [{ id: 'c', kind: 'text', beatId: first.beats[0].id, offsetSec: 0, text: '字' }] });
  assert.equal(withClip.clips[0].length, withClip.beats[0].duration);
  const again = compileScriptToProject('[fktn] 你好 || こんにちは', { existingProject: withClip });
  assert.equal(again.clips[0].text, '字');
});

test('trimmed sounds are cut, levelled and placed in the export', () => {
  const filter = clipFilter({ delayMs: 1500, volume: 1.9953, trimSec: 1, maxDur: 4 });
  assert.match(filter, /atrim=1\.000:5\.000,asetpts=PTS-STARTPTS/);
  assert.match(filter, /volume=1\.995,adelay=1500\|1500$/);
  assert.doesNotMatch(filter, /afade/);
  assert.match(clipFilter({ delayMs: 0, volume: 0.35, maxDur: 10, fade: true }), /afade=t=in/);
});

function silentWav(seconds) {
  const data = Buffer.alloc(44 + 48000 * seconds);
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(24000, 24); data.writeUInt32LE(48000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40);
  return data;
}

test('the producer speaks with VOICEVOX, looked up by name', async t => {
  const calls = [];
  const engine = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ path: url.pathname, speaker: url.searchParams.get('speaker'), text: url.searchParams.get('text'), body });
    if (url.pathname === '/synthesis') return res.end(silentWav(1));
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(url.pathname === '/speakers'
      ? [{ name: '青山龍星', styles: [{ name: '喜び', id: 83 }, { name: 'ノーマル', id: 77 }, { name: '歌', id: 9, type: 'sing' }] }]
      : { accent_phrases: [], speedScale: 1 }));
  });
  await new Promise(resolve => engine.listen(0, '127.0.0.1', resolve));
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kws-voicevox-'));
  t.after(async () => {
    engine.close();
    engine.closeAllConnections();
    await fsp.rm(root, { recursive: true, force: true });
  });
  const configDir = path.join(root, 'config');
  await fsp.mkdir(configDir, { recursive: true });
  for (const name of ['tts.default.json', 'pronunciation.json']) {
    await fsp.copyFile(new URL(`../config/${name}`, import.meta.url), path.join(configDir, name));
  }
  const service = createTtsService({ configDir, projectsDir: path.join(root, 'projects') });
  const baseUrl = `http://127.0.0.1:${engine.address().port}`;
  // A settings file from before VOICEVOX has an empty Voice ID for the producer.
  await service.saveConfig({ mode: 'irodori', voices: { producer: '' }, voicevox: { baseUrl, speed: 1.2 } });

  assert.deepEqual((await service.listVoicevox()).map(v => v.voice), ['voicevox:青山龍星/喜び', 'voicevox:青山龍星/ノーマル']);
  const line = { projectId: 'p', beatId: 'b1', speaker: 'producer', displayText: '你好', ttsText: 'こんにちは' };
  const made = await service.synthesizeLine(line);
  assert.equal(made.mocked, false);
  assert.equal(made.voiceId, 'voicevox:青山龍星/ノーマル');
  const synthesis = calls.find(call => call.path === '/synthesis');
  assert.equal(synthesis.speaker, '77');
  assert.equal(JSON.parse(synthesis.body).speedScale, 1.2);
  assert.equal(calls.find(call => call.path === '/audio_query').text, 'こんにちは');

  assert.equal((await service.synthesizeLine(line)).cached, true);
  await service.saveConfig({ voicevox: { pitch: 0.05 } });
  assert.equal((await service.synthesizeLine(line)).cached, false, 'another tone is another take');

  await service.saveConfig({ voicevox: { baseUrl: 'http://127.0.0.1:1' } });
  await assert.rejects(service.synthesizeLine({ ...line, ttsText: '別の台詞' }), { code: 'voicevox-offline' });
});
