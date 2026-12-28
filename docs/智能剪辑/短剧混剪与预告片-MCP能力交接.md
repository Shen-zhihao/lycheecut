# 短剧混剪与预告片 · MCP 能力交接

供 MCP、渲染器与安装集成负责人并行使用。基线为创作者 2b0a844a、Mac 0.1.61、[无界面说明](../../contracts/mcp/headless/v1/README.md)和 [34 项工具定义](../../contracts/mcp/headless/v1/tools.json)。先核对静态契约，再按实际连接的 actions 取交集。以下缺口是需求，未给新工具命名，也不能把规划表发给现有工具。

## 先让三集原片跑通

| 优先顺序与缺口 | 输入 | 最少输出 | 独立授权 | 拒绝或不足时 |
| --- | --- | --- | --- | --- |
| 1. 不上轨清点源素材 | 指定目录内的明确文件或受限目录引用、游标 | 本次有效的素材引用与输入项对应关系、大小、时长、旋转后宽高、时间基、帧率或可变帧率标志、音轨、缺失项、下一页 | 用户指定范围与素材读取。宿主能获准列文件时可复用 | 跳出目录、链接、素材已变、超限分别报告。不能把不可读当空目录，禁止自动整批上轨 |
| 2. 源级对白与音频 | 素材引用、源时间窗、本轮实录引用、游标 | 句级起止、精度、可选词级边界、静音、响度突变、可用音尾，获准才返正文。标明截断与未对齐 | 本机处理，正文另授，原声试听另需媒体授权 | 无模型不下载。无正文只返允许的结构，时间不可靠时停在待核对。不得从字幕缓存补取 |
| 3. 源镜头与画面证据 | 素材引用、时间窗、代表帧位置、分页 | 源时码与镜头边界、首帧、带位置的缩略图或可回看的受限片段、疑似重复片头尾及黑白静帧区间 | 本机处理，取回含画面或声音的内容须预览授权，含字幕另查正文 | 无图像证据不推断人物表情。检测值给出覆盖区间，夜景与有意停顿留待判断 |
| 4. 有序源区间生成独立候选 | 当前工程快照、操作号、可重复引用的有序源入出点及时间基、画幅与适配方式、片长上限、音画衔接意图 | 任务号、候选号、实际画布和裁切、每镜源到工程帧映射、切点、总帧数、未执行项。保留来源可保存及重开 | 工程读写、素材、试剪，带字幕另核对正文。仅生成副本 | 拒绝旧引用、越界、错画幅、超限和不支持的轨道。整批失败保持原工程，不截短、不回落默认 3∶4 |
| 5. 画面及声音衔接 | 相邻镜头、叠化或淡变帧数、音频源入出点及成片起止、增益包络、可用把手 | 实际画面重叠、独立音轨映射、声画最长终点、效果逐项是否执行 | 同候选。音乐只用另行获准素材 | 无余量、跨句、重叠过长或不支持 J/L 时列明。改切点或简化需新预览，不暗改成硬切 |
| 6. 候选和输出的逐段审片 | 同一候选与预览，或本次输出引用，首帧、前 10 秒、各切点两侧、末 5 秒、全片 | 版本、片长、显示宽高、首个有效画面与声音、黑白静帧、音量及同步疑点、检查覆盖范围、可复查位置 | 媒体处理，回读画面原声需预览，正文单独核准，导出需目标目录 | 未检查和未发现分开。解码成功不代替观感、听感、剧情或字幕核验 |

优先给出 1–4 和至少一种可核验衔接，沿用现有任务与预览协议。请同步正式契约、成功样例及拒绝样例，包含缺授权、时码失效、同源两段、硬上限、目标已存在。输入清单与入轨容量分开核算。整片超过 108000 工程帧时，要能从源直接精选，不依赖先把所有正片放进同一工程。

## 可以直接复用的工具

| 工具 | 输入与结果 | 权限和失败边界 |
| --- | --- | --- |
| get_connection_status、get_capabilities | 空参数，先 approved 再查 headless/v1 和 actions | 无授权停止。加载工程后再查，不自动切换桌面 |
| list_projects、open_project、create_project、duplicate_project | 按游标列出，按 projectId 和 expectedRevision 加载。新建传名称，复制还需原修订，两者带独立 operationId | 清单与工程读写分离。只规划不新建，新建立即落盘。有草稿不强切 |
| get_edit_context、get_project_status、list_assets、inspect_asset、read_timeline | 上下文返回快照、修订与活动任务。其余传当前快照，详情另传 assetId。返回片段、源入点、时长及音轨情况 | 工程授权。引用随快照变更失效。无源路径、尺寸或逐镜内容，不能靠顺序猜来源 |
| request_import_media、request_save_project、save_draft_copy | 快照、操作号。导入需明确 filePaths，自动上轨。保存返回新修订，冲突另存使用 draftRef、新名称与新操作号 | 工程读写，导入另需素材目录。单条音视频 ≤600 秒，每批 ≤100 项且 ≤20 GiB，工程 ≤100 片段、8 轨。冲突保留草稿，由用户决定另存 |
| transcribe_media、read_script | 已保存工程的快照及转写操作号返回实录编号与句数。读工程字幕用快照、offset、limit，每页至多 5 句 | 处理与正文分别授权。无正文或实录不关联时不可推断对白。auto_edit、preview_edits 只剪停顿，preview_timeline 只校字 |
| render_preview、read_preview、review_edit、request_apply_edits | 快照与候选号，渲染带操作号。优先使用 render_preview 返回的本机 `localFile` 交给同机预览器。无法直接打开时，按预览号和 nextOffset 串行回读，核对帧数、版本和 canRequestApply。应用还需预览号、操作号和 userConfirmed=true | 处理与预览授权，带字幕另查正文。`localFile` 只绑定当前授权连接、候选和预览，过期、换版、撤权或断线后失效。展示该版且用户明确确认才应用 |
| request_export、verify_export | 保存后以最新快照、操作号、新 MP4 绝对路径导出。同连接最新 outputId 与独立操作号核对 fullDecode、帧数、采样和字幕状态 | 授权目标目录，不覆盖。未取回成功结果不得报告核验通过 |
| get_job、list_jobs、cancel_job、get_operation、get_project_operation | 当前快照加原任务号或操作号，列表按 offset。工程级回执只传原操作号 | snapshot_stale 重取上下文后核对原任务。结果未知不换号重放，断线后只核对保存状态。每连接最多 100 次受理、同时一个任务 |
| open_in_desktop | 已保存的 projectId、expectedRevision、operationId | 用户明确要求且独立授权。失败只查工程回执，不自动唤起 |

## 对接样例与安装分工

- 脱敏验收用三份 24 fps 原片。按 C → A → B → A 选择非零入点，A 两段不交叠。前两镜 90、120 工程帧，画面叠化 6 帧时第二镜落在 [84,204)，仅声音先入 6 帧则画面落在 [90,210)。全片用 30 fps 半开区间，9∶16，最长 5400 帧。实际时长还要检查音尾和输出文件。替换第二镜后开头与其他源区间不变，旧确认作废。
- ZIP 生成器 `scripts/package-editing-skills.mjs` 已读目录索引，沿用每包四文件，无需修改。新增包由 Skill 侧维护。共享改动待安装负责人协调，`client/scripts/prepare-resources.mjs` 需增加四文件资源，`scripts/editingIntegration.mjs` 需增加受管映射、版本检查和旧安装迁移，设置页 `HeadlessAccess/components/EditingIntegration` 需显示第三项并容忍旧版缺字段。
- 首装、复装、旧版升级、用户同名目录与链接、链接被替换、卸载和重装都在独立宿主目录验证。只移除身份及目标仍匹配的受管链接。用户副本不替换。Windows 需另验安装路径、链接权限、卸载和宿主身份，不能借用 Mac 授权。
- P1 与 P2 复用本 Skill 的选材规则和样例，各自核对动作、快照与用户确认。现有 timeline@1 的四类修改不能承载有序源选段，手机和核心服务也不继承本机 Codex 权限。

## 设计依据和许可范围

2026-12-21 核对以下仓库的入口、文件目录及仓库级许可。仅参考剪辑方法与分工，规则、示例和验算均在本项目独立编写。没有引入上游脚本、提示词、素材、引擎或运行时依赖。以下记录不对各仓库内的第三方资产作许可推断。

| 仓库与核对版本 | 仓库许可 | 本项目采用的方法 |
| --- | --- | --- |
| [agents-video-editing-skills](https://github.com/iamaanahmad/agents-video-editing-skills/tree/263d96de1) | MIT | 分开处理素材、音量与复核。对白期间给音乐让位，检查切点底噪 |
| [ai-video-skill](https://github.com/TimoteoAltobrando/ai-video-skill/tree/c6ecf8a66) | MIT | 先清点再定方向，按镜号局部修改并复核相邻切点 |
| [claude-skill-video-editing-plus](https://github.com/agenticluke/claude-skill-video-editing-plus/tree/51d66619b) | MIT | 源片保护、对白与镜头边界相互校验，画幅重构后复查字幕 |
| [OpenMontage](https://github.com/OpenMontageInc/OpenMontage/tree/4daa05660) | AGPL-3.0 | 分开叙事规划、选材证据、实际执行和审片。保留逐镜取舍与回看位置 |
| [HyperFrames](https://github.com/heygen-com/hyperframes/tree/78a0dea70) | Apache-2.0 | 核查转场区间内画面覆盖、闪白和图层衔接 |
| [Remotion Skills](https://github.com/remotion-dev/skills/tree/2d814248b) | 此独立仓库未查到根许可证 | 仅参考按任务分派、分开时间线与预览核对的组织方法。不推定引擎许可证适用于该仓库 |
