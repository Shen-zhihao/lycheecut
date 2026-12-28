# LycheeCut 后台 MCP 桥接

桌面桥接与 [Mac 无界面剪辑](../contracts/mcp/headless/v1/README.md) 分开配置。`--stdio --headless` 直接开启独立工程连接，需受信宿主、登录和单独授权。不要把正在执行的请求在两份配置之间重放。

## 进程关系

- `--mcp-daemon` 是独立后台桥接。它拥有 Agent 连接的本地 socket，并等待编辑器绑定。
- `--stdio --pair` 优先连接后台桥接。Mac 后台桥接不可用时保留直连回退，便于开发验证。
- 编辑器打开工程后发布临时工程通道。后台桥接按固定安装身份发现该通道。
- 编辑器关闭后，后台桥接继续提供 `initialize`、`tools/list` 和 `get_connection_status`。工程工具返回 `unavailable`。
- 编辑器重新打开后，后台桥接自动重新绑定，Agent 需要重新读取能力和 snapshot。

## macOS

安装用户级 LaunchAgent

```sh
node scripts/install-mcp-service.mjs install "/Applications/LycheeCut.app/Contents/MacOS/lycheecut"
```

移除服务

```sh
node scripts/install-mcp-service.mjs uninstall
```

服务名为 `com.likeai.lycheecut.mcp`。服务使用当前用户权限运行，不申请管理员权限。日志写入用户的 `Library/Logs`。

## Windows

Windows 使用命名管道作为 Agent stdio 桥接，`scripts/install-mcp-service.ps1` 注册当前用户登录时启动的 Task Scheduler 任务。Windows daemon 提供协议握手、分页工具发现和编辑器绑定。编辑器提交脱敏选区，安装偏好决定工程写入、正文和历史回执权限。解绑后返回 `unavailable`。Windows 不支持 `--headless`，命名管道、选择器和桌面重连仍需在 Windows 实机验收。

## 本地验证

```sh
pnpm smoke:stdio <debug 可执行文件> --expect approved --duration 120
pnpm smoke:rebind <debug 可执行文件>
```

`smoke:rebind` 验证 Agent 保持同一 stdio 连接，编辑器关闭时状态变成 `unavailable`，编辑器重开后自动恢复 `approved`。

在 macOS/Linux 主机上检查 Windows 条件代码

```sh
pnpm check:windows-static
```

该检查跳过 Windows 图标资源链接，正式 Windows 打包仍需要 Windows SDK 或 `llvm-rc`。
