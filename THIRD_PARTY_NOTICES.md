# Third-Party Notices & Attributions

本项目 **初星怪文书工坊 (Gakumas KWS Studio)** 为个人本地二创工具，集成与参考了以下开源项目：

1. **Gakumas-Player** (`a1415102876-alt/Gakumas-Player`)
   - License: GNU General Public License v3.0 (`GPL-3.0-only`)
   - `public/engine/` 中移植并复用了其 Three.js 卡通渲染着色器 (`gakumas-shader.js`)、角色渲染管线 (`live-portrait.js`, `stage-renderer.js`, `scene-director.js`, `gakumas-scene.js`)、二次运动物理模块、资源清单 (`library.json`, `resource-manifest.json`, `outfit-manifest.json`, `gakumas-motion-map.json`) 及 `tools/irodori-caption-server.py`。
   - 游戏相关模型、贴图、动作与音频素材权利归各自权利人（万代南梦宫 / QualiArts）所有，不因开源代码而获得再分发许可。

2. **Three.js**
   - License: MIT License (`public/engine/vendor/three/LICENSE`)

3. **Gakumas Story Studio (GSS)** (`noobdawn/gakumas-story-studio`)
   - 参考了其多轨剧情时间轴设计理念、角色对白渐变配色表、日语专名发音替换词表与 AI Agent 导演编排规范。

4. **Irodori-TTS** (`Aratako/Irodori-TTS`)
   - 本项目通过标准本地 HTTP / Gradio 接口对接用户本机自行部署的 Irodori-TTS 服务，不内置或分发任何模型权重。
