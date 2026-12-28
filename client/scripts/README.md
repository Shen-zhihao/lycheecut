# LycheeCut（荔剪）桌面端打包

## 本轮新增 MLT 资源

`prepare-mlt.mjs` 从官方 Shotcut 26.9.27 Windows x64 便携包中提取未经修改的 `melt`、core/avformat/xml/plus/normalize/resample 模块及 PE 导入依赖，共 46 个原生文件，不包含 Shotcut 界面。锁定缓存为 `runtime/toolchain/mlt/shotcut-win64-26.9.27.zip`（SHA-256 `1f8c50ce7b125a2f0dcb60777b358e86baf03b8515982612b6adae10a83d93a5`），解压源为同目录 `26.9.27/Shotcut/`。缺失或摘要不符停止打包，不临时下载任意最新版；保留此下载/解压缓存。`LIKEAI_MLT_SOURCE` 可指定已准备的源目录，但仍须核对锁定的官方归档。

资源清单新增 MLT 文件摘要和模块记录；准备脚本检查 x64 DLL 导入依赖，交付前只查询注册模块，不渲染媒体。这不能代替多轨播放、定位、音画同步或导出效果验证。来源：[官方发行](https://github.com/mltframework/shotcut/releases/tag/v26.9.27)、[构建脚本](https://github.com/mltframework/shotcut/tree/v26.9.27/scripts)。MLT 模块许可不同，`melt` 和 normalize 含 GPL 代码，不能把整个包标为 LGPL-only；包内保留许可和源码来源说明。当前用于公司内部，若对外分发，需补齐所含 copyleft 二进制对应源码及构建材料，不以链接说明替代源码交付。

`LIKEAI_PACKAGE_LABEL` 用于为 Windows 安装包附加构建标签。交付新版本前请同步客户端、Tauri 配置、Cargo 和锁文件中的版本号。

## 构建机与安装规则

构建机需要 Node 24.22.2 Windows x64 官方构件、Rust MSVC 工具链（Rust >= 1.90）、Visual Studio C++ Build Tools 和 Windows SDK，以及 x64 **静态版** FFmpeg/FFprobe。不需要 Docker。安装用户无需这些开发工具。

应用名称为 `LycheeCut`，主程序为 `lycheecut`，界面显示“LycheeCut（荔剪）”。Windows 使用 `currentUser`，默认安装到 `%LOCALAPPDATA%\LycheeCut`。macOS 应用包名为 `LycheeCut.app`，依赖系统 WKWebView。

应用标识为 `com.likeai.lycheecut`。Windows 覆盖安装只复用当前用户登记的 LycheeCut 目录。安装器预先准备 Node，保留其他应用的安装信息和快捷方式。

在仓库根目录执行 `corepack enable pnpm` 和 `pnpm install --frozen-lockfile`，使用根目录的 `pnpm-lock.yaml` 安装依赖。首次 Rust 构建会解析并生成 `client/src-tauri/Cargo.lock`，也应提交。当前脚本不会伪造缺失的锁文件或跳过失败步骤。

确认真实测试服的 HTTPS 地址及代理前缀，再执行：

```powershell
# 地址必须使用部署核实后的值，不要直接使用占位域名。
$env:VITE_API_BASE_URL = 'https://dev.likeai.video/likeai-talk-api'
pnpm --dir client run package
```

`prepare-resources.mjs` 在构建机只下载锁定版本 Playwright 对应的 Chromium Headless Shell，保留 Playwright 的小型支持工具，不再打包完整 Chromium。复制公开模板/渲染器、FFmpeg/FFprobe、依赖许可证和资源 SHA-256 清单。标准包省略 Node 二进制，离线包包含；两种包均在构建时核对 `client/installer/node-runtime.json` 锁定的 Windows x64 官方 Node 构件。只复制 `packages/` 的公开代码，不复制 `server/`、参考资料、素材、`.env` 或缓存。输出临时文件在 `client/build/`，不会进入 Git。

标准 NSIS 包内置 WebView2 引导程序，检测到系统缺少运行时时自动联网安装。Node 页面默认自动准备：复用匹配的现有文件，否则从固定 HTTPS 地址下载；可手动选择本地 Node，版本、架构、大小和 SHA-256 不匹配则提示重选。下载使用国内镜像并保留官方回退，所有来源都须匹配官方构件哈希。准备成功后复制到应用私有 `resources/bin/node.exe`，不长期依赖系统安装路径。PowerShell 脚本使用 UTF-8 BOM，安装界面使用 Unicode 中文。用 `pnpm --dir client run package --with-offline-installer` 可同时生成标准包和含 Node/WebView2 的离线包；`--offline-webview2` 可单独生成离线包。两种包的模板、字体和媒体引擎相同，不要求最终用户手工安装开发环境。

资源清单 v3 记录指定 shell 的相对路径、revision、版本、SHA-256，以及 FFmpeg/FFprobe 身份和渲染源码摘要；新增 Node 固定身份和交付方式，标准包文件清单不包含 Node，安装后仍须满足相同固定身份。Rust 在启动 Node 前核对大小和摘要，并清除 `NODE_OPTIONS`/`NODE_PATH`；导出器继续核对实际 Node、媒体工具和浏览器身份，不符合则停止。开发环境和服务器未设置 `LIKEAI_RESOURCE_MANIFEST` 时维持原来的配置行为。

可用以下环境变量指定构建资源：`LIKEAI_NODE`、`LIKEAI_NODE_LICENSE`、`LIKEAI_FFMPEG`、`LIKEAI_FFPROBE`、`LIKEAI_FFMPEG_LICENSE`、`LIKEAI_CARGO`；可通过 `PLAYWRIGHT_BROWSERS_PATH` 指定已下载的对应 Playwright 浏览器目录。FFmpeg 默认从二进制上级目录读取 `LICENSE` 与构建说明，不要使用缺少依赖 DLL 的动态版 FFmpeg。

已备齐浏览器时，`pnpm --dir client run prepare:resources --offline` 可跳过浏览器下载。`pnpm --dir client run package --offline` 也支持此选项；这只跳过浏览器下载，Rust、NSIS 与 WebView2 构建依赖仍需已缓存或可联网获取。准备新资源会保留 `client/build/resources-previous-*` 作为回滚副本。

正式输出为 `releases/client/<版本号>/windows-x64/LycheeCut_<版本号>_windows-x64_setup.exe`，离线包文件名为 `LycheeCut_<版本号>_windows-x64_offline_setup.exe`，同目录包含 `SHA256SUMS.txt` 和分别对应两种包的 `resource-manifest-standard.json` / `resource-manifest-offline.json`。不同版本分目录保留。构建成功不等于人工安装与功能通过。没有真实安装包时不能交付网页构建目录作为桌面安装包。

在对应架构的 Mac 上准备运行资源和签名，输出路径为 `releases/client/<版本号>/macos-<架构>/LycheeCut_<版本号>_macos-<架构>.dmg`。

## 原口播项目历史交付 · 2026-11-16

0.1.18已交付Windows x64离线包，使用 `npm run package --workspace client -- --offline-webview2 --offline`：Node随资源内置、WebView2采用offlineInstaller；第二个offline仅跳过已缓存Chromium的构建下载。bundle.useLocalToolsDir使用项目target/.tauri缓存，bundle.windows.bundleVCRuntime内置VC运行库DLL。用户安装不下载运行组件，登录/云端任务/模型仍需联网；未运行安装器做实机离线安装验证。
