# LycheeCut（荔剪）下一阶段实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将LycheeCut（荔剪）继续对齐剪映和 ChatCut 的本机剪辑工作流，完善工作区、AI 上下文、文字稿、素材库、版本、多轨、导出和 MCP。

**Architecture:** 继续以 `EditorController` 作为唯一编辑状态入口，所有 AI 和 MCP 写入都经过时间线候选、工程 revision 和版本检查。工作区只负责展示与交互，领域模块负责纯计划、差异和状态转换，原生层负责本地文件、配置和外部连接。

**Tech Stack:** React 19、TypeScript、Tauri 2、Rust、Vite、Node test、Playwright、现有 renderer、editor-core 和 MCP v1。

**Spec:** `docs/specs/2026-12-26-editor-polish-and-mcp-next-spec.md`

## Global Constraints

- 不下载 Ollama、LM Studio 或任何模型权重。
- 不在应用内启动或托管本地模型服务。
- 不在本地验证阶段调用真实模型 API。
- API Key 继续只在 Rust 原生层保存和代理。
- 每个 AI 或 MCP 写操作必须携带当前 snapshotId 和 editor revision。
- 每个候选必须先预览或核对，再允许写入。
- 每个写入操作必须可撤销或恢复到保存版本。
- LycheeCut（荔剪）启动不依赖登录。
- 旧口播、灵感、远程控制和社区业务不回到主产品入口。

## Review Focus

- 面板隐藏后仍需有可发现的恢复入口，窄窗口不能遮挡时间线和播放控制。任务 1。
- AI 上下文、模型回复或 MCP 请求引用旧 revision 时必须拒绝写入。任务 2。
- 文字稿批量改动必须保持字幕、音画、时间线和撤销历史一致。任务 3。
- 素材附件进入工程前必须经过明确确认，工程素材不能因为对话取消而变化。任务 4。
- 版本删除、恢复和多时间线切换不能覆盖当前未保存工程。任务 5。
- 导出预设必须验证画幅、字幕和素材完整性，不能用历史版本替代当前版本核验。任务 6。
- MCP 能力声明不能直接等同于工程写权限，权限仍由当前连接授权决定。任务 7。

---

### Task 1 — 可调整工作区和窄窗口

**Files:**
- Modify `client/src/pages/smartEdit/index.tsx`
- Modify `client/src/pages/smartEdit/style.css`
- Modify `client/src/standalone.css`
- Create `client/src/domain/workspaceLayout/index.ts`
- Create `client/src/pages/smartEdit/components/WorkspaceMenu/index.tsx`
- Create `client/tests/workspaceLayout.test.mjs`

**施工细节**

- 定义 `WorkspacePanelId`、`WorkspaceLayout` 和 `normalizeWorkspaceLayout`。
- 保存 AI、素材、文字稿、属性、时间线的显示状态和宽度。
- 添加工作区菜单、恢复默认布局和专注模式。
- 窄窗口使用抽屉和遮罩，保证时间线与播放控制仍可操作。
- 面板状态变化不卸载工程状态和 AI 草稿。

**验证**

- 纯逻辑测试覆盖坏数据恢复、默认布局和窄窗口布局。
- Playwright 在 1180×720、980×720、760×720 验证面板开关、遮罩关闭、AI 面板打开和时间线可见。

### Task 2 — AI 上下文、候选卡片和 MCP 工作流

**Files:**
- Modify `client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx`
- Modify `client/src/pages/smartEdit/components/McpSharing/index.tsx`
- Modify `client/src/pages/smartEdit/lib/wholeEdit/commands.ts`
- Modify `contracts/mcp/v1/tools.json`
- Modify `contracts/mcp/v1/examples.json`
- Create `client/src/domain/aiContext/index.ts`
- Create `client/tests/aiContext.test.mjs`

**施工细节**

- 引用对象统一为 `clip`、`caption`、`asset` 和 `playhead`。
- AI 请求显示当前引用和作用范围。
- 候选卡片显示 affectedTracks、durationBefore、durationAfter、assetChanges 和 revision。
- 增加只读 MCP 工具 `list_edit_workflows` 和 `get_candidate_summary`。
- 读工具不产生任务，不修改工程，不扩大权限。
- 写工具继续复用现有 operationId、snapshotId 和 get_operation_receipt。

**验证**

- 测试引用去重、旧 revision 拒绝、候选摘要和空选区。
- MCP 契约测试检查新工具字段和 64 KiB 响应限制。

### Task 3 — 文字稿专业编辑

**Files:**
- Modify `client/src/pages/smartEdit/components/TranscriptPanel/index.tsx`
- Modify `client/src/components/CaptionEditor/index.tsx`
- Modify `client/src/domain/transcriptEditing/index.ts`
- Create `client/src/pages/smartEdit/components/TranscriptFilters/index.tsx`
- Create `client/tests/transcriptEditingAdvanced.test.mjs`

**施工细节**

- 增加关键词、说话人、停顿和疑点筛选。
- 增加搜索替换预览，替换前显示影响句数。
- 增加逐词定位入口，保留当前词时码和字幕归属保护。
- 改写、删句、重排都先生成 candidate，不直接覆盖工程。
- 文字稿选区、字幕轨、播放头和预览候选保持双向定位。

**验证**

- 测试搜索替换、说话人筛选、逐词时码、批量删句和撤销恢复。
- Playwright 验证长文字稿滚动、筛选无结果、候选应用和窄窗口操作。

### Task 4 — 素材库和引用流程

**Files:**
- Modify `client/src/pages/smartEdit/components/MediaLibrary/index.tsx`
- Modify `client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx`
- Modify `client/src/domain/mediaLibrary/index.ts`
- Create `client/src/pages/smartEdit/components/MediaLibrary/MediaPreviewCard.tsx`
- Create `client/tests/mediaLibraryAdvanced.test.mjs`

**施工细节**

- 分离项目素材、对话附件、生成结果和资源库。
- 增加文件夹、标签、收藏、最近使用和引用次数。
- AI 引用显示可取消的 chip，并把引用范围写入结构化上下文。
- 外部结果入库前显示来源、摘要、媒体时长和校验状态。
- 取消对话或失败不能改变工程素材库。

**验证**

- 测试来源隔离、重复引用、取消入库、缺失摘要和过滤条件组合。
- Playwright 验证搜索、筛选、引用 chip、空状态和窄窗口素材抽屉。

### Task 5 — 版本对比、恢复和多时间线

**Files:**
- Modify `client/src/components/EditorProjectBar/index.tsx`
- Modify `client/src/domain/projectVersions/index.ts`
- Modify `client/src/pages/smartEdit/components/TimelineTabs/index.tsx`
- Create `client/src/components/ProjectVersionPanel/index.tsx`
- Create `client/src/components/ProjectVersionPanel/style.css`
- Create `client/tests/projectVersionsAdvanced.test.mjs`

**施工细节**

- 版本面板显示时间线、字幕、素材和设置差异摘要。
- 支持打开版本、恢复为新工程和确认覆盖当前工程。
- 多时间线持久化到工程草稿，不只保存在当前组件内存。
- 时间线切换时清理旧预览、旧候选和旧 MCP snapshot。
- 当前工程存在未保存修改时，恢复操作必须二次确认。

**验证**

- 测试版本索引损坏、版本删除、差异摘要、恢复取消和 revision 过期。
- Playwright 验证保存版本、打开版本、切换时间线和删除版本。

### Task 6 — 导出和平台交付预设

**Files:**
- Modify `client/src/components/ExportProfile.tsx`
- Modify `client/src/pages/smartEdit/index.tsx`
- Create `client/src/domain/exportProfiles/index.ts`
- Create `client/tests/exportProfiles.test.mjs`

**施工细节**

- 增加横版、竖屏、方形、自定义画幅预设。
- 增加视频、音频、字幕和工程包的导出类型入口。
- 导出前检查素材缺失、字幕越界、音频缺失、当前版本和目标路径。
- 预设绑定到当前工程版本，版本变化后提示重新确认。

**验证**

- 纯逻辑测试覆盖画幅、字幕、音频、版本和缺失素材组合。
- 浏览器 smoke 验证导出设置和错误提示，不发起真实导出。

### Task 7 — MCP 全能力映射和连接能力面板

**Files:**
- Modify `contracts/mcp/v1/tools.json`
- Modify `contracts/mcp/v1/examples.json`
- Modify `client/src/pages/smartEdit/lib/wholeEdit/commands.ts`
- Modify `client/src/domain/toolConnectors/index.ts`
- Modify `client/src/pages/smartEdit/components/ToolConnectorPanel/index.tsx`
- Create `client/tests/mcpWorkflowTools.test.mjs`

**施工细节**

- MCP 暴露工作流列表、候选摘要、当前引用和版本摘要等只读能力。
- MCP 写入保留桌面确认、snapshotId、revision 和 operationId。
- 连接器面板显示模型、MCP、能力和当前授权范围。
- 连接状态不代表工程写权限。
- 不自动下载模型，不自动启动外部服务，不自动安装运行时。

**验证**

- MCP 工具清单、输入输出、错误和分页契约测试。
- 全量独立测试、TypeScript、Vite、Rust fmt 和离线 cargo check。
- 临时 Chromium smoke 验证 1180×720 和 760×720。
- 验证结束删除依赖、构建产物、浏览器缓存和日志。

## 交付顺序

1. 工作区布局和窄窗口
2. AI 上下文和 MCP 工作流
3. 文字稿专业编辑
4. 素材库引用流程
5. 版本恢复和多时间线
6. 导出预设
7. MCP 全能力映射

## 明确暂缓

- 本地模型下载
- 云端账号和登录依赖
- 口播生产链路
- 社区灵感和手机远程控制
- 社交平台直接发布
- 真实第三方模型调用
