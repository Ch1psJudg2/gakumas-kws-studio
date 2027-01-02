# 初星怪文书工坊 (Gakumas KWS Studio)

专为《学园偶像大师》同人怪文书打造的 **本地 3D 可视化剪辑 + AI Agent 自动化编排 + Irodori-TTS 配音 + 1080p MP4 一键导出** 工作台。

## 核心亮点

- **开箱即用的 3D 游戏渲染内核与素材库**：复用 `Gakumas-Player` 的 Three.js 卡通着色器、二次运动物理与 Cloudflare R2 公开资源库（覆盖 **16 位角色含冰渡香名江、617 套服装、119 个场景、全量动作/表情与脸部特效**），首次加载自动落盘缓存至 `cache/r2/`，之后离线秒开。
- **还原高赞 B 站怪文书视觉风格**：默认采用角色专属配色半透明圆角字幕框（可一键切换为游戏原生 ADV 渐变姓名条对话框），原生支持**双人分屏（发言高亮/听者压暗）**、**P 黑西装剪影立绘**、**道具/表情贴图叠加**、**带音效的马卡龙彩条转场**与**回忆黑白/心理暗角滤镜**。
- **Irodori-TTS 本地配音深度适配**：支持 OpenAI 兼容 API（含随项目提供的 `tools/irodori-caption-server.py` 逐句日语语气描述服务）与 Gradio 接口，内置 **189 条学马仕专名假名发音替换词典**，自动提取 30Hz 口型包络曲线并按真实 WAV 时长重排全剧时间轴。未安装 Irodori 前可先用内置占位模式无缝排戏。
- **中文台词按人设译成日语**：填好中文字幕，点「全部翻译」或对白栏里的翻译按钮即可。自称、口癖（如千奈的「ですわ」）、对制作人和其他角色的称呼、人名写法与读音都按 `config/translation-personas.json` 处理，不合人设的句子会自动要求重写一次。需要自备一个兼容 OpenAI 接口的大模型服务，或本机 Ollama。
- **AI Agent 极度友好（三合一）**：结构化 `.kws.json` 工程（带 `manualOverrides` 保护人类微调）+ `cli/kws.mjs` 命令行工具 + `mcp/kws-mcp-server.mjs` 本地 MCP Server + `skills/gakumas-kws-creator/SKILL.md` 导演规范。
- **本机 DMM 游戏只读扫描扩展**：可选在「设置 → DMM 扫描」里只读扫描本机 DMM 版游戏目录并提取官方高清 2D ADV 背景图。

---

## 快速启动

```powershell
# 1. 构建前端并启动一体化本地服务（默认 http://127.0.0.1:4180/）
pnpm build
pnpm start

# 或开发热更新模式（前端 5173 + 后端 4180）
pnpm dev
```

打开浏览器访问 **`http://127.0.0.1:4180/`** 即可看到内置可播放的 3D 示例怪文书工程。

---

## 接入本地 Irodori-TTS（下载安装好后执行）

1. 在你的 Irodori-TTS Python 环境中，使用随本项目附带的启动脚本拉起支持逐句语气描述 (`irodori-caption`) 的本地 API 服务：
   ```powershell
   python tools/irodori-caption-server.py --install-dir "你的Irodori目录" --checkpoint "模型路径.safetensors" --port 7862
   ```
   将各角色参考音频或说话人向量放入 Irodori 目录的 `voices/<音源ID>.wav`（或 `.speaker.safetensors`）。
2. 打开工坊右上角「**设置 → 配音**」：
   - 配音工作模式切换为 **「实时合成（Irodori-TTS / VOICEVOX）」**
   - 填写服务地址 `http://127.0.0.1:7862`（OpenAI 兼容 API）
   - 在下方映射表填入各角色的 Voice ID，点击「**检测 Irodori 连接**」→ 保存
3. 只有中文台词时，先在「**设置 → 中译日**」选择服务、填入 API Key 和模型，再点顶部「**全部翻译**」。它只处理没有日语、或中文改过的句子，不会覆盖手写的日语。
4. 点击顶部「**全部配音**」（或由 AI Agent 直接调用 `kws_synthesize_tts`），即可全剧生成日配 WAV、自动同步 3D 嘴型与时间轴时长！只想配一句时，选中它，点右侧「对白」里的「**配音**」。配音和翻译都有进度条，可以随时停止；连不上本地 TTS 时会弹窗，带你去设置里启动。
5. 想让某个角色用 **VOICEVOX**：先打开 VOICEVOX 软件，在「**设置 → 配音**」点「**检测 VOICEVOX**」，再给角色选声音。P 默认使用「青山龍星（ノーマル）」。发布作品时请按 VOICEVOX 的规定署名，例如「VOICEVOX:青山龍星」。

### 像剪辑软件一样加素材
- 把视频、图片、音频拖到**时间轴**（放在松手的时间点）或**预览画面**（放在松手的位置）；拖到别处只收进左侧「**素材**」。原文件会复制到 `media/external/`，不会被改动。
- 时间轴上的素材可以拖动、拉两端裁剪，`Delete` 删除；画面里的图片、画中画和附加字幕可以直接拖动，滚轮调大小。视频也能设为某一句的背景。
- **音量**：上下拖动声音片段上的横线，或在右侧输入 `-6`、`+3` 这样的分贝数。双击横线恢复 0 dB。
- **多条字幕**：在「对白 → 附加字幕」点「加一条」。它只显示文字，不会配音。
- **背景**：左侧「背景」里选「3D 场景」或「2D 图片」，点一下就用在当前句并立即预览。自己的图用「导入文件夹」一次全部导入（子文件夹变成分类），或用「导入图片」多选、直接拖进这一栏。图片会复制到 `media/backgrounds/`，原文件不动；鼠标移到图上可以删除。内置 2D 图片第一次显示时要下载原图（每张约 5 MB），之后读本机缓存。
- **导出**：默认由显卡在页面里直接编码，最快；「画质」决定文件大小（标准约 50 MB/分钟）。想要更小的文件，编码器选「ffmpeg · CPU x264」。
- **暗角强度**：「画面 → 滤镜」选内心独白或回忆黑白后，用滑块调节。

---

## AI Agent 接入（CLI & MCP Server）

### 方式 1：MCP Server（推荐）
在 Antigravity / Claude Code / Cursor 的 MCP 配置中添加：
```json
{
  "mcpServers": {
    "gakumas-kws-studio": {
      "command": "node",
      "args": ["d:/怪文书项目/mcp/kws-mcp-server.mjs"]
    }
  }
}
```
同时参考 [skills/gakumas-kws-creator/SKILL.md](skills/gakumas-kws-creator/SKILL.md) 导演规范。

### 方式 2：CLI 工具
```powershell
node cli/kws.mjs catalog idols
node cli/kws.mjs catalog scenes --search classroom
node cli/kws.mjs compile my_story.md --id my-ep01 --title "第1话"
node cli/kws.mjs tts my-ep01
node cli/kws.mjs validate my-ep01
```
