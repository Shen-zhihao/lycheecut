# 成熟 AI 剪辑工作流补齐实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把LycheeCut（荔剪）补齐为 AI 对话、文字稿、素材库、版本管理和多轨时间线连续工作的本机剪辑环境。

**Architecture:** 保留现有 `EditorController` 作为唯一编辑状态入口，增加明确的上下文、候选、版本和连接模块。AI 与外部工具只生成结构化候选，所有写入都通过时间线编辑模块和工程版本校验完成。素材库负责项目素材和对话附件的分层，版本模块负责可恢复的工程副本和差异摘要。

**Tech Stack:** React 19、TypeScript、Tauri 2、Rust、Vite、Node test、Playwright、现有 renderer/editor-core、现有 MCP v1 契约。

**Spec:** `docs/specs/2026-12-26-mature-editor-gap-spec.md`

## Global Constraints

- 不下载 Ollama、LM Studio 或任何模型权重。
- 不在应用内启动或托管用户的本地模型服务。
- API Key 继续只在原生层保存和代理，WebView 不接触密钥。
- AI 输出继续使用临时编号和结构化候选，应用必须校验工程修订后才能应用。
- 所有写入操作都要保留编辑前状态，并可以撤销或恢复版本。
- 现有 MCP 契约保持兼容，工具连接不能绕过桌面授权和工程修订校验。
- 先完成桌面本地工作流，再扩展外部工具连接，不引入后端依赖。
- 本地验证不得发起真实模型请求。使用 fixture、mock provider、结构化样例和浏览器 smoke test。

## Review Focus

- AI 回复中断、模型返回 Markdown、JSON 不完整或引用旧工程时，必须保留对话并拒绝写入。归入任务 1。
- 文字稿批量删句、修改字幕和当前时间线不同步时，必须先生成候选并阻止直接覆盖。归入任务 2。
- 工程素材、对话附件和外部工具输出混用时，必须保持来源、入库状态和授权范围清晰。归入任务 3。
- 版本索引损坏、版本副本被删除或当前工程有未保存修改时，必须保留当前工程并给出恢复路径。归入任务 4。
- AI、MCP 和人工时间线连续操作时，旧快照、旧候选和旧操作号不能继续写入。归入任务 5。

---

### Task 1: AI 对话工作流和候选回执

**Files:**
- Modify: `client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx`
- Modify: `client/src/pages/smartEdit/components/LocalEditAssistant/style.css`
- Create: `client/src/domain/editConversation/index.ts`
- Create: `client/tests/editConversation.test.mjs`

**Interfaces:**
- Produces `EditConversationState`, `EditConversationTurn`, `EditCandidateSummary` and pure functions for loading, appending, clearing and validating conversation state.
- `LocalEditAssistant` consumes the pure conversation module and keeps the current provider catalog and `complete_llm_edit` command.

- [ ] **Step 1: Write failing tests**
  - Test `readConversation` rejects malformed localStorage JSON and returns an empty conversation.
  - Test `appendTurn` keeps at most 50 turns and preserves the latest candidate state.
  - Test `parseCandidateSummary` rejects a candidate whose `contextId` differs from the current editor revision.
  - Test a failed model response keeps the user prompt and error state without creating an applied change.

- [ ] **Step 2: Run the focused test**
  - Run `node --test client/tests/editConversation.test.mjs`.
  - Expected result is failure because the conversation module is not implemented.

- [ ] **Step 3: Implement the pure conversation module**
  - Define a turn with `id`, `question`, `reply`, `status`, `createdAt`, optional `candidateCount`, optional `error` and optional `appliedAt`.
  - Define statuses `sending`, `ready`, `failed`, `candidate`, `applied`.
  - Keep persistence scoped by `workspaceId` and `editorProject.id`, with a draft fallback key.
  - Normalize and clip stored text before it reaches the UI.

- [ ] **Step 4: Integrate the AI panel**
  - Show a status row for sending, candidate ready, applied and failed turns.
  - Show current selection, referenced clip count, referenced caption count and model name above the composer.
  - Keep the prompt after failure and add `重试本轮` without creating a duplicate turn.
  - Add `应用候选`, `放弃候选`, `调整要求` and `清空对话` actions with explicit status changes.
  - Preserve the existing preview-before-apply gate and operation revision check.

- [ ] **Step 5: Run focused and existing tests**
  - Run `node --test client/tests/editConversation.test.mjs client/tests/mcpContracts.test.mjs client/tests/wholeCommands.test.mjs`.
  - Expected result is all tests passing.

- [ ] **Step 6: Commit**
  - Commit title `AI 对话：补齐轮次状态和候选回执`.

### Task 2: 文字稿剪辑闭环

**Files:**
- Modify: `client/src/pages/smartEdit/components/TranscriptPanel/index.tsx`
- Modify: `client/src/components/CaptionEditor/index.tsx`
- Create: `client/src/domain/transcriptEditing/index.ts`
- Create: `client/tests/transcriptEditing.test.mjs`

**Interfaces:**
- Produces pure transcript selection and candidate functions that accept `Timeline`, `Editing`, selected caption IDs and an editor revision.
- Existing `TranscriptPanel` and `CaptionEditor` consume those functions and continue to write through `app.setTimeline` and `app.setEditing`.

- [ ] **Step 1: Write failing tests**
  - Test selecting a caption range returns ordered IDs and the selected time window.
  - Test deleting selected captions returns a candidate timeline and editing state without mutating the input.
  - Test a stale revision rejects the candidate with `snapshot_stale`.
  - Test changing text does not move audio or video clips.
  - Test a batch action reports the number of captions and estimated duration delta.

- [ ] **Step 2: Run the focused test**
  - Run `node --test client/tests/transcriptEditing.test.mjs`.
  - Expected result is failure before the module exists.

- [ ] **Step 3: Implement transcript editing functions**
  - Add `captureTranscriptSelection`, `planTranscriptCut`, `planTranscriptTextChange` and `summarizeTranscriptCandidate`.
  - Keep frame conversion in one module and use the existing `transcriptSource`, `cutSentences` and caption normalization functions.
  - Return a new timeline and editing state for every candidate.

- [ ] **Step 4: Update the UI flow**
  - Add a visible selection summary above the transcript list.
  - Add `预览删句`, `应用删句`, `编辑字幕` and `定位播放头` actions.
  - Make the right-side caption editor open with the selected caption when the user chooses text editing.
  - Show audio/video duration before and after a candidate is applied.
  - Keep one-click undo through `useMultitrackHistory`.

- [ ] **Step 5: Run tests**
  - Run `node --test client/tests/transcriptEditing.test.mjs client/tests/smartEditing.test.mjs`.
  - Expected result is all tests passing.

- [ ] **Step 6: Commit**
  - Commit title `文字稿剪辑：统一选择预览和应用流程`.

### Task 3: 素材库、对话附件和外部结果入库

**Files:**
- Modify: `client/src/pages/smartEdit/components/LocalMediaImport/index.tsx`
- Modify: `client/src/pages/smartEdit/hooks/useLocalMediaImport.ts`
- Modify: `client/src/pages/smartEdit/index.tsx`
- Create: `client/src/domain/mediaLibrary/index.ts`
- Create: `client/src/pages/smartEdit/components/MediaLibrary/index.tsx`
- Create: `client/src/pages/smartEdit/components/MediaLibrary/style.css`
- Create: `client/tests/mediaLibrary.test.mjs`

**Interfaces:**
- Produces `MediaLibraryItem`, `MediaLibraryFilter`, `MediaReference` and pure filter/group functions.
- The editor consumes project assets, while AI messages consume explicit `MediaReference[]` that never become project assets until the user confirms import.

- [ ] **Step 1: Write failing tests**
  - Test project assets, message attachments and generated outputs have separate source labels.
  - Test filters by media type, processing state, in-timeline state and search text.
  - Test duplicate attachment IDs collapse without changing project asset order.
  - Test a message attachment is not added to the project until `confirmImport` is called.
  - Test an external output with a missing digest is rejected before import.

- [ ] **Step 2: Run the focused test**
  - Run `node --test client/tests/mediaLibrary.test.mjs`.
  - Expected result is failure before the module exists.

- [ ] **Step 3: Implement library domain functions**
  - Normalize current `app.assets` into library items with source, state, duration, usage count and missing status.
  - Keep project assets and message attachments separate.
  - Provide explicit `confirmImport` and `cancelImport` transitions.

- [ ] **Step 4: Build the library interface**
  - Add search and filters for all, video, audio, image, processing, ready and on timeline.
  - Add a reference action that places a material chip into the AI composer context.
  - Add a project import action that uses the existing local file grant and copy verification.
  - Add an external-result card with preview, source label and `加入素材库` confirmation.
  - Keep all source paths inside the existing native grant flow.

- [ ] **Step 5: Connect AI context and timeline insertion**
  - Include explicit reference IDs in the structured AI request context.
  - Require the returned `assetId` to exist in the selected project or approved attachment set.
  - Apply generated or imported media to a new track only after preview and confirmation.

- [ ] **Step 6: Run tests**
  - Run `node --test client/tests/mediaLibrary.test.mjs client/tests/editorFileDrop.test.mjs client/tests/wholeCommands.test.mjs`.
  - Expected result is all tests passing without file upload or model invocation.

- [ ] **Step 7: Commit**
  - Commit title `素材库：分离项目素材和对话附件`.

### Task 4: 工程版本管理和恢复

**Files:**
- Modify: `client/src/components/EditorProjectBar/index.tsx`
- Modify: `client/src/components/EditorProjectBar/style.css`
- Create: `client/src/domain/projectVersions/index.ts`
- Create: `client/src/components/ProjectVersionPanel/index.tsx`
- Create: `client/src/components/ProjectVersionPanel/style.css`
- Create: `client/tests/projectVersions.test.mjs`

**Interfaces:**
- Produces `ProjectVersionRecord`, `VersionDiffSummary`, `createVersionRecord`, `compareVersionDrafts` and `pruneVersionIndex`.
- The panel consumes `app.editorProject.saveCopy`, `open`, `remove` and the existing exact revision checks.

- [ ] **Step 1: Write failing tests**
  - Test version records sort by creation time and preserve source project ID.
  - Test a version diff reports added, removed and changed clips, captions, assets and export settings.
  - Test corrupt local index returns an empty list without blocking the current project.
  - Test deleting a version never deletes the current project.
  - Test opening a version with unsaved changes requires confirmation and preserves the current project on cancel.

- [ ] **Step 2: Run the focused test**
  - Run `node --test client/tests/projectVersions.test.mjs`.
  - Expected result is failure before the domain module exists.

- [ ] **Step 3: Implement the version domain module**
  - Store version metadata with source project ID, version ID, title, note, created timestamp, revision and preview digest.
  - Compare normalized drafts without reading file paths or secrets.
  - Keep the actual version content as an independent project copy using the existing native project persistence.

- [ ] **Step 4: Build the version panel**
  - Add save version with title and note.
  - Show current version, saved timestamp, source action and changed summary.
  - Add compare, open, restore as new project and delete actions.
  - Add a clear warning when the current project has unsaved changes.
  - Keep version index recoverable when localStorage is damaged.

- [ ] **Step 5: Run tests**
  - Run `node --test client/tests/projectVersions.test.mjs client/tests/editorProjectDelete.test.mjs client/tests/editorAutosave.test.mjs`.
  - Expected result is all tests passing.

- [ ] **Step 6: Commit**
  - Commit title `工程版本：补齐保存对比和恢复面板`.

### Task 5: 多时间线、Skill 卡片和上下文操作

**Files:**
- Modify: `client/src/pages/smartEdit/index.tsx`
- Modify: `client/src/pages/smartEdit/components/EditorTimeline/index.tsx`
- Modify: `client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx`
- Create: `client/src/domain/editWorkflows/index.ts`
- Create: `client/src/pages/smartEdit/components/WorkflowCards/index.tsx`
- Create: `client/src/pages/smartEdit/components/WorkflowCards/style.css`
- Create: `client/tests/editWorkflows.test.mjs`

**Interfaces:**
- Produces workflow descriptors with `id`, `label`, `requiredContext`, `promptTemplate` and `actions`.
- The editor consumes workflow descriptors to insert prompts, run preflight checks and keep the result as a normal timeline candidate.

- [ ] **Step 1: Write failing tests**
  - Test workflow cards are available only when their required media and captions exist.
  - Test a workflow prompt includes the selected clip/caption/material references.
  - Test running a workflow on a stale editor revision is rejected.
  - Test a candidate that touches multiple tracks reports every affected track before apply.

- [ ] **Step 2: Run the focused test**
  - Run `node --test client/tests/editWorkflows.test.mjs`.
  - Expected result is failure before the workflow module exists.

- [ ] **Step 3: Add workflow cards**
  - Add cards for `清理停顿`, `口头禅清理`, `字幕校对`, `剪成短版`, `添加空镜`, `平台竖屏版` and `产品介绍粗剪`.
  - Cards only insert an editable prompt or run a local deterministic preflight. They never submit a model request automatically.
  - Show required inputs, estimated operation and whether generated media will be used.

- [ ] **Step 4: Add timeline context actions**
  - Add context-menu actions for selected clip, caption and track group.
  - Show `对这段提要求`, `剪掉选中句`, `复制到新时间线`, `保存当前版本` and `查看影响范围`.
  - Keep keyboard shortcuts and existing undo/redo behavior.

- [ ] **Step 5: Add multi-timeline tabs**
  - Represent each timeline as a saved project timeline entry with title, purpose and source revision.
  - Support `主剪辑`, `竖屏短版`, `字幕校对版` and user-created timelines.
  - Switching timelines must cancel stale preview and candidate state, then load a fresh snapshot.

- [ ] **Step 6: Run tests**
  - Run `node --test client/tests/editWorkflows.test.mjs client/tests/smartEditing.test.mjs client/tests/timelinePreview.test.mjs client/tests/timelineRows.test.mjs`.
  - Expected result is all tests passing.

- [ ] **Step 7: Commit**
  - Commit title `多轨工作流：增加 Skill 卡片和上下文操作`.

### Task 6: 外部工具连接和本地验证矩阵

**Files:**
- Modify: `client/src/data/llmProviders.ts`
- Modify: `client/src-tauri/src/llm.rs`
- Create: `client/src/domain/toolConnectors/index.ts`
- Create: `client/src/pages/smartEdit/components/ToolConnectorPanel/index.tsx`
- Create: `client/src/pages/smartEdit/components/ToolConnectorPanel/style.css`
- Create: `client/tests/toolConnectors.test.mjs`
- Modify: `README.md`

**Interfaces:**
- Produces connector records with `id`, `kind`, `displayName`, `transport`, `capabilities`, `status` and `testConnection()`.
- Model connectors use the existing native key proxy. External tools use MCP stdio configuration or user-provided HTTP-compatible endpoints. No connector installs a model or starts a model service.

- [ ] **Step 1: Write failing tests**
  - Test connector catalog contains OpenAI, Ollama, OpenRouter, LM Studio and generic MCP entries.
  - Test a local connector with no API key is valid, while a cloud connector reports a missing-key state.
  - Test a failed connection never stores a provider as ready.
  - Test MCP connector status cannot widen project permission or bypass revision checks.

- [ ] **Step 2: Run the focused test**
  - Run `node --test client/tests/toolConnectors.test.mjs`.
  - Expected result is failure before the connector module exists.

- [ ] **Step 3: Implement connector state**
  - Keep connector records in configuration only, with secret material handled by Rust.
  - Add status values `not_configured`, `testing`, `ready`, `failed` and `disabled`.
  - Expose capability badges for text edit, transcript edit, media generation and MCP automation.

- [ ] **Step 4: Build connector panel**
  - Show local and cloud connectors separately.
  - Add `测试连接`, `启用`, `停用` and `查看能力` actions.
  - For MCP, show the copied stdio configuration and the current desktop permission scope.
  - Do not download Ollama, models or external runtimes.

- [ ] **Step 5: Run the no-model validation matrix**
  - Run `pnpm --dir client run check`.
  - Run `pnpm --dir client run build`.
  - Run `cargo fmt --manifest-path client/src-tauri/Cargo.toml -- --check`.
  - Run `cargo check --manifest-path client/src-tauri/Cargo.toml --offline`.
  - Run `node --test client/tests/*.test.mjs` with model calls mocked or skipped by explicit fixture flags.
  - Start the built preview in a temporary process and assert the standalone title, AI panel, provider cards, transcript panel, version button and timeline are visible.
  - Remove all temporary dependencies, browser caches, build outputs and logs after verification.

- [ ] **Step 6: Commit**
  - Commit title `外部连接：补齐模型和 MCP 工具状态面板`.

## Release Gates

- No task may download or install a model.
- No test may call a real provider endpoint.
- Every AI write path must pass an editor revision check and remain undoable or recoverable by version.
- Every MCP write path must continue to use the existing snapshot and authorization checks.
- The final smoke test must cover empty project, project with transcript, project with multiple tracks, project with unsaved changes and a project with a saved version.
- The final report must separate code verification from real provider, device install and package distribution verification.
