# 初星怪文书工坊 (Gakumas KWS Studio) — 项目记忆与开发规范

## 1. 项目定位与协作模式
- **项目目标**：面向《学园偶像大师》同人二创（「怪文书」）的本地 3D 可视化剪辑器 + AI Agent 自动化制片 + 本地 Irodori-TTS 配音 + 1080p60 MP4 导出工作台（工作区：`d:\怪文书项目`）。
- **协作分工**：AI Agent 承担约 90% 的剧情创作与工程编排（剧本编译、选角/动作/表情/场景/分屏、调用 Irodori-TTS 配音、脚本校验），用户在可视化界面进行约 10% 的人工微调。
- **工程修改铁律**：修改用户已在 UI 中编辑过的 `.kws.json` 工程前，必须先读取最新版，并按稳定 `beatId` 精准局部 patch，**严禁覆盖** `manualOverrides` 中的机位或动作微调。遇到方案取舍或设计选择时，先征求用户意见。

## 2. 用户硬性约束（最高优先级）
- **严格工作区本地化**：所有依赖、运行时、下载缓存、Electron `userData`/`sessionData`（已固定至 `cache/electron-userdata` 与 `cache/electron-session`）必须全部放在 `d:\怪文书项目\` 内，**严禁**写入 `%APPDATA%`、`C:\Program Files`、桌面或系统全局目录。
- **外部素材源严格只读**：`D:\Kotone3D-YMM4-V1.0-正式版`（本地 4 角色 + 1,170 条动作包）与 `D:\idol\gakumas` **严禁写入或修改**。
- **桌面形态（Pure-Web `.exe`，暂不用 Unity3D）**：通过根目录 `初星怪文书工坊.exe`（`electron/launcher.cs` 编译的无黑框启动器 -> `node_modules\electron\dist\electron.exe electron\main.cjs`）或 `启动怪文书工坊.bat` 启动，窗口内嵌纯 Web 内容。`electron/main.cjs` 默认 `ENABLE_UNITY = false`（工作区 `tools\unity\6000.3.24f1` 与 `cache\unity-assets` 已保留但暂不启用），除非用户明确要求，否则不要打开 `KWS_ENABLE_UNITY=1`。
- **跳过 Google Drive 云端备份**：用户已明确指示修改代码无需执行 Git/Google Drive 备份，除非用户主动提出。

## 3. 渲染、美术与性能红线（已踩坑验证）
- **统一清晰无光晕（Non-Bloom）WebGL 渲染**：单人、双人、三人、双人分屏（`split`）及 MP4 导出统一通过 `public/engine/stage-bridge.js` 的 `drawDirectViewport` 直接渲染（`skipPostPass: true`、`gkDeferGrade = 0`、`enableShadowAndOutline: true`），保持双人同屏那样干净锐利的卡通观感；**严禁开启** 18-pass `GakumasPostPass` 泛光扩散雾气。
- **制作人（P）唯一立绘**：P（`speaker: "producer"`、`kind: "2d-silhouette"`）只允许使用用户指定的单一黑西装立绘 `/presets/producer/p.png`（`pose: "default"`），严禁自造或替换其他立绘。
- **严禁伪造非游戏原生表情**：仅可使用真实游戏 `.vmd` 面部动作及正版贴图/网格特效（`star-eyes`、`no-highlight`、`tears`、`black-face`、`black-lines`、`unequal-eyes`）。`black-face`（黑脸）必须画在模型自带的 `Head_Face/FacialDecal/Shadow` 投影盒上（见 `facial-effects-stage.js` 的 `applyBlackFace()`）；导出的资源包里没有它的原贴图，颜色与渐变按用户提供的游戏内效果图校准，不要改回旧的近黑色假黑脸。
- **改表情不得改变动作**：同一动作有多个候选片段，选哪个只由“台词 + 角色 + 动作”决定（`seededRandom()`），不得受表情、构图或随机数影响；成套动作配 `neutral` 时保留自带表情。
- **转场统一**：所有转场都是 `src/lib/macaron-transition.ts` 的彩条转场并配 `/presets/transition/macaron-stripes.wav`；预览、时间轴和导出的时间都取自 `shared/transition.mjs`。工程里旧的 `fade`/`clock`/`wipe` 也显示为彩条。
- **播放位置只存在 `App.tsx` 的 `timeRef`**：不要再加 `currentTime` 之类的 React state，`scheduleRender` 也必须保持同一个函数，否则会出现暂停后跳回旧位置或反复重新加载工程。
- **视线旋转防仰倒（`StageAttentionController`）**：`public/engine/stage-attention.js` 的 `setTarget(id, { x, y }, duration)` 直接把旋转乘到角色根节点 `model.quaternion`（`yaw = x * 26°`、`pitch = -y * 8°`），**必须传归一化坐标且 `y` 严格为 `0`**（`stage-bridge.js` 的 `applyActorGaze` 使用 `x: ±0.45, y: 0` 并在 `setActorPose` 后立即调用 `updateAttention(0)`）。**绝对禁止传入 3D 世界坐标**（如 `y: 16` 会导致播放时人物向后仰翻 `-128°` 倒出镜头消失）。
- **防卡死显存/内存预算**：必须保持 `DirectLocalResources` 零 Blob 流式解析、贴图最大边长 `1024px`（`public/engine/portrait-texture-budget.js`）、单持久化 `StageRenderer`、串行排队加载、`MAX_LOADED_ACTORS = 6` / `MAX_LOADED_SCENES = 2` 的 LRU 淘汰与 `LivePortraitRuntime.dispose()` 完整几何体/贴图/`ImageBitmap.close()` 销毁；严禁恢复 `BeatPlayerApp.compile()` 全量重编译。
- **配音与翻译任务**：界面里统一走 `App.tsx` 的 `startJob`，逐句（翻译每 10 句）请求并报告进度，同时只跑一个，停止或出错时保留已完成的句子。配音失败由 `describeTtsFailure` 区分 `tts-offline` / `tts-timeout` / `tts-failed`，页面据此弹窗，不要改回一闪而过的提示。
- **中译日**：人设、称呼、人名只写在 `config/translation-personas.json`，读音只写在 `config/pronunciation.json`，不要写死在代码里。`ttsSourceText` 记录译文对应的中文；手写的日语没有这个字段，批量翻译不得覆盖。API Key 只存于 `config/translate.local.json`（已忽略），接口不得把它返回给页面。
- **时间轴素材 `project.clips`**：附加字幕和导入的图片/视频/音频都在这里，以 `beatId + offsetSec` 固定在某一句上；`startTime`/`length` 由 `shared/clips.mjs` 的 `layClips` 计算，前后端共用，不要手写。数组里越靠后，画面上越靠前。导入的文件放在 `media/external/`（不入库）。
- **音量**：工程里存倍数（1 = 0 dB），界面用 `src/lib/decibel.ts` 换算成 dB。每句配音的音量是 `beat.voiceVolume`，不要放进 `beat.voice`，否则重新配音会丢。预览里超过 1 倍要用 `clip-media.ts` 的 `setVolume`。
- **VOICEVOX**：角色的 Voice ID 写成 `voicevox:声音名/风格名` 就走 `server/voicevox.mjs`，编号由引擎的 `/speakers` 查得，不要写死。占位模式下所有角色都不出声。
- **分屏只有一条渲染路径**：预览和导出都走 `renderSplitFrame`，机位才会一致。清画布前必须先恢复深度/颜色写入（`clearStage`）：`HairCover` 会留下 `depthMask(false)`，不恢复就会在人物周围留下旧深度，导出成黑块。
- **特写构图**：只改 `public/engine/beat-shot-framing.js`，数值是身高的比例，不要按角色写死坐标。
- **背景目录**：由 `server/backgrounds.mjs` 生成，3D 场景只列 `beat-scene-assets.js` 里登记过的。新登记的场景要先实际渲染检查；白屏、穿墙、挡住人物的 26 个已经剔除，不要加回。旧工程的场景编号由 `sceneDirName()` 换算。
- **`stage-host.html` 的 `color-scheme` 必须和主界面一致**（`dark`），否则浏览器会在内嵌页下垫不透明白底，2D 背景在预览里全部变白。
- **导入的背景**：经 `server/media-import.mjs` 存到 `media/backgrounds/<分类>/`（不入库），分类由 `shared/background-folders.mjs` 按子文件夹得出；正在被工程使用的图不得删除。
- **动图**：GIF/WebP 贴图由 `src/lib/pictures.ts` 解码，按句内时间取帧，不要直接 `drawImage` 一个 `<img>`（只有第一帧）。
- **星星眼**：游戏只给 13 位角色做了贴图。`hkne`、`krnh`、`nasr` 由 `star-eye-compose.js` 用各自的原眼睛贴图叠加星光合成，这是用户要求的例外。
- **导出编码**：`src/lib/frame-encoder.ts` 默认用 WebCodecs 出 H.264，ffmpeg 只封装；不可用时退回 JPEG + NVENC/x264。不要用主线程的 `canvas.toBlob`：窗口在后台时每帧会等约 1 秒。画质参数在 `shared/export-quality.mjs`。
- **教室（午）的雾**：原始数据会把画面左半边染蓝，`sceneFogOverride` 把它压淡并改成中性色，不要还原。
- **二次运动物理（头发/裙摆）**：跳转、切拍后必须用 `player.settlePhysics(steps)`（不要裸调 `secondaryMotion.reset()`，否则头发会从建模姿势弹开再掉落）；导出逐帧必须传 `updateFrame(dt, { syncPhysics: true })`，不得依赖异步 worker；听者降频只能限制 `maxFixedSteps`，不足 1/60 s 的余量必须保留（清零会让 >60Hz 屏上的头发冻结）。各角色弹簧参数来自游戏还原数据，不要为“手感”随意改动。
- **面部特效坐标与遮挡（`facial-effects-stage.js`）**：OBJ 与 prefab 坐标是 Unity 左手系，必须经 `unityTransform()` / `parseObj()` 镜像 X 后再挂到 `Head_Face`；各角色脸型不同，眼泪与 `><`、黑线的网格必须按 `faceTriangles()` 贴合到该角色皮肤，否则会悬空或陷进脸里；特效材质保持 `depthTest: true`，否则会透过头发显示。`><`（`unequal-eyes`）须在绘制期间由 `applyDrawMorphs()` 用游戏原生 `b_eye.eye_014` 隐藏原眼睛，绘制后立即还原权重。
- **`_def` 贴图编码例外**：仅 `idols/nasr`、`idols/krnh` 两个默认包的 `_def` / `_lyr` 是线性数据，其余（含 `outfits/nasr-*`、`outfits/krnh-*`）均为 sRGB，统一由 `textureUsesColorSpace(kind, url)` 判断。
- **换装加载**：服装未就绪时由 `castFrame()` 用同一角色已加载的服装顶替，严禁直接隐藏；加载失败的实例必须经 `discardEntry()` 移除才能重试。

## 4. 核心目录、缓存与常用命令速查
- **服务与构建**：后端入口 `server/index.mjs`（默认 `http://127.0.0.1:4180/`，静态托管 `dist/` 与 `public/`，对代码类资源下发 `Cache-Control: no-cache`）。修改 `src/` 后必须运行 `pnpm build` 才会生效；修改 `public/engine/*.js` 后需同步递增对应 import 及 `public/engine/stage-host.html` 的 `?v=...` 参数。常用校验：`pnpm typecheck`、`pnpm build`、`pnpm test`（12 项单测，含 6 项二次运动物理）。
- **三级本地素材解析（16/16 基础偶像已全本地化）**：`server/r2-cache.mjs` 按「Tier 1 只读 `Kotone3D-YMM4` 包 → Tier 1.5 `public/engine` 静态资源 → Tier 2 `cache/r2/`（16 位基础偶像 `.glb`、贴图及常用动作已 100% 预缓存，SSD 秒开）→ Tier 3 自动探测本地 `127.0.0.1:7897` 代理 + `curl.exe` 6 路并发 Range 分片拉取并原子落盘」解析 `/engine/library/file/<key>`。
- **核心文件地图**：
  - 前端 UI 与 2D 合成：`src/App.tsx`、`src/lib/compositor.ts`（2D 字幕/分屏遮罩/P 立绘/贴纸/转场叠加在 WebGL 画布之上）、`src/components/Timeline.tsx`（时间轴竖线支持点击与拖拽 scrub）、`src/components/Inspector.tsx`、`src/components/AssetBrowser.tsx`。
  - 3D 舞台引擎：`public/engine/stage-host.html`、`public/engine/stage-bridge.js`、`public/engine/live-portrait.js`、`public/engine/stage-attention.js`、`public/engine/portrait-texture-budget.js`。
  - 工程/TTS/导出后端：`server/project-store.mjs`（工程读写、时间轴 `reflowProject`、剧本编译 `compileScriptToProject`、工程校验 `validateProject`）、`server/tts-service.mjs` + `config/tts.local.json` + `tools/irodori-caption-server.py` + `tools/irodori-worker.py`（双引擎 `v4.1-Small` / `v5-Small` 本地 Irodori-TTS 合成、自动按需拉起与显存切换、180 条专名发音替换与 30Hz 口型曲线提取）、`server/export-service.mjs`（调用 `tools/ffmpeg/ffmpeg.exe` NVENC/x264 导出 1080p60 MP4）。
  - Agent 制片入口：`cli/kws.mjs`、`mcp/kws-mcp-server.mjs`、创作工作流技能 `skills/gakumas-kws-creator/SKILL.md`（本地镜像：`.agents/skills/gakumas-kws-creator/SKILL.md`）。

## 5. GitHub 纯代码仓库协作边界（远端 Agent 必读）
- **仓内刻意排除的本地内容**（见 `.gitignore`）：全部美术/媒体/字体/3D 二进制资产（`*.png`/`*.webp`/`*.gif`/`*.glb`/`*.obj`/`*.otf`/`*.ttf`/`*.wav`/`*.mp4` 等）、编译后的启动器 `*.exe`、`cache/`、`node_modules/`、`dist/`、`exports/`、`Irodori-TTS/`、`Irodori-TTS-v4/`、`ttsmodel/`、`config/tts.local.json` 以及本地工具链（`tools/unity/`、`tools/unity-hub/`、`tools/python-venv/`、`tools/ffmpeg/`）。
- **仓内完整保留的内容**：全部前后端 / CLI / MCP / Electron / Unity C# / Shader / Python 源码、`tools/*.py`、JSON 资源清单、`public/engine/secondary-motion-profiles/` 二次运动物理数据、`config/`、`skills/`、`tests/` 及 `projects/demo-christmas/project.kws.json`。
- **本地美术资产目录清单**：用户本机完整美术/媒体/二进制资源目录、当前缓存覆盖状态（如 16/16 默认服装 vs 非默认服装 R2 缓存现状）及排查说明见 [LOCAL_ASSETS.md](LOCAL_ASSETS.md)。
- **严禁误删缺失资产引用**：在干净克隆环境中看不到 `/presets/producer/p.png`、`/engine/assets/*`、`DialogueFonts/` 字体本体或 `projects/*/audio/*.wav` 属于**预期现象**；这些文件存在于用户本机，**不要**删除代码中的引用路径或 Unity 的 `.meta` 文件。
- **忽略本机绝对路径**：上文及 `config/tts.default.json`、`README.md`、`SKILL.md` 中出现的 `d:\怪文书项目`、`D:\Kotone3D-YMM4-V1.0-正式版`、`D:\idol\gakumas` 均为用户本机 Windows 路径，不要尝试在远端环境中访问或无故批量改写（除非任务明确要求）。
- **远端校验标准**：在干净克隆仓库中以 `pnpm typecheck && pnpm test && pnpm build` 作为代码自检标准（均不依赖美术资产或本地缓存）。带贴图/音频的 3D 实时画面、Irodori-TTS 合成与 FFmpeg MP4 导出统一由用户拉回本机验证。
