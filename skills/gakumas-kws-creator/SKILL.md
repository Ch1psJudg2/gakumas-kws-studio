---
name: gakumas-kws-creator
description: 使用本地「初星怪文书工坊 (Gakumas KWS Studio)」创作、编排、Irodori-TTS 自动配音并校验《学园偶像大师》怪文书 3D 剧情视频工程 (.kws.json)。
---

# 初星怪文书工坊 — AI Agent 导演与制作规范

本工作区位于 `d:\怪文书项目`。你可以通过以下两种方式之一直接操作工程：
1. **MCP 工具**（推荐，注册 `node d:\怪文书项目\mcp\kws-mcp-server.mjs`）：`kws_get_catalog`、`kws_save_project`、`kws_patch_beat`、`kws_synthesize_tts`、`kws_validate_project`。
2. **命令行 CLI**：`node cli/kws.mjs <command>`（支持 `catalog` / `compile` / `inspect` / `patch` / `tts` / `validate`）。

---

## 标准制作流程（Agent 干 90%，人类微调 10%）

### 1. 先查目录，绝不臆造素材 ID
调用 `kws_get_catalog`（或 `node cli/kws.mjs catalog`）确认：
- **16 位 3D 角色 ID**：`fktn`(藤田琴音)、`hski`(花海咲季)、`ttmr`(月村手毬)、`amao`(有村麻央)、`kllj`(葛城莉莉娅)、`kcna`(仓本千奈)、`ssmk`(紫云清夏)、`shro`(筱泽广)、`hrnm`(姬崎莉波)、`hume`(花海佑芽)、`jsna`(十王星南)、`hmsz`(秦谷美铃)、`atbm`(雨夜燕)、`hkne`(冰渡香名江)、`krnh`(贺阳燐羽)、`nasr`(亚纱里老师)。
- **制作人（P）**：`speaker: "producer"`，`kind: "2d-silhouette"`，固定使用单一黑西装立绘（`/presets/producer/p.png`，`pose: "default"`）。
- **旁白**：`speaker: "narrator"`。
- **真实游戏 VMD 动作与表情库**：优先通过 `kws_get_catalog(section="bodyMotions" / "faceMotions", search="...")` 检索带中文名称的真实游戏 `.vmd` 动作与表情（`fktn`/`shro`/`hmsz`/`ttmr` 及其 1,170 条动作直接从本地 Kotone3D-YMM4 资源包秒加载），例如 `mot_all_chr_fktn_koufun-001_in_b`、`mot_all_chr_cmmn_facial-all-jito1-egao2_in_f`（眯眼笑）。
- **正版游戏贴图/网格特效**：`no-highlight`（无高光眼）、`star-eyes`（星星眼）、`tears`（眼泪）、`black-face`（黑脸，眼周与额头罩阴影，用于有压迫感的瞬间）、`black-lines`（黑线脸）、`unequal-eyes`（>< 眼）。

### 2. 遵循怪文书高观赏性导演法则
- **中文字幕与自然日配并存**：每句有声对白同时填写 `text`（中文字幕）和 `ttsText`（自然日语台词），严禁把整句机械直译或残留英文单词（专名改为片假名，系统也会自动应用 189 条专名发音替换词典）。写 `ttsText` 前先读 `config/translation-personas.json`：自称、句尾口癖（千奈「ですわ」等）、对制作人和其他角色的称呼、人名的日文写法都以它为准；人名在 `ttsText` 里写汉字，读音交给 `config/pronunciation.json`。
- **逐句撰写 Irodori 语气描述 (`irodoriCaption`)**：用一句简短日语描述说话情绪、速度与强弱，例如 `"少し照れながら、嬉しそうに早口で話す。"`；制作人台词加 `"落ち着いた成人男性の声。"`。
- **构图多样化（还原高赞 B 站怪文书观感）**：
  - 日常对话默认腰部以上中景（`shot: "medium"` 或 `"bust"`），情绪爆点切特写（`"close"`）。
  - 两人秘密对话、互相吐槽、内心对比时善用 **双人分屏 (`layout: "split"`)**，将非发言角色设为 `dimmed: true`！
  - 制作人出场时可用单人黑西装剪影，或 `layout: "duo"` 与偶像同框。
  - 心理独白用全角括号 `（……）` 包裹（自动闭口不乱动嘴），配 `filter: "thought-vignette"`；回忆段落配 `filter: "memory-bw"`。
  - 跨时间或换地点务必添加转场（`transition: "stripes"`，彩条转场，自带音效），连续正反打用 `"none"` 硬切。
  - 句尾留白 `pauseAfterSec` 默认 `0.35` 秒，笑点/冲击反转后可给 `0.45~0.65` 秒。

### 3. 自动调用本地 Irodori-TTS 配音并对齐时间轴
写完工程后，直接调用 `kws_synthesize_tts`（或 `node cli/kws.mjs tts <projectId>`）：
- 如果本机已启动 Irodori-TTS（配置在 `config/tts.local.json`），将直接合成真实日语 WAV、提取 30Hz 口型包络曲线并按真实音频时长重排全剧时间轴。
- 如果用户尚未安装 Irodori-TTS，系统会自动按 `mock` 占位模式生成合理时长与口型曲线；等用户装好后再执行一次 `kws_synthesize_tts(force=true)` 即可无缝替换为全剧真实配音！
- P（`producer`）默认由 VOICEVOX「青山龍星（ノーマル）」配音，需要用户先打开 VOICEVOX；报 `voicevox-offline` 时提醒用户打开软件，不要改成别的声音。
- 修改工程时保留 `project.clips`（用户放的附加字幕和素材）以及每句的 `voiceVolume`、`filterStrength`。

### 4. 校验与保护人工修改
- 交付前必须运行 `kws_validate_project`（或 `node cli/kws.mjs validate <projectId>`），消除错误并处理未转假名的英文单词。
- 二次修改用户已在可视化界面里微调过的工程时，**必须先用 `kws_get_project` 读取最新版，再用 `kws_patch_beat` 按稳定 `beatId` 精准局部修改**，绝对不要覆盖用户已标注 `manualOverrides` 的机位或动作！
