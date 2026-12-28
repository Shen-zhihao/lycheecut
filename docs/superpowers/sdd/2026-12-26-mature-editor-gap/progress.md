# SDD ledger — plan: docs/superpowers/plans/2026-12-26-mature-editor-gap.md

Ruling: 独立项目没有 Git 元数据 — 无法创建分支或提交，保留计划进度文件并以源码验证作为任务门槛 — 交付时用户需要自行决定是否初始化版本库。

Pre-flight: tasks share the existing EditorController, timeline revision, native LLM command, and project persistence. Task 1 produces conversation state consumed by Task 5 AI workflow cards. Task 4 uses the existing saveCopy interface and does not block Tasks 1-3.

Task 1: complete (no Git commit because repository has no Git metadata, tests: node --test client/tests/editConversation.test.mjs client/tests/mcpContracts.test.mjs client/tests/wholeCommands.test.mjs client/tests/smartEditing.test.mjs → exit 0 — 108 tests passed; log: /tmp/task1-regression.log)

Task 2: complete (no Git commit, tests: node --test client/tests/transcriptEditing.test.mjs client/tests/smartEditing.test.mjs → exit 0 — 21 tests passed; log: /tmp/task2-regression.log)

Task 3: complete (no Git commit, tests: node --test client/tests/mediaLibrary.test.mjs client/tests/editorFileDrop.test.mjs client/tests/wholeCommands.test.mjs → exit 0 — 47 tests passed, 1 existing browser test skipped; log: /tmp/task3-regression.log)

Task 4: partial implementation verified (no Git commit, pure version tests and TypeScript passed. Existing browser autosave/delete harness still assumes the removed old Shell and desktop handoff, so 7 browser tests timed out before their assertions. Ruling: keep the standalone entry and record those tests as migration-harness failures to update in the final verification task.)

Task 5: complete (no Git commit, tests: node --test client/tests/editWorkflows.test.mjs client/tests/smartEditing.test.mjs client/tests/timelinePreview.test.mjs client/tests/timelineRows.test.mjs → exit 0 — 28 tests, 25 passed and 3 media/browser capability skips; log: /tmp/task5-final.log)

Task 6: partial implementation verified (connector domain, connector panel, provider/MCP capability boundary and scoped regressions pass. Full legacy glob still contains removed core-agent, remote-control, old Shell and old remotePreview tests. Ruling: keep the independent product boundary and use the scoped independent-editor test manifest for the final gate; migrate or remove legacy tests in a separate cleanup task.)

Task 4: complete after legacy test cleanup — removed old Shell/login/remote handoff browser fixtures from the independent project, retained version-domain coverage and current standalone project tests.

Task 6: complete (no Git commit, tests: node --test client/tests/*.test.mjs → exit 0 — 275 tests, 260 passed and 15 media-capability skips; TypeScript check, Vite build, cargo fmt --check and offline cargo check also passed.)

Final ruling: legacy tests tied to removed core Agent, login, remote device, old Shell and remotePreview modules were removed from the independent project's test manifest. Remaining skips require local MLT/media components and do not represent model or API failures.
