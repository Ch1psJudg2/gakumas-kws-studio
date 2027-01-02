#!/usr/bin/env node
// Gakumas KWS Studio CLI — AI Agent & Power-User Automation Tool.
// Usage:
//   node cli/kws.mjs list
//   node cli/kws.mjs catalog [idols|scenes|cues|faces|effects|stickers|outfits] [--idol fktn] [--search keyword]
//   node cli/kws.mjs compile <script.md|xml> --id <projectId> [--title "标题"] [--merge]
//   node cli/kws.mjs inspect <projectId> [--full]
//   node cli/kws.mjs patch <projectId> --beat <beatId> --json '{"shot":"close"}'
//   node cli/kws.mjs tts <projectId> [--beat b001] [--mode irodori|mock] [--force]
//   node cli/kws.mjs validate <projectId>
//   node cli/kws.mjs tts-test

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileScriptToProject, createProjectStore, reflowProject, validateProject, patchBeat } from '../server/project-store.mjs';
import { createTtsService, orderBeatsForBatchSynthesis } from '../server/tts-service.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tts = createTtsService({
  configDir: path.join(ROOT, 'config'),
  projectsDir: path.join(ROOT, 'projects'),
});
const store = createProjectStore({
  projectsDir: path.join(ROOT, 'projects'),
  engineDir: path.join(ROOT, 'public', 'engine'),
  configDir: path.join(ROOT, 'config'),
  mediaDir: path.join(ROOT, 'media'),
  getLocalActorPackDir: () => tts.getConfig().localActorPackDir || '',
});

function parseFlags(args) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function out(obj) {
  console.log(JSON.stringify(obj, null, 2));
}

async function main() {
  const { pos, flags } = parseFlags(process.argv.slice(2));
  const cmd = pos[0] || 'help';

  if (cmd === 'help' || cmd === '--help') {
    console.log(`初星怪文书工坊 CLI (kws)
命令:
  list                                                     列出所有工程
  catalog [idols|scenes|cues|faces|effects|stickers|outfits] [--idol <id>] [--search <kw>]
  compile <scriptPath> --id <projId> [--title "..."] [--merge]
  inspect <projId> [--full]                                查看工程摘要或完整 JSON
  patch <projId> --beat <beatId> --json '<patchJson>'      局部修改某句 Beat 并重排
  tts <projId> [--beat <beatId>] [--mode irodori|mock] [--force]
  tts-test                                                 检测本地 Irodori-TTS 连通性
  validate <projId>                                        校验工程与日语专名假名`);
    return;
  }

  if (cmd === 'list') {
    return out({ projects: await store.listProjects() });
  }

  if (cmd === 'catalog') {
    const kind = pos[1] || 'summary';
    const cat = store.getServerCatalog();
    const q = String(flags.search || '').toLowerCase();
    const filter = (list, fn) => (q ? list.filter(x => fn(x).toLowerCase().includes(q)) : list);

    if (kind === 'idols') {
      return out(filter(cat.idols.map(i => ({ id: i.id, name: i.name, defaultOutfit: i.defaultOutfit, costumeCount: i.costumes.length })), x => `${x.id} ${x.name}`));
    }
    if (kind === 'outfits') {
      const idol = cat.idols.find(i => i.id === flags.idol);
      if (!idol) throw new Error('请指定 --idol <id>，例如 --idol fktn');
      return out(filter(idol.costumes, x => `${x.id} ${x.name}`));
    }
    if (kind === 'scenes') {
      return out(filter(cat.scenes, x => `${x.id} ${x.name}`));
    }
    if (kind === 'cues') return out(filter(cat.cues, x => x));
    if (kind === 'faces') return out(filter(cat.faces, x => x));
    if (kind === 'body-motions') return out(filter(cat.bodyMotions, x => `${x.id} ${x.label} ${x.owner}`).slice(0, 120));
    if (kind === 'face-motions') return out(filter(cat.faceMotions, x => `${x.id} ${x.label} ${x.owner}`).slice(0, 120));
    if (kind === 'effects') return out(cat.effects);
    if (kind === 'stickers') return out(filter(cat.stickers, x => x.name));
    return out({
      idols: cat.idols.map(i => ({ id: i.id, name: i.name, costumes: i.costumes.length })),
      sceneCount: cat.scenes.length,
      cues: cat.cues,
      faces: cat.faces,
      effects: cat.effects,
      stickerCount: cat.stickers.length,
      producerPoses: cat.producerPoses,
    });
  }

  if (cmd === 'compile') {
    const file = pos[1];
    if (!file) throw new Error('请提供剧本文件路径');
    const raw = await fs.readFile(path.resolve(file), 'utf8');
    let existing = null;
    if (flags.merge && flags.id) {
      existing = await store.getProject(String(flags.id)).catch(() => null);
    }
    const compiled = compileScriptToProject(raw, {
      title: String(flags.title || path.basename(file, path.extname(file))),
      characters: tts.getCharacters(),
      existingProject: existing,
    });
    const saved = await store.saveProject(String(flags.id || compiled.id), compiled);
    return out({ ok: true, id: saved.id, beatCount: saved.beats.length, totalDuration: saved.meta.totalDuration });
  }

  if (cmd === 'inspect') {
    const projId = pos[1];
    if (!projId) throw new Error('请提供工程 ID');
    const proj = await store.getProject(projId);
    if (flags.full) return out(proj);
    return out({
      id: proj.id,
      meta: proj.meta,
      cast: proj.cast,
      beats: proj.beats.map((b, i) => ({
        index: i + 1,
        id: b.id,
        time: `${b.startTime.toFixed(2)}s+${b.duration.toFixed(2)}s`,
        speaker: b.speaker,
        layout: b.layout,
        shot: b.shot,
        actors: b.actors.map(a => `${a.id}:${a.cue || a.pose || 'idle'}/${a.face || ''}`),
        voice: b.voice?.status || 'none',
        text: b.text,
      })),
    });
  }

  if (cmd === 'patch') {
    const projId = pos[1];
    const beatId = String(flags.beat || '');
    const patchJson = String(flags.json || '');
    if (!projId || !beatId || !patchJson) throw new Error('用法: patch <projId> --beat <beatId> --json \'{...}\'');
    const patch = JSON.parse(patchJson);
    const proj = await store.getProject(projId);
    const idx = proj.beats.findIndex(b => b.id === beatId);
    if (idx < 0) throw new Error(`找不到 Beat ID: ${beatId}`);
    proj.beats[idx] = patchBeat(proj.beats[idx], patch);
    const saved = await store.saveProject(projId, reflowProject(proj));
    return out({ ok: true, beat: saved.beats[idx], totalDuration: saved.meta.totalDuration });
  }

  if (cmd === 'tts-test') {
    return out(await tts.testConnection());
  }

  if (cmd === 'tts') {
    const projId = pos[1];
    if (!projId) throw new Error('用法: tts <projId> [--beat b001] [--mode irodori|mock] [--force]');
    const proj = await store.getProject(projId);
    const onlyBeat = flags.beat ? String(flags.beat) : null;
    const modeOverride = flags.mode ? String(flags.mode) : null;
    const eligible = (proj.beats || []).filter(beat => {
      if (onlyBeat && beat.id !== onlyBeat) return false;
      if (beat.speaker === 'narrator' && !beat.ttsText) return false;
      return Boolean(String(beat.ttsText || beat.text || '').trim());
    });
    const resultByBeatId = new Map();

    for (const beat of orderBeatsForBatchSynthesis(eligible)) {
      const res = await tts.synthesizeLine({
        projectId: proj.id,
        beatId: beat.id,
        speaker: beat.speaker,
        displayText: beat.text,
        ttsText: beat.ttsText,
        caption: beat.irodoriCaption,
        force: Boolean(flags.force),
        modeOverride,
      });
      beat.voice = {
        status: res.mocked ? 'mock' : 'ready',
        audioRelPath: res.audioRelPath,
        audioUrl: res.audioUrl,
        durationSec: res.durationSec,
        lipCurve: res.lipCurve,
        fingerprint: res.fingerprint,
        mocked: res.mocked,
        spokenText: res.spokenText,
        voiceId: res.voiceId,
      };
      resultByBeatId.set(beat.id, { beatId: beat.id, durationSec: res.durationSec, mocked: res.mocked, cached: res.cached });
    }
    const results = eligible.map(b => resultByBeatId.get(b.id));

    const saved = await store.saveProject(proj.id, reflowProject(proj));
    return out({ ok: true, projectId: saved.id, totalDuration: saved.meta.totalDuration, synthesized: results.length, results });
  }

  if (cmd === 'validate') {
    const projId = pos[1];
    if (!projId) throw new Error('请提供工程 ID');
    const proj = await store.getProject(projId);
    return out(validateProject(proj, {
      characters: tts.getCharacters(),
      pronunciationRules: tts.getPronunciation().rules,
    }));
  }

  throw new Error(`未知命令: ${cmd}（运行 node cli/kws.mjs help 查看帮助）`);
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
