<p align="center">
  <img src="client/public/lycheecut.png" width="76" height="76" alt="LycheeCut" />
</p>

<h1 align="center">LycheeCut</h1>

<p align="center">Find shots by description, cut by sentence, and keep your subject in frame as you switch to portrait.</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-F32F3F?style=flat-square&amp;labelColor=30363D" alt="License: MITNC-1.0" /></a>
  <a href="client/scripts/README.md"><img src="https://img.shields.io/badge/macOS_%7C_Windows-42629D?style=flat-square" alt="macOS | Windows" /></a>
  <a href="contracts/mcp/v1/README.md"><img src="https://img.shields.io/badge/MCP-stdio-087F71?style=flat-square&amp;labelColor=30363D" alt="MCP: stdio" /></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
  &nbsp; / &nbsp;
  <a href="#local-development">Quick start</a> · <a href="#local-vision-tools">Local vision tools</a> · <a href="#smart-assembly">Smart assembly</a> · <a href="#ai-editing">AI editing</a> · <a href="#mcp-connections">MCP</a> · <a href="docs/README.md" title="Documentation in Chinese">Docs</a>
</p>

[![LycheeCut showing a coastal train in the viewer, three source clips, color wheels, captions and two audio tracks.](docs/images/workspace.jpg)](docs/images/workspace.jpg)

**LycheeCut is a local-first desktop video editor.** Search your footage in Chinese, isolate and track a subject, fine-tune a multitrack edit frame by frame, and make a portrait copy of a landscape cut. You can start without signing in. Open **AI 剪辑 → 智能成片** to match B-roll to dialogue or assemble a rough cut from a Chinese description. Review the shots before applying the edit.

| Transcript and AI editing                                                                                                                                     | Portrait export preview                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![The third line cues the sailboat shot. A draft prompt asks the assistant to shorten the caption.](docs/images/transcript.jpg)](docs/images/transcript.jpg) | [![A 9:16 crop frames the lighthouse inside a landscape shot. The export panel shows the output settings.](docs/images/export.jpg)](docs/images/export.jpg) |
| Click a line to jump to its shot. Select sentences to cut and listen to the result before applying it.                                                        | Drag the 9:16 frame to keep the lighthouse in view. The landscape master stays intact.                                                                      |

_Click any screenshot to enlarge it. These captures show the Chinese interface running the Coastal Train demo with AI-generated illustrations and simulated media data._

## What you can do

- **Edit the picture.** Import video, images and audio. Split, move, group or ripple-delete clips on a multitrack timeline. Animate a zoom with keyframes and grade shadows, midtones and highlights. [Timeline guide (中文)](docs/时间线精剪操作.md)
- **Mix sound.** Use waveforms to sync a separate recording, set track levels and fades, then check the master output.
- **Edit the transcript.** Transcribe locally to get timecoded lines. Correcting a caption changes its text. Cutting a sentence removes the corresponding picture and sound. Listen to individual pauses before trimming them.
- **Make alternate cuts.** Keep multiple timelines in one project, apply a caption or motion template, and preview the framing before exporting locally with FFmpeg. [Templates and parameters (中文)](docs/智能剪辑/模板与参数说明.md)

## Local vision tools

Each tool works independently. Analysis and search run on your computer without an API key. [Vision models](#local-vision-models) download on demand. Existing projects open without migration.

- **[Scene analysis and search](docs/时间线精剪操作.md#ai-场景理解与素材语义搜索)** (中文) — Open **素材 → AI 场景与语义搜索** and click **分析素材画面**. Try “海边散步的人” (someone walking by the sea) to find shots and stills without tagging or renaming files. Open a result in the source monitor to check the suggested in and out points. When you reopen the project, run analysis again to reuse the local index for unchanged footage.
- **[Subject cutout and tracking](docs/时间线精剪操作.md#主体抠图与跟踪)** (中文) — In **片段属性 → 主体抠图**, draw a box around a person or object on a clear frame. Tracking runs in both directions. Refine the matte with a brush, blur the background, or attach a label or blur to the moving subject. Analyze up to 12 seconds of forward video at normal speed per pass.
- **[Automatic reframing](docs/时间线精剪操作.md#智能横竖屏重构)** (中文) — In **片段属性 → 智能横竖屏重构**, choose a ratio such as 9:16 and a follow speed. Preview the crop and adjust focus points by hand. Select **生成重构副本** to keep the original timeline and carry audio, captions and color grading into the new cut. A saved matte can guide the crop.

## Smart assembly

Open **AI 剪辑 → 智能成片** and try `从「海边的日落」剪成 20 秒高光，每镜 3 秒，竖屏，暖色调` for a warm portrait cut of seaside sunsets. Click **本机理解** to fill in the settings locally, review the source selection and timing, then click **生成预览**. You can also set the options by hand. Neither path requires an API key.

- **高光粗剪** ranks shots by visual similarity, variety and usable duration. Skip or reorder shots and check the source ranges. Applying this proposal rearranges the main picture track. Complex overlays and synchronized audio can prevent an automatic cut.
- **文稿配空镜** matches B-roll to captions, a verified transcript from this session, or a description. It adds a muted video track and preserves the existing audio and captions.
- **包装与调音** combines titles, caption styling, motion, color, measured audio adjustments and reframing. Remove individual options and preview the revised cut before applying it. Undo restores the original edit in one step.

**查找画面** opens matches without editing. **抠图与跟踪** works on one clip. The optional **用模型理解** button asks for confirmation and can incur a charge. It sends only your current instruction and a temporary ID as project context. The [regular AI assistant](#ai-editing) remains available. [Detailed steps and limitations](docs/时间线精剪操作.md#智能成片) (中文).

## Local development

### Run the frontend

Use Node.js 24 and pnpm 12.15.0.

```sh
git clone https://github.com/Shen-zhihao/lycheecut.git
cd lycheecut
pnpm install --frozen-lockfile
pnpm --dir client run dev
```

Open [the local development page](http://127.0.0.1:1420) to explore the React interface. File pickers, media processing and MCP connections require the Tauri desktop app.

### Run the desktop app

Install Rust 1.90 or later and the Tauri 2 development prerequisites for your platform. Follow the [packaging guide (中文)](client/scripts/README.md) to prepare Node, FFmpeg, FFprobe, Chromium Headless Shell, MLT and the local transcription resources. Stop the frontend server above, then run `pnpm run desktop` from the repository root. Tauri starts its own frontend server.

<details>
<summary>Type checks, tests and builds</summary>

Run these commands from the repository root. An empty resource directory is sufficient for compile checks. Editing media and packaging the app require the full resources.

```sh
pnpm --dir client run check
pnpm --dir client run build
pnpm run check:boundary
node -e "require('node:fs').mkdirSync('client/build/resources', { recursive: true })"
cargo fmt --manifest-path client/src-tauri/Cargo.toml -- --check
cargo check --locked --manifest-path client/src-tauri/Cargo.toml
cargo test --locked --manifest-path client/src-tauri/Cargo.toml --lib llm::
```

Cargo may need to download dependencies on the first run. Once cached, add `--offline` to `cargo check` and `cargo test` for offline checks.

</details>

## Local vision models

Manage portrait matting (25.9 MB), foreground segmentation (4.6 MB), and Chinese image/text retrieval (191 MB including vocabulary) in **工作区 → 组件管理**. The desktop app downloads a model only when you install it or first run an analysis that needs it. It checks the file size and SHA-256 digest. Built-in macOS segmentation, manual framing, and playback or export of saved mattes and framing tracks work without downloading models.

See the [local vision component notes](packages/renderer/VISION-MODELS.md) for model sources and licensing information.

You can check storage use and clear the current workspace’s scene index under **工作区 → 组件管理 → 语义索引缓存**. The next analysis rebuilds it as needed. This leaves your projects, media and installed models intact.

## AI editing

Open **AI 剪辑** (AI editing) → **模型配置** (Model settings), choose a model and save it. The sample project shows how to request a shorter subtitle.

> Shorten the third caption to “白帆驶入盛夏” and keep its original timing.

Preview the proposal, select the changes you want, then click **应用选中** (Apply selected) and confirm. The assistant can revise captions, cut sentences, adjust clip volume or insert B-roll. A proposal that fails validation leaves the timeline unchanged.

- **Local models.** Ollama and LM Studio can list models from a local server. Ollama requires no API key by default.
- **Cloud models.** Presets include OpenAI, OpenRouter, DeepSeek, Groq, Together AI and SiliconFlow. When you choose a cloud service, it receives the editing instruction and relevant context.
- **Custom providers.** Enter an OpenAI-compatible base URL and model ID in advanced settings. The assistant uses the Chat Completions API. The default Ollama endpoint is `/v1/chat/completions`.

<details>
<summary>What the model can reference</summary>

The model identifies clips, captions and assets by temporary references such as `c1`, `s1` and `a1`. The app checks the project revision and validates the proposed edits. Review the selected range and caption text before sending a request.

</details>

## MCP connections

Open **Agent 连接** (Agent connections). LycheeCut discovers local installations of Codex, Claude Code, Cursor, Gemini CLI and VS Code. Select the client and scope, then confirm. LycheeCut adds a single `lycheecut` service to that client's user configuration. No JSON editing is required. Restart the client or start a new session to load the configuration.

- **Register only** enables automatic registration. Clients discovered on subsequent launches start with no project access.
- **Connect all available clients** applies your selection to available and pending clients. To change an existing connection, select the scope and click **更新** (Update) for that client.
- You control permissions per client. Disconnecting invalidates its registered credential and preserves saved projects. LycheeCut leaves existing manual configurations alone.

| Scope                                                              | Availability                                                                                     | Permissions                                                                                                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Current desktop project](contracts/mcp/v1/README.md)              | macOS and Windows, 43 tools. The editor must be open. The connection follows the active project. | Read-only by default. Opt into editing, caption text, operation history, import and export separately.                                              |
| [Independent local workspace](contracts/mcp/headless/v1/README.md) | macOS, 58 tools. No login required. Each client gets an isolated offline folder.                 | Listing only by default. Import, processing, caption text, preview and export require separate grants. Access expires after eight hours.            |
| [Account workspace](contracts/mcp/headless/v1/README.md)           | macOS, 58 tools. Work with saved account projects even when the editor is closed.                | Sign in, check your account permissions and confirm which client can use them. Recheck after changing accounts, permissions or working directories. |

A denied operation never switches to another workspace. Other stdio clients can still use manual setup under **账号权限与其他客户端**. See the [registration and cleanup guide (中文)](docs/mcp-background-service.md).

Start with `get_connection_status` and `get_capabilities`. On a new headless connection, open or create a project before requesting `get_edit_context`. Use `tools/list` for complete tool definitions.

Both [desktop MCP](contracts/mcp/v1/README.md#本机画面分析与重构) and [headless MCP](contracts/mcp/headless/v1/README.md#本机画面分析与重构) use installed vision models only. Install the models you need in the desktop app. Run `analyze_scenes` on authorized footage, call `search_assets` with a Chinese description, then page through matches with `read_scene_results`. The `preview_subject` and `preview_reframe` tools create proposals for review and confirmation.

Both MCP servers support `preview_story_edit`. For highlights and B-roll, pass the most recent successful scene analysis job ID for the current snapshot as `indexJobId`. Finishing edits work without an index. The candidate summary identifies the selected source ranges and their positions in the output, in frames at 30 fps. See the [desktop](contracts/mcp/v1/README.md#高光粗剪配空镜与成片收尾) and [headless](contracts/mcp/headless/v1/README.md#高光粗剪配空镜与成片收尾) protocols for permissions and confirmation steps.

Submit each operation through one connection. If the outcome is unclear, check the original operation ID. Show the user the current preview and get explicit confirmation before applying edits.

[Background bridge](docs/mcp-background-service.md) · [Talking-head editing](skills/talking-fine-cut/SKILL.md) · [Video review](skills/video-review/SKILL.md) · [Trailer montage](skills/drama-trailer-montage/SKILL.md)

## Projects and settings

LycheeCut preserves source files, manages media copies and checks them when you reopen a project. The Windows installer runs per user without administrator privileges. Choose the project, cache and configuration directories and set separate permissions for MCP access, project writes, caption text and operation history.

<details>
<summary>Existing projects, local configuration and icons</summary>

The app is named `LycheeCut`, the executable is `lycheecut` and the application identifier is `com.likeai.lycheecut`. If you used the earlier standalone editor, select its original folder in the working directory settings. Sign-in state, model settings and MCP permissions do not migrate automatically. Copy fresh MCP settings from the app.

Keep API keys, installer settings, projects, source media, exports and runtime resources local. Check `git status` before committing.

### App icon

The [icon generator](client/scripts/prepare-icons.mjs) draws the red filmstrip L. Run `pnpm --dir client run prepare:icons` to regenerate the icons for macOS, Windows, MCP and the frontend. Windows shortcuts use the same ICO as the executable.

</details>

## License

Original LycheeCut code and documentation use [MIT + NO CLAUDE (MITNC-1.0)](LICENSE), identified by `LicenseRef-MITNC-1.0`. Eligible users may use, modify, redistribute and sell the work. Copies and substantial portions must retain the copyright notice, permission notice and Section 2 restrictions.

Section 2 excludes Anthropic, its affiliates and those acting on their behalf. It also excludes systems such as Claude, Claude Code and crawlers when operating for their benefit. Section 2(c) lets independent users choose tools for their own purposes. It grants Anthropic no rights to retain the work or use it for training, evaluation or distillation.

LycheeCut is source-available. The exclusions are incompatible with [Section 5 of the Open Source Definition](https://opensource.org/osd). See [LICENSE](LICENSE) for the full terms and [MITNC v1.0](https://github.com/the-shop/mitnc/blob/v1.0/LICENSE) for the upstream text.

Third-party code, fonts and dependencies retain their own terms and notices, including the [OpenReel keyboard shortcuts](client/src/shortcuts/LICENSE.OpenReel.txt), [Tauri installer template](client/installer/installer.nsi) and [template fonts](packages/templates/_shared/fonts/FONT-NOTICES.txt).
