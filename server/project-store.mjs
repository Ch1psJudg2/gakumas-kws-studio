// Project persistence, timeline reflow, validation, script compiler, and unified asset catalog.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { layClips, mediaKind } from '../shared/clips.mjs';

export const DEFAULT_PAUSE_AFTER_SEC = 0.35;

/** Applies a partial change to a beat. Japanese written here is no longer a translation that may be redone. */
export function patchBeat(beat, patch = {}) {
  const next = { ...beat, ...patch, id: beat.id };
  if ('ttsText' in patch && !('ttsSourceText' in patch)) delete next.ttsSourceText;
  return next;
}

export function estimateDurationFromText(text) {
  const clean = String(text || '').replace(/\s+/g, '');
  const len = Math.max(2, clean.length);
  return Math.round(Math.min(18, Math.max(1.2, len / 6.0 + 0.5)) * 100) / 100;
}

/**
 * Deterministically recalculate beat startTime/duration/totalDuration based on real voice WAV durations
 * (falling back to text length estimate when unvoiced) + pauseAfterSec, while respecting manualDurationSec.
 */
export function reflowProject(project) {
  const meta = {
    fps: 60,
    width: 1920,
    height: 1080,
    subtitleStyle: 'bilibili-pill',
    showSpeakerTagOnPill: false,
    defaultPauseSec: DEFAULT_PAUSE_AFTER_SEC,
    ...(project.meta || {}),
  };

  let cursor = 0;
  const beats = (project.beats || []).map((beat, idx) => {
    const id = beat.id || `b${String(idx + 1).padStart(3, '0')}`;
    const transitionDur = beat.transition && beat.transition !== 'none'
      ? Math.max(0.25, Number(beat.transitionDurationSec) || 0.55)
      : 0;
    const pauseAfterSec = Number.isFinite(Number(beat.pauseAfterSec))
      ? Math.max(0, Number(beat.pauseAfterSec))
      : meta.defaultPauseSec;

    const speechDur = beat.voice?.durationSec && Number(beat.voice.durationSec) > 0.1
      ? Number(beat.voice.durationSec)
      : estimateDurationFromText(beat.ttsText || beat.text);

    const hasManualDur = beat.manualDurationSec != null && Number(beat.manualDurationSec) > 0.2;
    const holdDur = hasManualDur ? Number(beat.manualDurationSec) : speechDur + pauseAfterSec;
    const totalBeatDur = Math.round((transitionDur + holdDur) * 1000) / 1000;
    const startTime = Math.round(cursor * 1000) / 1000;
    const speechStart = Math.round((cursor + transitionDur) * 1000) / 1000;
    cursor += totalBeatDur;

    return {
      ...beat,
      id,
      transitionDurationSec: transitionDur,
      pauseAfterSec,
      startTime,
      speechStart,
      speechDuration: Math.round(speechDur * 1000) / 1000,
      duration: totalBeatDur,
    };
  });

  return {
    ...project,
    schemaVersion: 1,
    meta: {
      ...meta,
      totalDuration: Math.round(cursor * 1000) / 1000,
    },
    beats,
    clips: layClips(project.clips, beats),
  };
}

/**
 * Validate a .kws.json project for Agent & human QA checks.
 */
export function validateProject(project, { characters = [], pronunciationRules = [] } = {}) {
  const errors = [];
  const warnings = [];
  const charIds = new Set(characters.map(c => c.id));

  if (!project || typeof project !== 'object') {
    return { valid: false, errors: ['工程文档不是合法 JSON 对象'], warnings: [] };
  }
  if (!Array.isArray(project.beats) || project.beats.length === 0) {
    errors.push('工程没有任何剧情段落 (beats)');
  }

  const seenIds = new Set();
  const latinRe = /[A-Za-z]{2,}/g;
  const pronFromSet = new Set(pronunciationRules.map(r => r.from));

  (project.beats || []).forEach((b, i) => {
    const label = `Beat #${i + 1} (${b.id || '无ID'})`;
    if (!b.id) warnings.push(`${label} 缺少稳定 id`);
    else if (seenIds.has(b.id)) errors.push(`${label} id 重复: ${b.id}`);
    else seenIds.add(b.id);

    if (b.speaker && !charIds.has(b.speaker)) {
      warnings.push(`${label} 未知说话人 ID "${b.speaker}"（将按自定义说话人显示）`);
    }
    if (!String(b.text || '').trim() && b.layout !== 'empty') {
      warnings.push(`${label} 中文字幕为空`);
    }
    if (b.speaker && b.speaker !== 'narrator' && !String(b.ttsText || '').trim()) {
      warnings.push(`${label} 缺少日语配音文本 (ttsText)，配音时将回退使用中文文本`);
    }
    if (b.ttsText) {
      const latinMatches = String(b.ttsText).match(latinRe) || [];
      const unhandled = latinMatches.filter(w => !pronFromSet.has(w));
      if (unhandled.length) {
        warnings.push(`${label} 日语 ttsText 含未在发音词典中的拉丁词: ${[...new Set(unhandled)].join(', ')}（建议改为假名）`);
      }
    }
    if (b.layout === 'split' && (!Array.isArray(b.actors) || b.actors.length < 2)) {
      warnings.push(`${label} 设为双人分屏 (split)，但出场角色不足 2 人`);
    }
    if (b.pauseAfterSec != null && Number(b.pauseAfterSec) < 0.15) {
      warnings.push(`${label} 句尾留白 (${b.pauseAfterSec}s) 偏短，建议 0.30~0.40s`);
    }
  });

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      beatCount: (project.beats || []).length,
      voicedCount: (project.beats || []).filter(b => b.voice?.audioUrl && !b.voice?.mocked).length,
      mockVoicedCount: (project.beats || []).filter(b => b.voice?.mocked).length,
      totalDurationSec: project.meta?.totalDuration || 0,
    },
  };
}

/**
 * Compile a concise script (XML <beat> format OR Markdown "[角色] 中文 | 日语 | caption: ..." format)
 * into a structured .kws.json project, optionally merging into an existing project to preserve manual tweaks!
 */
export function compileScriptToProject(rawScript, { title = '新建怪文书', characters = [], existingProject = null } = {}) {
  const aliasToId = new Map();
  for (const c of characters) {
    aliasToId.set(c.id.toLowerCase(), c.id);
    aliasToId.set(c.name.toLowerCase(), c.id);
    if (c.jpName) aliasToId.set(c.jpName.toLowerCase(), c.id);
    for (const al of c.aliases || []) aliasToId.set(String(al).toLowerCase(), c.id);
  }

  const resolveSpeaker = raw => {
    const k = String(raw || '').trim();
    if (!k) return 'narrator';
    return aliasToId.get(k.toLowerCase()) || k;
  };

  const beats = [];
  const trimmed = String(rawScript || '').trim();

  // Case 1: XML <beat ...>...</beat> script (Gakumas-Player compatible!)
  if (/<beat\b/i.test(trimmed)) {
    const re = /<beat\b([^>]*)>([\s\S]*?)<\/beat>/gi;
    let m;
    let idx = 0;
    let lastBg = existingProject?.beats?.[0]?.background || { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' };
    while ((m = re.exec(trimmed)) !== null) {
      idx += 1;
      const attrStr = m[1] || '';
      const inner = (m[2] || '').trim();
      const attrs = {};
      const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1].toLowerCase()] = am[2] ?? am[3] ?? '';
      }

      const displayMatch = inner.match(/<display[^>]*>([\s\S]*?)<\/display>/i);
      const ttsMatch = inner.match(/<tts[^>]*>([\s\S]*?)<\/tts>/i);
      const text = displayMatch ? displayMatch[1].trim() : inner.replace(/<[^>]+>/g, '').trim();
      const ttsText = ttsMatch ? ttsMatch[1].trim() : '';

      const speaker = resolveSpeaker(attrs.speaker);
      const bgVal = attrs.background || attrs.bg || '';
      if (bgVal) {
        lastBg = bgVal.startsWith('/') || /\.(png|jpe?g|webp)$/i.test(bgVal)
          ? { type: '2d', value: bgVal }
          : { type: '3d', value: bgVal };
      }

      const actorList = [];
      if (speaker === 'producer') {
        actorList.push({ id: 'producer', kind: '2d-silhouette', slot: attrs.position || 'center', pose: 'default', dimmed: false });
      } else if (speaker !== 'narrator') {
        actorList.push({
          id: speaker,
          kind: '3d',
          slot: attrs.position || 'center',
          costume: attrs.costume || 'Default',
          cue: attrs.cue || 'talk',
          face: attrs.face || 'neutral',
          effects: attrs.effect ? attrs.effect.split('|').filter(Boolean) : [],
          gaze: attrs.look || 'camera',
          dimmed: false,
        });
      }

      beats.push({
        id: attrs.id || `b${String(idx).padStart(3, '0')}`,
        speaker,
        text,
        ttsText,
        irodoriCaption: attrs['irodori-caption'] || attrs.caption || '',
        layout: attrs.layout || (actorList.length ? 'single' : 'empty'),
        shot: attrs.shot || 'medium',
        background: { ...lastBg },
        actors: actorList,
        props: [],
        transition: attrs.transition || 'none',
        filter: attrs.filter || 'none',
        bgm: attrs.bgm ? { action: attrs.bgm.toLowerCase() === 'none' ? 'stop' : 'play', file: attrs.bgm, volume: 0.45 } : { action: 'keep', file: '', volume: 0.45 },
        sfx: attrs.sfx ? attrs.sfx.split('|').filter(Boolean).map(f => ({ file: f, offsetSec: 0, volume: 0.9 })) : [],
        pauseAfterSec: DEFAULT_PAUSE_AFTER_SEC,
      });
    }
  } else {
    // Case 2: Markdown / plain-text dialogue script:
    //   # 背景: env_3d_adv_classroom-00-00-noon
    //   [藤田琴音|happy|talk] 制作人！早安！ || プロデューサー！おはよう！ || 明るく元気な声
    let idx = 0;
    let currentBg = { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' };
    let pendingTransition = 'none';
    let currentFilter = 'none';

    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('//')) continue;

      const bgCmd = line.match(/^#+\s*(?:背景|场景|bg|scene)\s*[:：]\s*(.+)$/i);
      if (bgCmd) {
        const val = bgCmd[1].trim();
        currentBg = val.startsWith('/') || /\.(png|jpe?g|webp)$/i.test(val)
          ? { type: '2d', value: val }
          : { type: '3d', value: val };
        pendingTransition = 'stripes';
        continue;
      }

      const filterCmd = line.match(/^#+\s*(?:滤镜|filter)\s*[:：]\s*(.+)$/i);
      if (filterCmd) {
        const f = filterCmd[1].trim().toLowerCase();
        currentFilter = f.includes('回忆') || f.includes('memory') ? 'memory-bw'
          : f.includes('心理') || f.includes('thought') ? 'thought-vignette'
          : 'none';
        continue;
      }

      const lineMatch = line.match(/^[\[【]([^\]】]+)[\]】]\s*(.+)$/) || line.match(/^([^:：\s]{1,12})\s*[:：]\s*(.+)$/);
      idx += 1;
      let speaker = 'narrator';
      let face = 'neutral';
      let cue = 'talk';
      let body = line;

      if (lineMatch) {
        const headParts = lineMatch[1].split(/[|,，]/).map(s => s.trim()).filter(Boolean);
        speaker = resolveSpeaker(headParts[0]);
        if (headParts[1]) face = headParts[1];
        if (headParts[2]) cue = headParts[2];
        body = lineMatch[2].trim();
      }

      const segments = body.split('||').map(s => s.trim());
      const text = segments[0] || '';
      const ttsText = segments[1] || '';
      const irodoriCaption = segments[2] || '';

      const actors = [];
      if (speaker === 'producer') {
        actors.push({ id: 'producer', kind: '2d-silhouette', slot: 'center', pose: 'default', dimmed: false });
      } else if (speaker !== 'narrator') {
        actors.push({
          id: speaker,
          kind: '3d',
          slot: 'center',
          costume: 'Default',
          cue,
          face,
          effects: [],
          gaze: 'camera',
          dimmed: false,
        });
      }

      beats.push({
        id: `b${String(idx).padStart(3, '0')}`,
        speaker,
        text,
        ttsText,
        irodoriCaption,
        layout: actors.length ? 'single' : 'empty',
        shot: 'medium',
        background: { ...currentBg },
        actors,
        props: [],
        transition: pendingTransition,
        filter: currentFilter,
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: DEFAULT_PAUSE_AFTER_SEC,
      });
      pendingTransition = 'none';
    }
  }

  // Merge preserved manualOverrides from existingProject if matching beat IDs exist
  const existingById = new Map((existingProject?.beats || []).map(b => [b.id, b]));
  const mergedBeats = beats.map(b => {
    const prev = existingById.get(b.id);
    if (!prev || !prev.manualOverrides) return b;
    const kept = { ...b };
    if (prev.manualOverrides.camera && prev.customCamera) kept.customCamera = prev.customCamera;
    if (prev.manualOverrides.actors && prev.actors) kept.actors = prev.actors;
    if (prev.manualOverrides.duration && prev.manualDurationSec) kept.manualDurationSec = prev.manualDurationSec;
    if (prev.voice && prev.ttsText === b.ttsText && prev.irodoriCaption === b.irodoriCaption) kept.voice = prev.voice;
    kept.manualOverrides = prev.manualOverrides;
    return kept;
  });

  const castIds = [...new Set(mergedBeats.flatMap(b => [b.speaker, ...(b.actors || []).map(a => a.id)]).filter(id => id && id !== 'narrator'))];
  const cast = castIds.map(id => {
    const meta = characters.find(c => c.id === id);
    return {
      id,
      name: meta?.name || id,
      kind: meta?.kind || '3d',
      costume: meta?.defaultCostume || 'Default',
    };
  });

  return reflowProject({
    id: existingProject?.id || slugifyId(title),
    schemaVersion: 1,
    meta: {
      ...(existingProject?.meta || {}),
      title,
      fps: existingProject?.meta?.fps || 60,
      width: 1920,
      height: 1080,
      subtitleStyle: existingProject?.meta?.subtitleStyle || 'bilibili-pill',
      defaultPauseSec: DEFAULT_PAUSE_AFTER_SEC,
    },
    cast,
    beats: mergedBeats,
    clips: existingProject?.clips || [],
  });
}

export function slugifyId(name) {
  const cleaned = String(name || '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `kws-${crypto.randomBytes(3).toString('hex')}`;
}

export function createStarterDemoProject() {
  return reflowProject({
    id: 'demo-christmas',
    schemaVersion: 1,
    meta: {
      title: '示例怪文书：当大家以为只有自己收到P的圣诞礼物时',
      fps: 60,
      width: 1920,
      height: 1080,
      subtitleStyle: 'bilibili-pill',
      showSpeakerTagOnPill: false,
      defaultPauseSec: 0.35,
    },
    cast: [
      { id: 'fktn', name: '藤田琴音', kind: '3d', costume: 'Default' },
      { id: 'shro', name: '筱泽广', kind: '3d', costume: 'Default' },
      { id: 'ttmr', name: '月村手毬', kind: '3d', costume: 'Default' },
      { id: 'hmsz', name: '秦谷美铃', kind: '3d', costume: 'Default' },
      { id: 'producer', name: 'P', kind: '2d-silhouette', costume: 'Default' },
    ],
    beats: [
      {
        id: 'b001',
        speaker: 'fktn',
        text: '不行～～！笑得停不下来啊～～！制作人居然只给我一个人准备了秘密礼物！',
        ttsText: 'だめ〜〜！笑いが止まらないよ〜〜！プロデューサーったら、あたしだけに秘密のプレゼントを用意してくれるなんて！',
        irodoriCaption: 'とても嬉しそうに、少し浮かれた明るい声で話す。',
        layout: 'single',
        shot: 'medium',
        background: { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' },
        actors: [
          { id: 'fktn', kind: '3d', slot: 'center', costume: 'Default', cue: 'mot_all_chr_fktn_koufun-001_in_b', face: 'mot_all_chr_cmmn_glad-b-001_in_f', effects: [], gaze: 'camera', dimmed: false },
        ],
        props: [],
        transition: 'none',
        filter: 'none',
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: 0.35,
      },
      {
        id: 'b002',
        speaker: 'producer',
        text: '（……糟了，刚才为了不让气氛尴尬，对每个人都说了「这是秘密」……）',
        ttsText: '……まずいな、さっき気まずくならないように、みんなに「これは秘密だ」と言ってしまった……',
        irodoriCaption: '焦りを押し殺した、心の中で呟く落ち着いた男性の声。',
        layout: 'single',
        shot: 'medium',
        background: { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' },
        actors: [
          { id: 'producer', kind: '2d-silhouette', slot: 'center', pose: 'default', dimmed: false },
        ],
        props: [],
        transition: 'none',
        filter: 'thought-vignette',
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: 0.35,
      },
      {
        id: 'b003',
        speaker: 'shro',
        text: '……其实昨天，制作人偷偷塞给了我一个「只属于我」的小礼物呢。',
        ttsText: '……実は昨日、プロデューサーが私だけの秘密のプレゼントをくれたんだ。',
        irodoriCaption: '静かでマイペースに、でも少し嬉しそうに微笑む声。',
        layout: 'split',
        shot: 'bust',
        background: { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' },
        actors: [
          { id: 'ttmr', kind: '3d', slot: 'left', costume: 'Default', cue: 'mot_all_chr_cmmn_think-002_in_b', face: 'mot_all_chr_cmmn_facial-all-jito1-egao2_in_f', effects: [], gaze: 'right', dimmed: true },
          { id: 'shro', kind: '3d', slot: 'right', costume: 'Default', cue: 'mot_all_chr_cmmn_tereru-a-001_in_b', face: 'mot_all_chr_cmmn_tereru-a-001_in_f', effects: [], gaze: 'left', dimmed: false },
        ],
        props: [
          { id: 'p1', src: '/engine/assets/Stickers/筱泽广-OK.gif', x: 0.84, y: 0.30, scale: 0.72, anim: 'pop' },
        ],
        transition: 'none',
        filter: 'none',
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: 0.35,
      },
      {
        id: 'b004',
        speaker: 'ttmr',
        text: '哈！？等等筱泽，他跟我说的，明明也是「千万别告诉其他人」啊！？',
        ttsText: 'はぁ！？ちょっと待って篠澤さん、プロデューサーが私に言ったのも「他の人には内緒」だったんだけど！？',
        irodoriCaption: '驚いて声を上げ、少しムッとしてツッコむ。',
        layout: 'split',
        shot: 'bust',
        background: { type: '3d', value: 'env_3d_adv_classroom-00-00-noon' },
        actors: [
          { id: 'ttmr', kind: '3d', slot: 'left', costume: 'Default', cue: 'mot_all_chr_cmmn_odoroku-001_in_b', face: 'mot_all_chr_cmmn_odoroku-001_in_f', effects: [], gaze: 'right', dimmed: false },
          { id: 'shro', kind: '3d', slot: 'right', costume: 'Default', cue: 'mot_all_chr_cmmn_odoroku-002_in_b', face: 'mot_all_chr_cmmn_odoroku-002_in_f', effects: [], gaze: 'left', dimmed: true },
        ],
        props: [],
        transition: 'none',
        filter: 'none',
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: 0.35,
      },
      {
        id: 'b005',
        speaker: 'hmsz',
        text: '……原来如此。制作人阁下，看来今晚有必要好好聊聊「时间管理」了呢♪',
        ttsText: '……なるほど。プロデューサーさん、今夜はゆっくり「時間管理」についてお話しする必要がありそうですね♪',
        irodoriCaption: 'おっとり穏やかだが、少し圧を含んで微笑む声。',
        layout: 'single',
        shot: 'close',
        background: { type: '3d', value: 'env_3d_adv_classroom-00-00-evening' },
        actors: [
          { id: 'hmsz', kind: '3d', slot: 'center', costume: 'Default', cue: 'mot_all_chr_cmmn_yubisasi-001_in_b', face: 'mot_all_chr_cmmn_facial-all-jito1-egao2_in_f', effects: [], gaze: 'camera', dimmed: false },
        ],
        props: [],
        transition: 'stripes',
        filter: 'none',
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: 0.45,
      },
      {
        id: 'b006',
        speaker: 'producer',
        text: '等、等一下！美铃，听我解释——！',
        ttsText: 'ま、待ってくれ！美鈴、説明させてくれ——！',
        irodoriCaption: '焦って慌てふためく成人男性の声。',
        layout: 'duo',
        shot: 'medium',
        background: { type: '3d', value: 'env_3d_adv_classroom-00-00-evening' },
        actors: [
          { id: 'producer', kind: '2d-silhouette', slot: 'left', pose: 'default', dimmed: false },
          { id: 'hmsz', kind: '3d', slot: 'right', costume: 'Default', cue: 'mot_all_chr_cmmn_angry-003_in_b', face: 'mot_all_chr_cmmn_angry-003_in_f', effects: ['black-lines'], gaze: 'left', dimmed: false },
        ],
        props: [],
        transition: 'none',
        filter: 'none',
        bgm: { action: 'keep', file: '', volume: 0.45 },
        sfx: [],
        pauseAfterSec: 0.5,
      },
    ],
  });
}

export function createProjectStore({ projectsDir, engineDir, configDir, mediaDir, getLocalActorPackDir }) {
  fs.mkdirSync(projectsDir, { recursive: true });

  // Ensure starter demo exists so the user sees an immediately playable 3D scene on first launch
  const demoDir = path.join(projectsDir, 'demo-christmas');
  const demoFile = path.join(demoDir, 'project.kws.json');
  if (!fs.existsSync(demoFile)) {
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(demoFile, JSON.stringify(createStarterDemoProject(), null, 2), 'utf8');
  }

  function projectFile(id) {
    const safe = slugifyId(id);
    const dir = path.resolve(projectsDir, safe);
    const rel = path.relative(projectsDir, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('无效工程 ID');
    return { id: safe, dir, file: path.join(dir, 'project.kws.json') };
  }

  async function listProjects() {
    const entries = await fsp.readdir(projectsDir, { withFileTypes: true }).catch(() => []);
    const list = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const file = path.join(projectsDir, ent.name, 'project.kws.json');
      try {
        const stat = await fsp.stat(file);
        const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
        list.push({
          id: ent.name,
          title: raw.meta?.title || ent.name,
          beatCount: (raw.beats || []).length,
          totalDuration: raw.meta?.totalDuration || 0,
          updatedAt: stat.mtime.toISOString(),
        });
      } catch { /* skip broken folders */ }
    }
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }

  async function getProject(id) {
    const { file } = projectFile(id);
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
    return reflowProject(raw);
  }

  async function saveProject(id, doc) {
    const target = projectFile(id || doc?.id || doc?.meta?.title);
    await fsp.mkdir(target.dir, { recursive: true });
    const normalized = reflowProject({ ...doc, id: target.id });
    const tmp = `${target.file}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf8');
    await fsp.rename(tmp, target.file);
    return normalized;
  }

  async function deleteProject(id) {
    const { dir } = projectFile(id);
    await fsp.rm(dir, { recursive: true, force: true });
    return { deleted: id };
  }

  function getServerCatalog() {
    const characters = JSON.parse(fs.readFileSync(path.join(configDir, 'characters.json'), 'utf8')).characters || [];
    const library = JSON.parse(fs.readFileSync(path.join(engineDir, 'library.json'), 'utf8'));
    const outfits = fs.existsSync(path.join(engineDir, 'outfit-manifest.json'))
      ? JSON.parse(fs.readFileSync(path.join(engineDir, 'outfit-manifest.json'), 'utf8'))
      : { outfits: [] };
    const motionMap = JSON.parse(fs.readFileSync(path.join(engineDir, 'gakumas-motion-map.json'), 'utf8'));

    // Build idol outfit counts & sample list (outfit-manifest.json uses `key` e.g. fktn-casl-0000)
    const OUTFIT_GROUP_LABELS = { casl: '私服', schl: '制服', trng: '训练服', cstm: '演出服' };
    const outfitsByIdol = {};
    const seenOutfitKeys = {};
    for (const o of outfits.outfits || []) {
      const idolId = o.idol || o.character || '';
      const key = o.key || o.id || '';
      if (!idolId || !key) continue;
      if (!outfitsByIdol[idolId]) {
        outfitsByIdol[idolId] = [];
        seenOutfitKeys[idolId] = new Set();
      }
      if (seenOutfitKeys[idolId].has(key)) continue;
      seenOutfitKeys[idolId].add(key);
      const groupCode = String(key).split('-')[1] || '';
      const groupLabel = OUTFIT_GROUP_LABELS[groupCode] || '其他';
      outfitsByIdol[idolId].push({
        id: key,
        name: o.name ? `[${groupLabel}] ${o.name} (${key})` : key,
      });
    }

    const idols = (library.idols || []).map(i => {
      const charInfo = characters.find(c => c.id === i.id);
      const baseCostumes = Object.entries(i.costumes || {})
        .filter(([, m]) => !m?.localOnly)
        .map(([k, m]) => ({ id: k, name: m?.name || k }));
      const extra = outfitsByIdol[i.id] || [];
      return {
        id: i.id,
        name: i.name || charInfo?.name || i.id,
        defaultOutfit: i.outfit,
        pillColor: charInfo?.pillColor || '#444',
        advGradient: charInfo?.advGradient || ['#666', '#999'],
        costumes: [{ id: 'Default', name: `默认 (${i.outfit})` }, ...baseCostumes, ...extra],
      };
    });

    const scenes = (library.scenes || []).map(s => {
      const rawId = String(s.id || '');
      const canonicalId = rawId.startsWith('env_')
        ? rawId
        : rawId.startsWith('home-') || rawId.startsWith('adv-') || rawId.startsWith('lesson-')
          ? `env_3d_${rawId.replace('-', '_')}`
          : rawId;
      return {
        id: canonicalId,
        shortId: rawId,
        name: s.name || rawId,
        kind: canonicalId.includes('2d') ? '2d' : '3d',
      };
    });

    const stickersDir = path.join(engineDir, 'assets', 'Stickers');
    const stickers = fs.existsSync(stickersDir)
      ? fs.readdirSync(stickersDir).filter(f => /\.(gif|png|webp)$/i.test(f)).sort().map(f => ({
          name: f.replace(/\.[^.]+$/, ''),
          file: f,
          url: `/engine/assets/Stickers/${encodeURIComponent(f)}`,
        }))
      : [];

    // Summarize common motion buckets for CLI/MCP/Agent use
    const motionBuckets = (motionMap.buckets || []).map(b => ({
      id: b.id,
      label: b.label || b.id,
      families: (b.families || []).map(f => ({
        id: f.id,
        label: f.label || f.id,
        count: (f.items || []).length,
        samples: (f.items || []).slice(0, 8).map(it => ({ label: it.label, title: it.title || it.label, character: it.character || 'cmmn' })),
      })),
    }));

    // Load real Chinese-labeled VMD body & face motions from Kotone3D local pack + gakumas-motion-map.json
    const bodyMotionMap = new Map();
    const faceMotionMap = new Map();
    const packDir = String(typeof getLocalActorPackDir === 'function' ? getLocalActorPackDir() : '').trim();
    const localIdolIds = new Set();

    if (packDir && fs.existsSync(path.join(packDir, 'actor-pack.json'))) {
      try {
        const pack = JSON.parse(fs.readFileSync(path.join(packDir, 'actor-pack.json'), 'utf8'));
        for (const cid of Object.keys(pack.characters || {})) localIdolIds.add(cid);
        for (const m of pack.motions || []) {
          if (!m?.id) continue;
          const entry = {
            id: m.id,
            label: m.label || m.id,
            owner: m.owner || 'cmmn',
            kind: m.kind,
            local: true,
          };
          if (m.kind === 'face') faceMotionMap.set(m.id, entry);
          else bodyMotionMap.set(m.id, entry);
        }
      } catch { /* ignore unreadable actor-pack */ }
    }

    // Merge additional motions from gakumas-motion-map.json (for the remaining 12 idols & extra clips)
    for (const bucket of motionMap.buckets || []) {
      for (const fam of bucket.families || []) {
        for (const item of fam.items || []) {
          const title = item.title || item.label || '';
          const owner = item.character || 'cmmn';
          if (item.body && !bodyMotionMap.has(item.body)) {
            bodyMotionMap.set(item.body, { id: item.body, label: title || item.body, owner, kind: 'body', local: false });
          }
          if (item.face && !faceMotionMap.has(item.face)) {
            faceMotionMap.set(item.face, { id: item.face, label: title || item.face, owner, kind: 'face', local: false });
          }
        }
      }
    }

    const bodyMotions = [...bodyMotionMap.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
    const faceMotions = [...faceMotionMap.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));

    // Mark idols that have instant local pack or local R2 disk cache files
    const r2CacheDir = path.resolve(projectsDir, '..', 'cache', 'r2');
    for (const rawIdol of library.idols || []) {
      if (rawIdol?.id && rawIdol?.pack && rawIdol?.model) {
        const packPrefix = library.packs?.[rawIdol.pack]?.r2Prefix || rawIdol.pack;
        const cachedGlb = path.join(r2CacheDir, ...String(packPrefix).split('/'), rawIdol.model);
        if (fs.existsSync(cachedGlb)) localIdolIds.add(rawIdol.id);
      }
    }
    const enrichedIdols = idols.map(idol => ({
      ...idol,
      local: localIdolIds.has(idol.id),
    }));

    const cues = [
      'idle', 'talk', 'greet', 'happy', 'glad', 'angry', 'sad', 'cry', 'surprised', 'odoroku',
      'shy', 'tereru', 'tereru-happy', 'think', 'ask', 'yes', 'no', 'doya', 'kuyashigaru',
      'akireru', 'anshin', 'koufun', 'niramu', 'yubisasi', 'watasu', 'ojigi', 'kohon',
      'sit', 'sit-001', 'sit-002', 'standup', 'walk', 'running', 'enter', 'exit',
      'eat', 'drink-stand', 'drink-sit', 'piece', 'kime', 'akkanbe', 'hisohiso-happy', 'hisohiso-sad',
    ];

    const faces = [
      'neutral', 'happy', 'angry', 'sad', 'surprised', 'shy',
      'speechless', 'unequal-eyes',
      'ikari1-egao1', 'ikari1-ikari1', 'ikari2-yowaki1', 'jiai1-egao1',
    ];

    // Facial effects that the game itself has
    const effects = ['star-eyes', 'no-highlight', 'tears', 'black-face', 'black-lines', 'unequal-eyes'];
    const producerPoses = [
      { id: 'default', name: 'P 立绘', url: '/presets/producer/p.png' },
    ];

    return {
      characters,
      idols: enrichedIdols,
      scenes,
      cues,
      faces,
      bodyMotions,
      faceMotions,
      effects,
      stickers,
      producerPoses,
      motionBuckets,
    };
  }

  async function listMedia() {
    const groups = ['backgrounds', 'props', 'bgm', 'sfx', 'external'];
    const out = {};
    for (const g of groups) {
      const dir = path.join(mediaDir, g);
      await fsp.mkdir(dir, { recursive: true });
      const items = [];
      async function walk(cur, prefix = '') {
        const entries = await fsp.readdir(cur, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
          const rel = prefix ? `${prefix}/${e.name}` : e.name;
          if (e.isDirectory()) await walk(path.join(cur, e.name), rel);
          else if (e.isFile()) {
            items.push({
              name: rel,
              url: `/media/${g}/${rel.split('/').map(encodeURIComponent).join('/')}`,
            });
          }
        }
      }
      await walk(dir);
      items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      out[g] = g === 'external'
        ? items.map(item => ({ ...item, kind: mediaKind(item.name) })).filter(item => item.kind)
        : items;
    }
    return out;
  }

  /** Titles of the projects that use a media file. */
  async function projectsUsing(url) {
    const titles = [];
    for (const { id, title } of await listProjects()) {
      const text = await fsp.readFile(projectFile(id).file, 'utf8').catch(() => '');
      if (text.includes(JSON.stringify(url))) titles.push(title);
    }
    return titles;
  }

  return {
    projectsUsing,
    listProjects,
    getProject,
    saveProject,
    deleteProject,
    getServerCatalog,
    listMedia,
  };
}
