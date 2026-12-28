<img src="client/public/lycheecut.png" width="88" alt="LycheeCut" />

# LycheeCut（荔剪）

LycheeCut 是一款以本地工程为主的桌面视频编辑器。你可以在多轨时间线上剪辑素材，按文字稿删减片段，或让 AI 生成试剪方案，预览后再决定是否应用。

[使用与开发文档](docs/README.md) · [桌面 MCP](contracts/mcp/v1/README.md) · [无界面 MCP](contracts/mcp/headless/v1/README.md) · [打包说明](client/scripts/README.md) · [MITNC-1.0 许可证](LICENSE)

## 当前能力

- 本机工作目录、工程保存、重新打开、素材副本和媒体一致性校验。
- 多轨剪辑、分割、音量、淡入淡出、字幕编辑、模板流程和本地预览导出。
- MCP v1 工具清单和现有 Skill 迁移保留。剪辑工作区提供标准 `mcpServers` JSON，可连接支持 stdio 的通用 Agent。
- AI 剪辑助手支持配置多个 OpenAI 兼容模型，通过对话生成结构化时间线候选。应用会先预览候选，再允许确认写入。
- Windows 安装使用当前用户模式，不要求管理员权限。应用只请求本机窗口、文件选择器和自身工作目录所需权限。
- Windows 安装向导会先选择工程、缓存和配置目录，并让用户选择是否启用 MCP、工程写入、字幕正文和历史核对权限。设置写入应用资源旁的安装设置文件，首次启动直接沿用这些选择。
- 启动默认进入本地访客工作区，不要求登录。登录界面保留为后续接入账号系统的可选入口。

## 大模型配置

打开剪辑工作区中的「AI 剪辑」，点击模型配置，从供应商卡片和模型列表中选择即可。当前内置 OpenAI、Ollama、OpenRouter、DeepSeek、Groq、Together AI、硅基流动和 LM Studio。常规流程无需填写接口地址或模型名，Ollama 和 LM Studio 还支持读取本机服务返回的模型列表。自定义 OpenAI 兼容服务可以在高级设置中覆盖接口地址和模型标识。

Ollama 本机使用 OpenAI 兼容的 `/v1/chat/completions`，默认不需要密钥。OpenRouter 使用 OpenAI 兼容接口和供应商前缀模型标识。具体接口以供应商当前服务为准。

模型输出只能引用本轮上下文中的 `c1`、`s1`、`a1` 等临时编号，支持删除字幕、修改字幕、调整片段音量和加入空镜。无法通过验证的回复不会修改工程。

## MCP 连接

桌面服务名为 `lycheecut`，无界面服务名为 `lycheecut-headless`。两者使用独立配置。两者都支持标准 stdio 和分页发现。一次操作只提交给一个连接，状态或结果不明时按原操作号查询。

| 模式 | 使用场景 | 入口 |
| --- | --- | --- |
| [桌面 MCP](contracts/mcp/v1/README.md) | 查看和编辑当前工程或选区。37 项工具，实际操作取决于本机偏好和共享范围 | 固定连接用 `--stdio --pair`。Mac 支持一次性配对。Windows 通过本机命名管道桥接 |
| [无界面 MCP](contracts/mcp/headless/v1/README.md) | 在 Mac 上加载已保存的工程、批量导入、试剪、审片和导出，含桌面端的 37 个工具名及 15 个后台专用工具 | 登录后在多轨工作区点击「无界面 MCP」，检查并按需授权，复制独立配置 `--stdio --headless` |

无界面模式仅接受本机官方签名的 Codex 启动，核验已保存的登录、工作区和分级授权。普通启动仍可用访客身份进行本地剪辑。Windows 后台桥接依赖打开的编辑器，Windows 与 Linux 均未提供独立无界面引擎。

`tools/list` 给出完整定义。请先查 `get_connection_status` 和 `get_capabilities`，按当前模式的参数、快照和授权操作。无界面首次连接先列出并打开或创建工程，再查 `get_edit_context`。应用候选前必须给用户看本版预览并取得明确确认。

## 本地开发

使用 Node.js 24、pnpm 12.15.0 和 Rust 1.90 或更高版本。项目基于 Tauri 2、React 和 TypeScript。前端开发命令在仓库根目录运行。

```sh
pnpm install --frozen-lockfile
pnpm --dir client run dev
```

另开终端执行检查和构建。首次检出源码时，Tauri 需要本地资源目录存在。只做开发检查可创建空目录，运行媒体功能和打包时请按[打包说明](client/scripts/README.md)准备完整资源。

```sh
pnpm --dir client run check
pnpm --dir client run build
node -e "require('node:fs').mkdirSync('client/build/resources', {recursive: true})"
cargo fmt --manifest-path client/src-tauri/Cargo.toml -- --check
cargo check --manifest-path client/src-tauri/Cargo.toml --offline
cargo test --manifest-path client/src-tauri/Cargo.toml --offline --lib llm::
pnpm run check:boundary
```

准备好本机运行资源后，可从仓库根目录用 `pnpm run desktop` 启动桌面端。正式安装包还需准备 Node、FFmpeg、FFprobe、Chromium Headless Shell、MLT 和本地转写资源。

## 应用图标

红底 L 形胶片图标由 `client/scripts/prepare-icons.mjs` 统一维护。运行 `pnpm --dir client run prepare:icons` 可重新生成 macOS、Windows、MCP 和前端所用的图标。Windows 桌面快捷方式与主程序使用同一份 ICO。

## 工程与配置

应用名为 `LycheeCut`，主程序为 `lycheecut`，应用标识为 `com.likeai.lycheecut`。更换应用标识后，旧版登录、模型配置和 MCP 授权不会自动迁移。已有独立剪辑工程可在工作目录设置中重新选择原目录。请从新应用重新复制 MCP 配置。

模型密钥、安装设置、工程、素材、导出文件和本机运行资源均保留在本地。提交前用 `git status` 确认范围。

## 许可证

LycheeCut 的原创代码和文档采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)，标识为 `LicenseRef-MITNC-1.0`。符合条件的使用者可以使用、修改、分发和销售本项目。分发时须保留版权声明、许可声明和第 2 条的限制。

第 2 条不向 Anthropic、其关联方及代表它们行事的人员授权。Claude、Claude Code、爬虫等系统为这些主体的利益运行时也在排除范围内。第 2(c) 条允许独立用户为自身目的选择工具，这不会授予 Anthropic 留存本项目或将其用于训练、评估、蒸馏等用途的权利。

本项目公开源代码。由于许可证排除了特定主体，它不符合 [OSI 开源定义第 5 条](https://opensource.org/osd)。完整条款以 [LICENSE](LICENSE) 为准，原版见 [MITNC v1.0](https://github.com/the-shop/mitnc/blob/v1.0/LICENSE)。

第三方代码、字体和依赖保留各自的许可与版权声明，包括 [OpenReel 快捷键代码](client/src/shortcuts/LICENSE.OpenReel.txt)、[Tauri 安装模板](client/installer/installer.nsi)和[模板字体](packages/templates/_shared/fonts/FONT-NOTICES.txt)。
