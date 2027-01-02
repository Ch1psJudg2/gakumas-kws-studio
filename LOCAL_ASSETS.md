# 本地美术与二进制资产目录清单（Local Assets Inventory）

> 本文档供克隆纯代码仓库的远端 Agent 查阅：由于 `.gitignore` 排除了全部图片、音视频、字体、3D 模型与本地缓存，以下列出用户本机真实存在的全部美术/媒体/二进制资源目录、当前缓存覆盖率，以及「切换非默认服装后人物消失」的实测原因分析。

---

## 1. 三级资源解析链路概览（`server/r2-cache.mjs`）

所有 `/engine/library/file/<key>` 请求按以下优先级解析：

1. **Tier 1（只读外部资源包）**：`D:\Kotone3D-YMM4-V1.0-正式版\plugin\Kotone3D.YMM4\GakumasActors`（通过 `actor-pack.json` 映射角色、动作与面部特效）。
2. **Tier 1.5（工作区静态目录）**：`d:\怪文书项目\public\engine\`（静态直出 `assets/`、`secondary-motion-profiles/` 等）。
3. **Tier 2（本地磁盘 R2 镜像缓存）**：`d:\怪文书项目\cache\r2\`。
4. **Tier 3（Cloudflare R2 在线回退）**：`https://pub-2e2f5c45d3714278ab051f56652e15a6.r2.dev`（在线实测返回 `HTTP 200 OK`），自动探测本机 `127.0.0.1:7897` 代理并用 `curl.exe` 下载并原子落盘至 `cache/r2/`。

---

## 2. 工作区内全部美术 / 媒体 / 二进制资产目录（`d:\怪文书项目\`）

> 以下目录中的二进制资产均已被 `.gitignore` 排除（仅部分 `.json` / `.txt` / `.meta` / `.md` 保留在 Git 仓内）。

### 2.1 `public/presets/`（1 文件，0.08 MB）
- `public/presets/producer/p.png`：制作人（P）唯一指定黑西装剪影立绘。

### 2.2 `public/engine/assets/`（198 文件，21.40 MB）
- **`facial-effects/`**：游戏原生面部贴图与网格特效（`.png` / `.obj`），包含：
  - `atbm-eye-nohighlight/`、`hkne-eye-nohighlight/`（无高光眼）
  - `common-tears-001-{left,right}/`、`common-tears-filled-002-{left,right}/`、`common-tears-filled-003-{left,right}/`（眼泪）
  - `fktn-eye-kirakira/`、`fktn-face-decals/`、`jsna-head-gaan/`、`kcna-eye-futougou-{left,right}/`
  - `star-eyes/{amao,atbm,fktn,hmsz,hrnm,hski,hume,jsna,kcna,kllj,shro,ssmk,ttmr}/`（13 位角色星星眼）
  - *注：对应的 `manifest.json`、`star-eyes-manifest.json` 与 `material-properties.json` 已在 Git 仓内。*
- **`props/`**：5 个角色手机 `.glb` 道具模型（`mdl_prp_smartphone-{amao,fktn,hmsz,hume,ssmk}-00_smartphone.glb`）。
- **`Stickers/`**：39 张角色表情包 `.gif`（如 `仓本千奈-兴奋.gif`、`十王星南-闪亮登场.gif` 等）。
- **`ui/`**：`avatar/`（13 头像）、`key/`（13 立绘）、`sd/`（13 Q版）、`crest-coral.webp`、`crest-white.webp`、`tile-soft.webp`。
- **`audio/`**：`bgm/`、`sfx/` 及 1 个示例 `.wav`。
- **根目录**：`logo.png`、`petals.png`、`star.png`。

### 2.3 `public/engine/npc-portraits/`（51 个 `.png`，10.26 MB）
- 9 位 NPC 的 2D 立绘差分目录：`andk/`、`fobr/`、`hkne/`、`krnh/`、`mska/`、`msrn/`、`myu0/`、`sgka/`、`sson/`。

### 2.4 `public/engine/scene-shader-data/riverbed-noon/`（6 文件，1.21 MB）
- 本机包含 `clouds.glb`、`water-noisemap.png`、`water-normalmap.png`、`water-subnormalmap.png`。
- *注：`shader-data.json` 与 `README.md` 已在 Git 仓内。*

### 2.5 `public/engine/ui/`（40 文件，8.41 MB）
- ADV 对话框 UI 贴图：`arrow-down.png`、`frame-message-bg.png`、`message-bg.png`、`name-bg.png`。
- `jobs/fastfood/`（10 文件）、`loading-sd/`（26 文件）。

### 2.6 `public/engine/secondary-motion-profiles/`（52 个 `.json`，21.45 MB — 已完整上传在 Git 仓内）
- 包含基础默认服装与 `Solo1` 弹簧物理配置。
- *注意*：仓内 `bundle-derived/` 下仅有 3 个文件（`hski-cstm-0179.json`、`hume-cstm-0181.json`、`kllj-cstm-0179.json`）；其余导出服装的 `bundle-derived/<key>.json` 需走 R2 按需缓存至 `cache/r2/secondary-motion-profiles/bundle-derived/`。

### 2.7 `cache/r2/`（Tier 2 本地 R2 磁盘镜像，共约 407.1 MB）
- **`cache/r2/idols/`（322 文件，310.69 MB）**：
  - **已完整缓存 13 位角色默认服装**：
    - `amao/amao-casl.glb`
    - `atbm/atbm-schl-0000.glb`
    - `fktn/fktn-casl.glb`
    - `hkne-othr-0004/hkne-othr-0004.glb`
    - `hrnm/hrnm-schl-0000.glb`
    - `hski/hski-schl-0000-glb-hair-layer.glb`
    - `hume/hume-schl-0000.glb`
    - `jsna/jsna-schl-0000.glb`
    - `kcna/kcna-casl.glb`
    - `kllj/kllj-schl-0000.glb`
    - `krnh/krnh-casl.glb`
    - `nasr/nasr-casl-0000.glb`
    - `ssmk/ssmk-schl-0000.glb`
    - （及各自 `Texture2D/*.png`）
  - **半截中断下载目录 `hrnm-solo1/`**：仅有 16 张贴图 + 6 个 `.glb.*.tmp.part0..5` 分片 + 1 个 `.png.*.tmp`，缺少最终合并落盘的 `hrnm-cstm-0005.glb`。
- **`cache/r2/outfits/`（34 文件，36.71 MB）**：
  - `public/engine/outfit-manifest.json` 共声明了 **617 套** 服装，但**本地目前仅缓存了 2 套**：
    - `hrnm-cstm-0005/`（含 `.glb` 与 16 张 `Texture2D/*.png`）
    - `hrnm-cstm-0017/`（含 `.glb` 与 16 张 `Texture2D/*.png`）
  - 其余 **615 套** `outfits/<key>/*` 以及全部 13 套 `idols/<id>-solo1/*`、`idols/hkne-onsen/*` **均尚未在本地落盘**。
- **`cache/r2/scenes/`（16 文件，45.99 MB）**：仅缓存 2 个 3D 场景（`env_3d_adv_classroom-00-00-noon/`、`env_3d_adv_classroom-00-00-evening/`），其余 3D/2D 场景走 R2 按需拉取。
- **`cache/r2/motions/`（73 文件，12.59 MB，含 61 个 `.vmd`）**：13 个动作子包缓存（`atbm-dedicated-body`、`cmmn-body`、`cmmn-face`、`cmn-idle-preview`、`hkne-dedicated-body`、`hrnm-dedicated-body`、`hski-dedicated-body`、`hume-dedicated-body`、`kcna-dedicated-body`、`kllj-dedicated-body`、`nasr-dedicated-body`、`story-all-20261010`、`ttmr-dedicated-body`）。
- **`cache/r2/secondary-motion-profiles/bundle-derived/`（2 文件，1.12 MB）**：`hrnm-cstm-0005.json`、`hrnm-cstm-0017.json`。

### 2.8 `cache/unity-assets/runs/local-001/catalog/`（4,049 文件，5,732.83 MB）
- 供暂未启用的 Unity 6 宿主（`ENABLE_UNITY = false`）使用的 AssetBundle 导出包（2,230 个 `.bundle`，`player-view/characters/` 含 15 位角色默认服装 bundle，`player-view/scenes/` 含教室与天台 bundle）。当前默认 WebGL 引擎不直接读取 `.bundle`。

### 2.9 其他工作区资源目录
- **`media/`（0 文件）**：用户自定义上传媒体空目录（`backgrounds/`、`bgm/`、`props/`、`sfx/`）。
- **`projects/demo-christmas/audio/tts/`（6 个 `.wav`，2.12 MB）**：示例工程已合成的 TTS 语音（`project.kws.json` 已在 Git 仓内）。
- **`native-engine/unity/CreatorPlayer/Assets/Resources/DialogueFonts/`（63.82 MB）**：3 个中文字体本体（`LXGWWenKai-Regular.ttf`、`NotoSansCJKsc-Regular.otf`、`NotoSerifCJKsc-Regular.otf`；对应的 `.txt` 授权与 `.meta` 已在 Git 仓内）。
- **`native-engine/resources/common/shared/`（8 张 `.png`，2.68 MB）**：配对的 8 个 UUID `.json` 已在 Git 仓内。

### 2.10 本地 Irodori-TTS 双引擎与 16 角色 LoRA 语音包（均已被 `.gitignore` 排除）
- **`Irodori-TTS/`**：`v5` 主分支源码、`.venv` Python 3.12 + CUDA 12.8 运行环境、`.cache/hf/` 已缓存 `Irodori-TTS-v5-Small` / `Irodori-TTS-v4.1-Small` / `Semantic-DACVAE-Japanese-32dim` / `silentcipher`，以及 `voices/producer.wav` 制作人统一参考音色。
- **`Irodori-TTS-v4/`**：通过 `git worktree` 检出的 `v4` tag 源码，共享 `Irodori-TTS/.venv`。
- **`ttsmodel/`**：16 位角色完整 LoRA 语音包 `*_lora/` 及原始 `.zip`（其中 `asari_lora/small` 与 `rinha_lora/small` 为 `v5-Small`，其余 14 位角色 `small` 为 `v4.1-Small`，全部 16 位 `large` 为 `v4-Large`）。
- **`config/tts.local.json`**：本机 17 角色声源映射与 `mode: "irodori"` 本地配音配置。

---

## 3. 工作区外只读资源目录（`D:\`，严禁写入或修改）

### 3.1 `D:\Kotone3D-YMM4-V1.0-正式版\plugin\Kotone3D.YMM4\GakumasActors`（Tier 1 直连包，3,240 文件，1,573.90 MB）
- **`idols/`（4 位角色默认服装 `.glb` + 贴图）**：
  - `fktn/fktn-casl.glb`
  - `hmsz/hmsz-schl-0000.glb`
  - `shro/shro-casl.glb`
  - `ttmr/ttmr-casl.glb`
  - *合并结论*：Tier 1（4 位）+ Tier 2 `cache/r2/idols/`（13 位，其中 `fktn` 重叠）= **16/16 位角色的默认服装（`Default`）100% 在本地磁盘秒开**（注意 `hmsz`、`shro`、`ttmr` 的默认服装在 Tier 1 而不在 `cache/r2/idols/`）。**该包不包含任何非默认换装（无 `Solo1` / `cstm`）**。
- **`motions/`**：1,066 个 `.vmd` 文件（`actor-pack.json` 映射 1,170 条动作）。
- **`assets/facial-effects/`、`secondary-motion-profiles/`、`physics/`、`physics-loops/`**。

### 3.2 `D:\idol\gakumas`（15,025 文件，13,056.53 MB）
- 本机 DMM 版《学园偶像大师》客户端目录（含 `octo/` 资源缓存与 `gakumas_Data/`），仅在「设置 → DMM 扫描」时由 `tools/dmm_extract.py` 只读扫描提取 2D 背景。

---

## 4. 附：关于「切换非默认服装后人物直接消失」的本地实测排查结论

### 资源侧现状
- 16 位角色的 `Default` 服装 **100% 在本地磁盘**（Tier 1 + Tier 2），因此切换/渲染秒开。
- 其余 **615 套导出服装**（`outfits/<key>/*`）及全部 **`Solo1` / `Onsen` 服装**均**不在本地磁盘**；首次选用必须走 Tier 3 从 Cloudflare R2（实测在线返回 `HTTP 200 OK`）按需拉取约 **15~20 MB**（1 个 `.glb` + 13~17 张 `.png` + `bundle-derived/<key>.json`）。`cache/r2/idols/hrnm-solo1/` 中已发现上次下载中断残留的 `.glb.*.tmp.part0..5`。

### 代码侧的 3 个原因（均已修复）
1. **`public/engine/stage-bridge.js`**：新服装未就绪时，旧服装实例也被立即隐藏。现在 `castFrame()` 会用同一角色已加载的实例顶替（`standInFor()`，优先当前在场的那套），新服装就绪后自动换上；导出（`deterministic`）时若服装仍未加载成功则直接报错停止，不会导出缺人或穿错衣服的视频。
2. **`public/engine/scene-director.js`**：加载失败的实例会永久留在 `costumeEntries`。现在失败后由 `discardEntry()` 移除，并按 5 / 15 / 30 / 60 秒间隔自动重试，画面上方会提示原因。
3. **`server/r2-cache.mjs`**：现已合并 `outfit-manifest.json` 的文件大小用于校验，同时最多 8 个上游传输，超时/断流最多尝试 3 次（404 不重试）。
