<p align="center">
  <img src="client/public/lycheecut.png" width="76" height="76" alt="LycheeCut" />
</p>

<h1 align="center">LycheeCut（荔剪）</h1>

<p align="center">按文稿剪句子，在时间线上逐帧精修。AI 提出修改，你预览后再决定。</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-F32F3F?style=flat-square&amp;labelColor=30363D" alt="License: MITNC-1.0" /></a>
  <a href="client/scripts/README.md"><img src="https://img.shields.io/badge/macOS_%7C_Windows-42629D?style=flat-square" alt="macOS | Windows" /></a>
  <a href="contracts/mcp/v1/README.md"><img src="https://img.shields.io/badge/MCP-stdio-087F71?style=flat-square&amp;labelColor=30363D" alt="MCP: stdio" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  &nbsp; / &nbsp;
  <a href="#本地开发">快速开始</a> · <a href="#大模型配置">AI</a> · <a href="#mcp-连接">MCP</a> · <a href="docs/README.md">文档</a>
</p>

[![荔剪多轨工作台。左侧浏览三段海岸素材，中间预览列车镜头，右侧调色，下方排列字幕、视频与两条音轨。](docs/images/workspace.jpg)](docs/images/workspace.jpg)

**荔剪是一款本地优先的桌面视频编辑器。** 打开应用就能以访客身份剪辑。素材库、预览、文稿和时间线共用一个工程，切换视图时会保留播放头、选区和撤销记录。

| 文稿精剪与 AI 试剪 | 竖屏导出预览 |
| --- | --- |
| [![点击第三句定位到帆船画面，在 AI 试剪面板中输入字幕修改要求。](docs/images/transcript.jpg)](docs/images/transcript.jpg) | [![将横屏素材的 9:16 取景框拖动到灯塔位置，右侧显示导出设置。](docs/images/export.jpg)](docs/images/export.jpg) |
| 点一句台词跳到对应画面。勾选要剪掉的句子，先试听前后衔接。 | 拖动 9:16 取景框，让灯塔留在画面内。横屏母版保持原样。 |

*点击截图可查看大图。截图来自荔剪前端，使用「海岸慢车」演示工程、AI 生成的插画和模拟媒体数据。*

## 当前能力

- **剪画面**　导入视频、图片和音频，在多轨时间线上分割、移动、编组或波纹删除片段。用关键帧控制缩放，配合三段色轮调色。[时间线操作](docs/时间线精剪操作.md)
- **剪声音**　查看波形，对齐独立录音，调整各轨音量和淡入淡出，用调音台检查混音。
- **剪文稿**　用本地转写生成带时间码的文稿。改字幕只改文字，剪掉一句话会同时调整对应的音画。停顿可以逐处试听。
- **做版本**　在同一工程里保留多条时间线，套用字幕和画面模板，按目标画幅预览后用 FFmpeg 在本机导出。[模板与参数](docs/智能剪辑/模板与参数说明.md)

## 本地开发

### 运行前端

使用 Node.js 24 和 pnpm 12.15.0。在终端克隆仓库并启动开发服务。

```sh
git clone https://github.com/Shen-zhihao/lycheecut.git
cd lycheecut
pnpm install --frozen-lockfile
pnpm --dir client run dev
```

打开 [本地开发页面](http://127.0.0.1:1420)。浏览器适合查看 React 界面。文件选择、媒体处理和 MCP 连接依赖 Tauri 桌面端。

### 启动桌面端

安装 Rust 1.90 或更高版本及系统所需的 Tauri 2 开发依赖。按[打包说明](client/scripts/README.md)准备 Node、FFmpeg、FFprobe、Chromium Headless Shell、MLT 和本地转写资源。停止上面的前端开发服务，再从仓库根目录运行 `pnpm run desktop`。Tauri 会自行启动前端。

<details>
<summary>类型检查、测试与构建</summary>

在仓库根目录执行。仅做编译检查时，Tauri 可以使用空的资源目录。实际剪辑和打包需要完整资源。

```sh
pnpm --dir client run check
pnpm --dir client run build
pnpm run check:boundary
node -e "require('node:fs').mkdirSync('client/build/resources', { recursive: true })"
cargo fmt --manifest-path client/src-tauri/Cargo.toml -- --check
cargo check --locked --manifest-path client/src-tauri/Cargo.toml
cargo test --locked --manifest-path client/src-tauri/Cargo.toml --lib llm::
```

首次运行 Cargo 可能需要下载依赖。缓存齐全时，给 `cargo check` 和 `cargo test` 添加 `--offline` 即可离线检查。

</details>

## 大模型配置

在工作区打开 **AI 剪辑 → 模型配置**，选择模型并保存。可以用下面这条要求试剪截图中的字幕。

> 把第三句改成「白帆驶入盛夏」，保留原来的时长。

先预览候选，勾选想保留的修改，再点击 **应用选中** 并确认。你可以让助手改字幕、剪掉一句话、调节片段音量或插入空镜。无法通过校验的候选不会写入时间线。

- **本机模型**　Ollama 和 LM Studio 可以读取本机服务提供的模型列表。Ollama 默认无需密钥。
- **云端模型**　内置 OpenAI、OpenRouter、DeepSeek、Groq、Together AI 和硅基流动。使用云端服务时，剪辑要求及相关上下文会发送给所选服务。
- **自定义服务**　在高级设置中填写兼容 OpenAI 的服务地址和模型标识。助手使用 Chat Completions 接口，默认 Ollama 路径为 `/v1/chat/completions`。

<details>
<summary>模型可以修改哪些内容</summary>

模型用本轮上下文里的临时编号引用片段、字幕和素材，例如 `c1`、`s1`、`a1`。应用会核对工程版本和候选内容。请在发送前检查选区和涉及的字幕正文。

</details>

## MCP 连接

桌面服务 `lycheecut` 和无界面服务 `lycheecut-headless` 使用独立配置，均支持标准 stdio 和分页发现。请从应用复制对应的 `mcpServers` 配置。

| 模式 | 使用场景 | 入口 |
| --- | --- | --- |
| [桌面 MCP](contracts/mcp/v1/README.md) | 查看和编辑当前工程或选区。37 项工具，实际操作取决于本机偏好和共享范围 | 固定连接用 `--stdio --pair`。Mac 支持一次性配对。Windows 通过本机命名管道桥接 |
| [无界面 MCP](contracts/mcp/headless/v1/README.md) | 在 Mac 上加载已保存的工程、批量导入、试剪、审片和导出，含桌面端的 37 个工具名及 15 个后台专用工具 | 登录后在多轨工作区点击「无界面 MCP」，检查并按需授权，复制独立配置 `--stdio --headless` |

无界面模式仅接受本机官方签名的 Codex 启动，核验已保存的登录、工作区和分级授权。普通启动仍可用访客身份进行本地剪辑。Windows 后台桥接依赖打开的编辑器，Windows 与 Linux 均未提供独立无界面引擎。

先用 `get_connection_status` 和 `get_capabilities` 检查连接与权限。无界面连接需先打开或创建工程，再用 `get_edit_context` 获取编辑上下文。`tools/list` 提供完整工具定义。

每次操作只提交给一个连接。结果不明时用原操作号查询。应用候选前，请先向用户展示本版预览并取得明确确认。

[后台桥接](docs/mcp-background-service.md) · [口播精剪](skills/talking-fine-cut/SKILL.md) · [视频审片](skills/video-review/SKILL.md) · [短剧混剪](skills/drama-trailer-montage/SKILL.md)

## 工程与配置

荔剪保留原素材，管理工程内的素材副本，并在重新打开工程时检查媒体一致性。Windows 安装程序按当前用户安装，无需管理员权限。安装时可选择工程、缓存和配置目录，分别控制 MCP 连接、工程写入、字幕正文及历史核对权限。

<details>
<summary>旧工程、开发配置与应用图标</summary>

安装名称为 `LycheeCut`，主程序为 `lycheecut`，应用标识为 `com.likeai.lycheecut`。原独立版用户可以在工作目录设置中重新选择旧目录。旧版登录状态、模型配置和 MCP 授权不会自动迁移，请重新复制 MCP 配置。

模型密钥、安装设置、工程、素材、导出文件和本机运行资源均保留在本地。提交前用 `git status` 确认范围。

### 应用图标

红底 L 形胶片由 [图标脚本](client/scripts/prepare-icons.mjs) 统一生成。运行 `pnpm --dir client run prepare:icons` 可重新生成 macOS、Windows、MCP 和前端图标。Windows 快捷方式与主程序共用同一份 ICO。

</details>

## 许可证

LycheeCut 的原创代码和文档采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)，标识为 `LicenseRef-MITNC-1.0`。符合条件的使用者可以使用、修改、分发和销售本项目。分发时须保留版权声明、许可声明和第 2 条的限制。

第 2 条不向 Anthropic、其关联方及代表它们行事的人员授权。Claude、Claude Code、爬虫等系统为这些主体的利益运行时也在排除范围内。第 2(c) 条允许独立用户为自身目的选择工具，这不会授予 Anthropic 留存本项目或将其用于训练、评估、蒸馏等用途的权利。

本项目公开源代码。由于许可证排除了特定主体，它不符合 [OSI 开源定义第 5 条](https://opensource.org/osd)。完整条款以 [LICENSE](LICENSE) 为准，原版见 [MITNC v1.0](https://github.com/the-shop/mitnc/blob/v1.0/LICENSE)。

第三方代码、字体和依赖保留各自的许可与版权声明，包括 [OpenReel 快捷键代码](client/src/shortcuts/LICENSE.OpenReel.txt)、[Tauri 安装模板](client/installer/installer.nsi)和[模板字体](packages/templates/_shared/fonts/FONT-NOTICES.txt)。
