# 客户端开发约定

客户端是 LycheeCut（荔剪）的唯一产品入口。遵守根目录 `AGENTS.md` 和现有 TypeScript 代码组织规范。

不要重新加入荔壳核心 Agent 对话、口播创作、灵感或手机远程控制。登录界面可以作为可选适配入口保留，但本地剪辑启动、工程保存和导出不能依赖登录。需要大模型剪辑时使用 `pages/smartEdit/components/LocalEditAssistant`，需要外部自动化时使用 `pages/smartEdit/components/McpSharing` 和 `contracts/mcp/`。
