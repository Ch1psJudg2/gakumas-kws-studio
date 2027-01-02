// VOICEVOX as the voice of single characters, next to Irodori-TTS.
//
// The VOICEVOX app runs an HTTP engine on this computer for as long as it is open.
// A character uses it when their Voice ID is "voicevox:<voice>/<style>", for
// example "voicevox:青山龍星/ノーマル". Names are looked up in the running engine,
// since the numbers behind them are VOICEVOX's own business.

const PREFIX = 'voicevox:';
export const VOICEVOX_URL = 'http://127.0.0.1:50021';

export const isVoicevoxVoice = voice => String(voice || '').startsWith(PREFIX);

const inRange = (value, fallback, min, max) => {
  const number = Number(value ?? fallback);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
};

/** The settings that change how a line sounds, with their defaults. */
export function voicevoxTone(config = {}) {
  return {
    speed: inRange(config.speed, 1, 0.5, 2),
    pitch: inRange(config.pitch, 0, -0.15, 0.15),
    intonation: inRange(config.intonation, 1, 0, 2),
  };
}

export const voicevoxUrl = (config = {}) => String(config.baseUrl || VOICEVOX_URL).trim().replace(/\/+$/, '');

async function request(url, init, timeoutMs) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`VOICEVOX HTTP ${res.status}：${(await res.text().catch(() => '')).slice(0, 200)}`);
  return res;
}

/** Every voice and style of the running engine. */
export async function listVoicevoxVoices(config) {
  const speakers = await (await request(`${voicevoxUrl(config)}/speakers`, {}, 8000)).json();
  return speakers.flatMap(speaker => speaker.styles
    // Singing styles cannot speak.
    .filter(style => !style.type || style.type === 'talk')
    .map(style => ({ voice: `${PREFIX}${speaker.name}/${style.name}`, name: speaker.name, style: style.name, id: style.id })));
}

export async function callVoicevox({ config, voice, text, timeoutMs }) {
  const url = voicevoxUrl(config);
  const wanted = (await listVoicevoxVoices(config)).find(entry => entry.voice === voice);
  if (!wanted) throw new Error(`VOICEVOX 里没有这个声音：${voice.slice(PREFIX.length)}`);
  const query = await (await request(
    `${url}/audio_query?speaker=${wanted.id}&text=${encodeURIComponent(text)}`, { method: 'POST' }, timeoutMs,
  )).json();
  const tone = voicevoxTone(config);
  const res = await request(`${url}/synthesis?speaker=${wanted.id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...query, speedScale: tone.speed, pitchScale: tone.pitch, intonationScale: tone.intonation }),
  }, timeoutMs);
  return Buffer.from(await res.arrayBuffer());
}
