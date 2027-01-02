import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createTtsService } from '../server/tts-service.mjs';

const listen = handler => new Promise(resolve => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
});

function service(baseUrl, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kws-voice-'));
  const configDir = path.join(root, 'config');
  fs.mkdirSync(configDir);
  fs.writeFileSync(path.join(configDir, 'tts.default.json'), JSON.stringify({ mode: 'irodori', protocol: 'openai', baseUrl, timeoutMs: 300, ...extra }));
  return createTtsService({ configDir, projectsDir: path.join(root, 'projects') });
}
const line = { projectId: 'p', beatId: 'a', speaker: 'fktn', ttsText: 'こんにちは', force: true };

test('a service that is not running, hangs or refuses is told apart', async () => {
  const closed = await listen(() => {});
  const closedUrl = `http://127.0.0.1:${closed.address().port}`;
  await new Promise(resolve => closed.close(resolve));
  await assert.rejects(service(closedUrl).synthesizeLine(line), { code: 'tts-offline', status: 502 });

  const hanging = await listen(() => {});
  await assert.rejects(service(`http://127.0.0.1:${hanging.address().port}`).synthesizeLine(line), { code: 'tts-timeout', status: 504 });
  hanging.closeAllConnections();
  hanging.close();

  const refusing = await listen((req, res) => { res.statusCode = 500; res.end('unknown voice'); });
  await assert.rejects(service(`http://127.0.0.1:${refusing.address().port}`).synthesizeLine(line), e => e.code === 'tts-failed' && /unknown voice/.test(e.message));
  refusing.closeAllConnections();
  refusing.close();

  assert.equal((await service(closedUrl, { fallbackToMockOnOffline: true }).synthesizeLine(line)).mocked, true);
});
