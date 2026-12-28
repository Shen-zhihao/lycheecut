# LycheeCut（荔剪） 开发约定

LycheeCut 是从原口播项目迁出的独立桌面视频编辑器。产品入口只保留本机工程、多轨剪辑、模板渲染、媒体预览导出、本机 MCP 和第三方大模型剪辑助手。

## 目录边界

- `client/` 是 Tauri 2 + React/TypeScript 桌面端。
- `packages/renderer/` 和 `packages/editor-core/` 是媒体渲染与通用剪辑核心。
- `contracts/mcp/` 是 MCP 工具清单和输入输出契约。
- `skills/` 是剪辑相关 Skill。
- `server/`、`deploy/` 和荔壳口播业务入口已从独立项目移除。

Windows 安装向导负责收集工程目录、缓存目录、配置目录和 MCP 权限偏好，并写入 `install-settings.ini`。运行时不得绕过这些路径或静默扩大 MCP 授权范围。

工程、素材副本、临时文件和模型配置使用应用工作目录及系统应用数据目录。源素材不修改，模型密钥不写入前端代码、环境文件或工程文件。

## MCP

MCP 使用标准 stdio 配置，桌面端可复制 `mcpServers` JSON 给支持 MCP 的 Agent。连接以当前工程为范围，修改、导入、保存、预览和导出遵循现有工具契约。原生桥接当前沿用原项目的 macOS 本机 IPC 实现，Windows/Linux 的原生 MCP 运行未在本轮验证。

固定配置由独立后台 MCP 桥接维持。编辑器关闭时桥接继续响应协议和工具发现，编辑器重开后自动绑定当前工程。macOS 可用 `scripts/install-mcp-service.mjs` 注册 LaunchAgent。Windows 使用 `scripts/install-mcp-service.ps1` 注册 Task Scheduler，命名管道 daemon 已接入，编辑器绑定仍需 Windows 桌面实机验证。

## 大模型剪辑

第三方模型配置使用 OpenAI 兼容的 `/chat/completions` 接口。API 密钥由 Tauri 原生层保存和代理请求，前端只接收模型回复。模型只能返回临时编号的结构化候选，应用会校验工程版本并要求预览后再写入时间线。

## 验证

```sh
pnpm install --frozen-lockfile
pnpm --dir client run check
pnpm --dir client run build
cargo fmt --manifest-path client/src-tauri/Cargo.toml -- --check
cargo check --manifest-path client/src-tauri/Cargo.toml --offline
cargo test --manifest-path client/src-tauri/Cargo.toml --offline --lib llm::
pnpm run check:boundary
```

不要把 `node_modules/`、`client/dist/`、`client/build/`、`client/src-tauri/target/`、`runtime/` 或真实配置提交到项目。
