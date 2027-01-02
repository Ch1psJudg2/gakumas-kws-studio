// Chinese subtitles -> Japanese lines for the voices, in character.
//
// The text goes to an OpenAI compatible chat endpoint that the user chooses and
// pays for (or runs locally). What keeps the result in character is the data in
// config/translation-personas.json: it goes into the prompt, and the answer is
// checked against it. Lines that fail are sent back once with the reason.

import fsp from 'node:fs/promises';
import path from 'node:path';
import { applyPronunciationRules, loadJsonFile } from './tts-service.mjs';

const LINES_PER_REQUEST = 30;
const CONTEXT_LINES = 12;
const FIRST_PERSONS = ['わたくし', 'わたし', 'あたし', '私', '俺', 'オレ', '僕', 'ボク'];
// Spoken the same, so either spelling will do.
const SAME_WORD = { わたし: ['私'], 私: ['わたし'], ボク: ['僕'], 僕: ['ボク'], 俺: ['オレ'] };
const KANA = /[ぁ-んァ-ヶ]/;

const RULES = `你是《学园偶像大师》（学園アイドルマスター）同人剧本的中日翻译。把中文台词译成角色本人会说的、可以直接配音的自然日语。

翻译原则
1. 先通读所有台词，弄清谁在对谁说话、前后关系和情绪，再翻译。意思、玩笑和情绪要忠实，不增加也不遗漏内容。
2. 译成口语。不要逐字直译，日语里会省略的主语就省略。中文网络梗换成日语里效果相近的说法。
3. 每个角色的自称、句尾、口癖和对别人的称呼，必须符合下面的角色资料。称呼按“说话人→被叫的人”查，不要照搬中文里的叫法；资料里没写的称呼，按两人的关系自然处理。剧本故意让角色用反常的口吻时，以剧本为准。
4. 人名一律用下面的日文写法。不要用简体字，不要自己猜读音，也不要在人名后面加假名注音或罗马字。
5. 括号（……）包住的整句是内心独白，译文保留全角括号，语气像自言自语。
6. 只写要念出来的台词：不写角色名、说明、注释、舞台指示。除了人名表和固定名称，不留英文单词，外来语写片假名。
7. 每个 id 对应一句译文，不合并、不拆分、不调换。

只输出 JSON，不要代码块和其他文字：{"lines":[{"id":"台词 id","ja":"日语台词"}]}`;

function isLocalHost(baseUrl) {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

const originOf = url => {
  try { return new URL(url).origin; } catch { return ''; }
};

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The characters a script needs: those who speak, stand there or are talked about. */
export function castOf(beats, personas, characters) {
  const text = beats.map(beat => beat.text || '').join('\n');
  const ids = new Set(beats.flatMap(beat => [beat.speaker, ...(beat.actors || []).map(actor => actor.id)]));
  for (const character of characters) {
    const names = [character.name, character.jpName, ...(character.aliases || [])];
    // One letter names ("P", "广") are ordinary text too often.
    if (names.some(name => name && name.length > 1 && text.includes(name))) ids.add(character.id);
  }
  return [...ids].filter(id => personas.characters?.[id]);
}

export function buildSystemPrompt(beats, personas, characters, notes = '') {
  const nameOf = id => characters.find(c => c.id === id)?.jpName || characters.find(c => c.id === id)?.name || id;
  const cast = castOf(beats, personas, characters);
  const cards = cast.map(id => {
    const persona = personas.characters[id];
    const calls = Object.entries(persona.calls || {}).filter(([other]) => cast.includes(other));
    return [
      `【${nameOf(id)}】`,
      persona.firstPerson?.length ? `自称「${persona.firstPerson.join('／')}」` : '',
      persona.producer ? `称制作人「${persona.producer}」${persona.producerNote ? `（${persona.producerNote}）` : ''}` : '',
      calls.length ? `称呼：${calls.map(([other, name]) => `${nameOf(other)}→「${name}」`).join('、')}` : '',
      persona.callsNote || '',
      persona.style,
    ].filter(Boolean).join('\n');
  });
  return [
    RULES,
    `人名（中文＝日文，读音仅供理解）\n${personas.names.map(n => `${n.zh}＝${n.ja}（${n.kana}）`).join('\n')}`,
    `固定名称\n${(personas.terms || []).join('\n')}`,
    `角色资料\n${cards.join('\n\n')}`,
    notes.trim() ? `用户的补充要求（优先）\n${notes.trim()}` : '',
  ].filter(Boolean).join('\n\n');
}

/** Repairs what has only one right answer: name spellings, readings in brackets, a speaker label. */
export function tidyLine(ja, personas) {
  let out = String(ja || '').trim();
  const spellings = [...personas.names.map(n => ({ from: n.zh, to: n.ja })), ...(personas.spellings || [])]
    .filter(rule => rule.from !== rule.to)
    .sort((a, b) => b.from.length - a.from.length);
  for (const { from, to } of spellings) out = out.split(from).join(to);
  for (const { ja: name } of personas.names) {
    out = out.replace(new RegExp(`^(?:【${escapeRegExp(name)}】|${escapeRegExp(name)}[：:])\\s*`, 'u'), '');
  }
  return out.replace(/([一-龠々])[（(][ぁ-んァ-ヶー・\s]+[）)]/gu, '$1').trim();
}

// 私立, オレンジ, ボクシング and the like are not the speaker.
function usesWord(text, word) {
  if (word === '私') return /私(?![立服物鉄用生])/u.test(text);
  if (/^[ァ-ヶ]+$/u.test(word)) return new RegExp(`(?<![ァ-ヶー])${word}(?![ァ-ヶー])`, 'u').test(text);
  return text.includes(word);
}

/** What is out of character or not usable in a line, in words the model can act on. */
export function lineProblems(ja, speaker, personas) {
  const text = String(ja || '');
  if (!text) return ['没有译文'];
  const problems = [];
  if ([...text].filter(char => /[\p{L}]/u.test(char)).length > 4 && !KANA.test(text)) problems.push('不是日语');
  const persona = personas.characters?.[speaker];
  if (!persona) return problems;

  const allowed = new Set((persona.firstPerson || []).flatMap(word => [word, ...(SAME_WORD[word] || [])]));
  if (allowed.size) {
    const wrong = FIRST_PERSONS.filter(word => !allowed.has(word)).find(word => usesWord(text, word));
    if (wrong) problems.push(`自称用了「${wrong}」，应为「${persona.firstPerson.join('／')}」`);
  }

  const address = persona.producer || '';
  const suffix = address.startsWith('プロデューサー') ? address.slice('プロデューサー'.length) : null;
  if (suffix && new RegExp(`プロデューサー(?!${suffix}|科)`, 'u').test(text)) {
    problems.push(`对制作人的称呼应为「${address}」`);
  } else if (suffix === null && address && !persona.producerNote && /プロデューサー(?!科)/u.test(text)) {
    problems.push(`对制作人的称呼应为「${address}」`);
  }
  for (const rule of persona.avoid || []) {
    if (new RegExp(rule.pattern, 'u').test(text)) problems.push(rule.reason);
  }
  return problems;
}

/** Reads the answer even when the model wraps it in a code block or thinks aloud first. */
export function parseAnswer(content) {
  const text = String(content || '').replace(/<think>[\s\S]*?<\/think>/gu, '');
  const starts = [text.indexOf('{'), text.indexOf('[')].filter(index => index >= 0);
  const start = Math.min(...starts);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  let parsed = null;
  try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { /* reported below */ }
  const lines = Array.isArray(parsed) ? parsed : parsed?.lines;
  if (!Array.isArray(lines)) throw new Error('翻译服务的回答不是约定的格式，请重试，或换一个模型');
  return new Map(lines.filter(line => line?.id && typeof line.ja === 'string').map(line => [String(line.id), line.ja]));
}

export function createTranslateService({ configDir, getCharacters, getPronunciation, fetchImpl = fetch }) {
  const configPath = path.join(configDir, 'translate.local.json');
  const personasPath = path.join(configDir, 'translation-personas.json');

  const readConfig = () => ({ baseUrl: '', model: '', apiKey: '', notes: '', ...loadJsonFile(configPath, {}) });
  const isReady = cfg => Boolean(cfg.baseUrl && cfg.model && (cfg.apiKey || isLocalHost(cfg.baseUrl)));

  // The key stays on the server: the page only learns whether there is one.
  function getConfig() {
    const { apiKey, ...cfg } = readConfig();
    return { ...cfg, hasKey: Boolean(apiKey), ready: isReady({ ...cfg, apiKey }) };
  }

  function mergeConfig(patch = {}) {
    const current = readConfig();
    const next = { ...current };
    for (const key of ['baseUrl', 'model', 'notes']) {
      if (typeof patch[key] === 'string') next[key] = patch[key].trim();
    }
    next.baseUrl = next.baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    if (next.baseUrl && !/^https?:\/\//i.test(next.baseUrl)) throw new Error('接口地址要以 http:// 或 https:// 开头');
    // A key belongs to the service it was entered for.
    if (originOf(next.baseUrl) !== originOf(current.baseUrl)) next.apiKey = '';
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) next.apiKey = patch.apiKey.trim();
    return next;
  }

  async function saveConfig(patch) {
    const next = mergeConfig(patch);
    await fsp.mkdir(configDir, { recursive: true });
    await fsp.writeFile(configPath, JSON.stringify(next, null, 2), 'utf8');
    return getConfig();
  }

  async function request(cfg, route, init = {}, timeoutMs = 180000) {
    let res;
    try {
      res = await fetchImpl(`${cfg.baseUrl}${route}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(error?.name === 'TimeoutError' ? '翻译服务太久没有回应，请重试' : `连不上翻译服务 ${cfg.baseUrl}，请检查地址和网络`);
    }
    if (res.ok) return res.json().catch(() => { throw new Error('翻译服务返回的不是 JSON，请检查接口地址（通常以 /v1 结尾）'); });
    const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
    const reason = {
      400: '请求被拒绝，请检查模型名',
      401: 'API Key 不正确',
      402: '账户余额不足',
      403: 'API Key 没有权限',
      404: '接口地址或模型名不正确',
      429: '请求太频繁或额度用完了',
    }[res.status] || '翻译服务出错';
    throw new Error(`${reason}（HTTP ${res.status}）${detail ? `：${detail}` : ''}`);
  }

  async function ask(cfg, messages) {
    const data = await request(cfg, '/chat/completions', { method: 'POST', body: JSON.stringify({ model: cfg.model, messages, stream: false }) });
    return String(data?.choices?.[0]?.message?.content || '');
  }

  async function listModels(patch) {
    const cfg = mergeConfig(patch);
    if (!cfg.baseUrl) throw new Error('请先填写接口地址');
    const data = await request(cfg, '/models', {}, 15000);
    return (data?.data || []).map(model => String(model.id || '').replace(/^models\//, '')).filter(Boolean);
  }

  function requireReady(cfg) {
    if (!isReady(cfg)) throw new Error('还没有设置翻译服务，请在 设置 → 中译日 里填写接口地址、模型和 API Key');
  }

  async function translateGroup(cfg, beats, targets, done, personas) {
    const characters = getCharacters();
    const nameOf = id => characters.find(c => c.id === id)?.jpName || characters.find(c => c.id === id)?.name || id;
    const first = beats.indexOf(targets[0]);
    const last = beats.indexOf(targets[targets.length - 1]);
    const scene = beats.slice(Math.max(0, first - CONTEXT_LINES), last + 1 + CONTEXT_LINES);
    const wanted = new Set(targets);
    const script = scene.map(beat => ({
      ...(wanted.has(beat) ? { id: beat.id } : {}),
      speaker: nameOf(beat.speaker),
      onStage: (beat.actors || []).map(actor => nameOf(actor.id)),
      zh: beat.text || '',
      ...(wanted.has(beat) ? {} : { ja: done.get(beat.id) || beat.ttsText || '' }),
    }));
    const messages = [
      { role: 'system', content: buildSystemPrompt(scene, personas, characters, cfg.notes) },
      { role: 'user', content: `翻译有 id 的台词。没有 id 的是前后文，只供参考，不要输出。\n${JSON.stringify(script, null, 1)}` },
    ];
    const answer = await ask(cfg, messages);
    const lines = parseAnswer(answer);
    const result = new Map(targets.map(beat => [beat.id, tidyLine(lines.get(String(beat.id)), personas)]));
    const problemsOf = beat => lineProblems(result.get(beat.id), beat.speaker, personas);

    const rejected = targets.filter(beat => problemsOf(beat).length);
    if (rejected.length) {
      const list = rejected.map(beat => `${beat.id}（${nameOf(beat.speaker)}）：${problemsOf(beat).join('；')}`).join('\n');
      const again = await ask(cfg, [
        ...messages,
        { role: 'assistant', content: answer },
        { role: 'user', content: `下面几句需要修改，只输出这几句，格式不变。如果是在引用别人的话等确实合理的情况，可以保留原样。\n${list}` },
      ]).then(parseAnswer).catch(() => new Map());
      for (const beat of rejected) {
        const fixed = tidyLine(again.get(String(beat.id)), personas);
        if (fixed && lineProblems(fixed, beat.speaker, personas).length <= problemsOf(beat).length) result.set(beat.id, fixed);
      }
    }
    return targets.map(beat => ({ beatId: beat.id, text: beat.text, ja: result.get(beat.id), notes: problemsOf(beat) }));
  }

  /** Translates the given beats with the rest of the script as context. Nothing is saved here. */
  async function translate({ beats = [], beatIds = [] }) {
    const cfg = readConfig();
    requireReady(cfg);
    const personas = loadJsonFile(personasPath, null);
    if (!personas?.characters) throw new Error('config/translation-personas.json 缺失或格式有误');
    const ids = new Set(beatIds);
    const targets = beats.filter(beat => ids.has(beat.id) && String(beat.text || '').trim());
    const results = [];
    const done = new Map();
    let error = '';
    for (let i = 0; i < targets.length; i += LINES_PER_REQUEST) {
      try {
        for (const line of await translateGroup(cfg, beats, targets.slice(i, i + LINES_PER_REQUEST), done, personas)) {
          if (!line.ja) continue;
          done.set(line.beatId, line.ja);
          results.push(line);
        }
      } catch (err) {
        // Keep what is already translated (and paid for).
        if (!results.length) throw err;
        error = err.message;
        break;
      }
    }
    if (targets.length && !results.length) throw new Error('翻译服务没有返回译文，请重试，或换一个模型');
    return { results, missing: targets.length - results.length, error };
  }

  async function test(patch) {
    const cfg = mergeConfig(patch);
    requireReady(cfg);
    const personas = loadJsonFile(personasPath, null);
    const beats = [{ id: 'test', speaker: 'kcna', text: '制作人，冰渡香名江泡的红茶真好喝！', actors: [{ id: 'kcna' }, { id: 'hkne' }] }];
    const [line] = await translateGroup(cfg, beats, beats, new Map(), personas);
    return { zh: beats[0].text, ja: line.ja, spoken: applyPronunciationRules(line.ja, getPronunciation().rules), notes: line.notes };
  }

  return { getConfig, saveConfig, listModels, translate, test };
}
