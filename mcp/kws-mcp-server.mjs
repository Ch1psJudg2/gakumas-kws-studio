#!/usr/bin/env node
// Local stdio MCP Server for Gakumas KWS Studio.
// Allows any MCP-compatible AI Agent (Antigravity, Claude Code, Codex, Cursor)
// to directly query 3D idols/outfits/scenes/motions, author or patch .kws.json
// story projects, synthesize voiceovers via local Irodori-TTS, and validate output.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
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

const server = new Server(
  { name: 'gakumas-kws-studio', version: '1.0.1' },
  { capabilities: { tools: {} } }
);

const TOOLS = [
  {
    name: 'kws_list_projects',
    description: '列出本地初星怪文书工坊的所有工程（ID、标题、句数、总时长）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kws_get_catalog',
    description: '查询可用的 3D 偶像角色、617 套服装、119 个场景、动作 cue、表情 face、脸部特效、贴纸和本地媒体库。生成剧本前务必先查此目录，切勿臆造素材 ID。',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['summary', 'idols', 'outfits', 'scenes', 'pictures', 'cues', 'faces', 'bodyMotions', 'faceMotions', 'effects', 'stickers', 'media'],
          description: '查询分类，默认 summary',
        },
        idolId: { type: 'string', description: '查询 outfits 时必填，如 fktn / hkne / hski' },
        search: { type: 'string', description: '可选关键词过滤' },
      },
    },
  },
  {
    name: 'kws_get_project',
    description: '读取指定怪文书工程。默认返回精简分镜表，设置 full=true 返回完整 .kws.json。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        full: { type: 'boolean', description: '是否返回完整 JSON（默认 false 返回精简摘要）' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'kws_save_project',
    description: '保存完整 .kws.json 工程（新建或覆写），自动执行时间轴重排。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        project: { type: 'object', description: '完整 .kws.json 工程对象（含 meta、cast、beats）' },
      },
      required: ['projectId', 'project'],
    },
  },
  {
    name: 'kws_compile_script',
    description: '将 Markdown 或 XML <beat> 格式的怪文书剧本一键编译并保存为结构化 .kws.json 工程，支持 mergeExisting 保留人工已调参数。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        title: { type: 'string' },
        script: { type: 'string' },
        mergeExisting: { type: 'boolean' },
      },
      required: ['projectId', 'script'],
    },
  },
  {
    name: 'kws_patch_beat',
    description: '按稳定 beatId 局部修改、插入或删除某一句演出，不破坏其他段落与人工手调内容，并自动重排时间轴。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        action: { type: 'string', enum: ['update', 'insert_after', 'delete'], description: '默认 update' },
        beatId: { type: 'string', description: '目标 Beat ID（insert_after 时可留空插在末尾）' },
        patch: { type: 'object', description: '局部更新字段或完整新 Beat 对象' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'kws_synthesize_tts',
    description: '直接调用本地部署的 Irodori-TTS（支持逐句日语语气描述 irodoriCaption 与 189 条专名发音替换词典；若尚未安装可传 mode="mock" 生成占位时长与口型），写入 WAV 并自动提取口型曲线与重排全剧时间轴。',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        beatIds: { type: 'array', items: { type: 'string' }, description: '可选，只配音指定 Beat ID 列表；留空则全剧批量配音' },
        force: { type: 'boolean', description: '是否强制重录已有指纹缓存的台词' },
        mode: { type: 'string', enum: ['irodori', 'mock'], description: '可选临时覆盖模式' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'kws_validate_project',
    description: '校验怪文书工程：检查 ID 唯一性、日语 ttsText 残留英文、分屏角色数、留白时长与配音完整度。',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
    },
  },
  {
    name: 'kws_tts_config',
    description: '查看、更新本地 Irodori-TTS 配置（端口、协议、角色 Voice ID）或测试连接。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'update', 'test'], description: '默认 get' },
        patch: { type: 'object', description: 'action=update 时要更新的配置字段' },
      },
    },
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async request => {
  const { name, arguments: args = {} } = request.params;
  const reply = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });

  try {
    if (name === 'kws_list_projects') {
      return reply({ projects: await store.listProjects() });
    }

    if (name === 'kws_get_catalog') {
      const section = args.section || 'summary';
      const q = String(args.search || '').toLowerCase();
      const filter = (list, fn) => (q ? list.filter(x => fn(x).toLowerCase().includes(q)) : list);
      if (section === 'media') return reply(await store.listMedia());
      const cat = store.getServerCatalog();
      if (section === 'idols') return reply(filter(cat.idols.map(i => ({ id: i.id, name: i.name, defaultOutfit: i.defaultOutfit, costumeCount: i.costumes.length })), x => `${x.id} ${x.name}`));
      if (section === 'outfits') {
        const idol = cat.idols.find(i => i.id === args.idolId);
        if (!idol) throw new Error('请指定有效的 idolId，如 fktn / hkne');
        return reply(filter(idol.costumes, x => `${x.id} ${x.name}`));
      }
      if (section === 'scenes') return reply(filter(cat.scenes, x => `${x.id} ${x.name}`));
      // 2D backgrounds: `url` is the value of a background of type 2d.
      if (section === 'pictures') return reply(filter(cat.pictures, x => `${x.id} ${x.name}`));
      if (section === 'cues') return reply(filter(cat.cues, x => x));
      if (section === 'faces') return reply(filter(cat.faces, x => x));
      if (section === 'bodyMotions') return reply(filter(cat.bodyMotions, x => `${x.id} ${x.label} ${x.owner}`).slice(0, 100));
      if (section === 'faceMotions') return reply(filter(cat.faceMotions, x => `${x.id} ${x.label} ${x.owner}`).slice(0, 100));
      if (section === 'effects') return reply(cat.effects);
      if (section === 'stickers') return reply(filter(cat.stickers, x => x.name));
      return reply({
        idols: cat.idols.map(i => ({ id: i.id, name: i.name, costumeCount: i.costumes.length })),
        sceneCount: cat.scenes.length,
        cues: cat.cues,
        faces: cat.faces,
        effects: cat.effects,
        producerPoses: cat.producerPoses,
        stickerCount: cat.stickers.length,
      });
    }

    if (name === 'kws_get_project') {
      const proj = await store.getProject(String(args.projectId));
      if (args.full) return reply(proj);
      return reply({
        id: proj.id,
        meta: proj.meta,
        cast: proj.cast,
        beats: proj.beats.map((b, i) => ({
          index: i + 1,
          id: b.id,
          startTime: b.startTime,
          duration: b.duration,
          speaker: b.speaker,
          layout: b.layout,
          shot: b.shot,
          actors: b.actors,
          transition: b.transition,
          filter: b.filter,
          voiceStatus: b.voice?.status || 'none',
          text: b.text,
          ttsText: b.ttsText,
          irodoriCaption: b.irodoriCaption,
        })),
      });
    }

    if (name === 'kws_save_project') {
      const saved = await store.saveProject(String(args.projectId), args.project);
      return reply({ ok: true, id: saved.id, beatCount: saved.beats.length, totalDuration: saved.meta.totalDuration });
    }

    if (name === 'kws_compile_script') {
      const existing = args.mergeExisting ? await store.getProject(String(args.projectId)).catch(() => null) : null;
      const compiled = compileScriptToProject(String(args.script || ''), {
        title: String(args.title || args.projectId),
        characters: tts.getCharacters(),
        existingProject: existing,
      });
      const saved = await store.saveProject(String(args.projectId), compiled);
      return reply({ ok: true, id: saved.id, beatCount: saved.beats.length, totalDuration: saved.meta.totalDuration });
    }

    if (name === 'kws_patch_beat') {
      const proj = await store.getProject(String(args.projectId));
      const action = args.action || 'update';
      const beatId = String(args.beatId || '');
      if (action === 'delete') {
        proj.beats = proj.beats.filter(b => b.id !== beatId);
      } else if (action === 'insert_after') {
        const idx = beatId ? proj.beats.findIndex(b => b.id === beatId) : proj.beats.length - 1;
        const newBeat = { id: `b${String(Date.now()).slice(-5)}`, ...(args.patch || {}) };
        proj.beats.splice(idx >= 0 ? idx + 1 : proj.beats.length, 0, newBeat);
      } else {
        const idx = proj.beats.findIndex(b => b.id === beatId);
        if (idx < 0) throw new Error(`找不到 beatId: ${beatId}`);
        proj.beats[idx] = patchBeat(proj.beats[idx], args.patch || {});
      }
      const saved = await store.saveProject(proj.id, reflowProject(proj));
      return reply({ ok: true, beatCount: saved.beats.length, totalDuration: saved.meta.totalDuration });
    }

    if (name === 'kws_synthesize_tts') {
      const proj = await store.getProject(String(args.projectId));
      const filterSet = Array.isArray(args.beatIds) && args.beatIds.length ? new Set(args.beatIds) : null;
      const eligible = (proj.beats || []).filter(beat => {
        if (filterSet && !filterSet.has(beat.id)) return false;
        if (beat.speaker === 'narrator' && !beat.ttsText) return false;
        return Boolean(String(beat.ttsText || beat.text || '').trim());
      });
      const resultByBeatId = new Map();
      for (const beat of orderBeatsForBatchSynthesis(eligible)) {
        try {
          const r = await tts.synthesizeLine({
            projectId: proj.id,
            beatId: beat.id,
            speaker: beat.speaker,
            displayText: beat.text,
            ttsText: beat.ttsText,
            caption: beat.irodoriCaption,
            force: Boolean(args.force),
            modeOverride: args.mode || null,
          });
          beat.voice = {
            status: r.mocked ? 'mock' : 'ready',
            audioRelPath: r.audioRelPath,
            audioUrl: r.audioUrl,
            durationSec: r.durationSec,
            lipCurve: r.lipCurve,
            fingerprint: r.fingerprint,
            mocked: r.mocked,
            spokenText: r.spokenText,
            voiceId: r.voiceId,
          };
          resultByBeatId.set(beat.id, { beatId: beat.id, ok: true, durationSec: r.durationSec, mocked: r.mocked });
        } catch (err) {
          beat.voice = { ...(beat.voice || {}), status: 'error', error: err?.message || String(err) };
          resultByBeatId.set(beat.id, { beatId: beat.id, ok: false, error: err?.message || String(err) });
        }
      }
      const results = eligible.map(b => resultByBeatId.get(b.id));
      const saved = await store.saveProject(proj.id, reflowProject(proj));
      return reply({ ok: true, projectId: saved.id, totalDuration: saved.meta.totalDuration, results });
    }

    if (name === 'kws_validate_project') {
      const proj = await store.getProject(String(args.projectId));
      return reply(validateProject(proj, {
        characters: tts.getCharacters(),
        pronunciationRules: tts.getPronunciation().rules,
      }));
    }

    if (name === 'kws_tts_config') {
      const action = args.action || 'get';
      if (action === 'update') return reply({ config: await tts.saveConfig(args.patch || {}) });
      if (action === 'test') return reply(await tts.testConnection());
      return reply({ config: tts.getConfig() });
    }

    throw new Error(`未知工具: ${name}`);
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
