# LycheeCut 的 Agent 连接

荔剪使用本机 stdio。在「Agent 连接」中确认后，应用把当前程序的绝对路径、`--stdio --agent` 和独立的连接凭据写入客户端。对外服务名统一为 `lycheecut`。客户端按新配置启动后，先检查 `get_connection_status`，再读 `get_capabilities`。桌面返回 `contractVersion: 1`，无界面返回 `contractVersion: "headless/v1"`。用 `tools/list` 分页发现实际工具。

## 自动发现和注册

首次运行先发现本机客户端，用户确认前不改客户端文件。选择「仅注册，暂不授权」可只登记入口。选择具体工作区后，可以单独连接或批量连接。启动时自动注册只对新发现的客户端添加待授权入口。关闭自动注册保留现有连接，主动断开的客户端不会自动加回。

| 客户端 | 默认用户配置 | 配置项 |
| --- | --- | --- |
| Codex | `~/.codex/config.toml`，支持 `CODEX_HOME` | `mcp_servers.lycheecut` |
| Claude Code | `~/.claude.json` | `mcpServers.lycheecut` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.lycheecut` |
| Gemini CLI | `~/.gemini/settings.json` | `mcpServers.lycheecut` |
| VS Code | macOS 的 `~/Library/Application Support/Code/User/mcp.json` 或 Windows 的 `%APPDATA%/Code/User/mcp.json` | `servers.lycheecut` |

不扫描项目目录。遇到损坏文件、链接文件、已有同名条目或旧版 `lycheecut-headless` 时，先在客户端核对。变更前保存草稿。客户端可能要求信任本地服务，批准后重载配置或新开会话。

注册成功只表示配置已写入，运行时仍核验本机凭据、授权及工作区。请勿分享客户端配置、把凭据放入全局环境变量或提交到版本库。一个客户端只绑定一个模式，操作结果不明确时请查询原操作号，不能转到另一个入口重发。

## 工作区与权限

- **当前桌面工程**随打开的工程变化。默认只读，权限不能超过安装时的选择。编辑、字幕正文、历史核对、导入素材和导出成片分别控制。Windows 使用命名管道，编辑器启动时提供本机桥接。
- **独立本机工作区**仅限 Mac。无需终端授权，应用按客户端创建工作区。连接后列表会显示路径。将要导入的文件放到 `input`，成片输出到 `output`。8 小时后点「更新」并重新选择权限，仍使用原目录。
- **账号工作区**仅限 Mac。先登录，在「账号权限与其他客户端 → 无界面 MCP」管理账号权限。回到「账号工作区」，点「核对账号授权」，确认后再连接。修改授权或切换账号不会沿用旧授予范围。

## 更新和移除

「断开」撤销所选连接，保留用户文件。可选的剪辑技能安装到 `~/.agents/skills`，同名技能不会覆盖。「断开全部并移除托管技能」会关闭自动注册并清理荔剪管理的配置和未被修改的技能。Windows 卸载时也会尝试清理。Mac 移除应用前请先断开，或执行下列命令。

```sh
"/Applications/LycheeCut.app/Contents/MacOS/lycheecut" --disconnect-agents
```

## 旧版手动连接

未列出的客户端可使用[桌面固定配对](../contracts/mcp/v1/README.md)或 [Mac 无界面配置](../contracts/mcp/headless/v1/README.md)。旧版命令和签名校验保留，不能把带有自动注册凭据的启动参数换成旧模式。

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
