# LycheeCut 桌面 MCP 契约 v1

优先从[Agent 连接](../../../docs/mcp-background-service.md)选择「当前桌面工程」，由应用注册 `lycheecut`。以下手动配置仅用于未列出的客户端。任何能在本机启动 MCP stdio 服务的客户端都可以使用固定配置。Mac 在剪辑工作区点「复制 MCP 配置」，Windows 在启用 MCP 的安装中点「桌面 MCP → 复制 JSON 配置」。服务使用当前安装的可执行文件和 `["--stdio", "--pair"]` 参数，无需 Codex。按客户端要求导入 `mcpServers` 或分别填写命令和参数。

桌面和无界面服务可协商 `2025-11-25` 与 `2025-06-18`。加载工具清单后仍须检查连接状态和当前授权。无界面配置另见[通用 Agent 连接说明](../headless/v1/README.md#连接通用-agent)。

状态查询可等待 0 至 30000 毫秒。桥接按 waitMs 加 5 秒设置单调截止时间。等待期间仍可使用 ping 和工具列表，其他工程请求会立即返回 not_ready。取消等待时，宿主须对原 JSON-RPC 请求发送 notifications/cancelled，并保持 requestId 与原请求编号及其 JSON 类型完全一致。桌面和桥接分别确认取消是否命中原等待。命中时取消通知和已取消的工具请求均不返回响应。若桌面已先完成自然状态回执，则原请求正常返回，迟到的取消不影响后续请求。桌面尚未接入且取消命中时，本轮配对会关闭，用户需重新开启共享。桌面已批准时，取消只结束状态查询，现有授权继续有效。宿主标准输入关闭或桥接进程退出时，本次配对立即关闭。

桌面模式提供 43 项工具，Mac 支持固定连接及一次性配对，Windows 使用固定连接。Mac 独立后台操作请参考 [headless/v1](../headless/v1/README.md)。工具的唯一清单为 [tools.json](tools.json)，输入和拒绝用例见 [examples.json](examples.json)。桌面编译时直接嵌入清单。MCP 使用 [2025-11-25 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)、[stdio 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)和[工具调用](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。操作顺序见[桌面使用说明](../../../docs/智能剪辑/当前能力与运行说明.md#mac-本机-mcp-agent)。

### 两种启动配置

- 固定配置使用 `--stdio --pair`。该进程是后台 MCP 桥接，拥有 Agent 的 stdio 生命周期。复制配置、初始化、探测和列工具均不占用工程连接。打开编辑工程后，本机 Agent 收到合法的 `get_connection_status` 请求时自动匹配当前工程，无需用户单独开启共享或批准连接。没有已打开的编辑工程时返回 `unavailable`，桥接进程继续等待下一次绑定。
- Mac 一次性配置使用 `--stdio <UUID>`，初始化时连接指定会话。收到 `unavailable` 后请重新生成一次性配置并连接。一次性入口从不自动寻找其他工程。缺参、多余参数、非法编号均不启动桥接。
- 编辑器关闭后固定配置和后台桥接仍可使用，工具发现与状态查询继续响应。桌面重新打开后，桥接会自动重新发现编辑器入口。重新连接后必须再查能力并取得新快照。若 Agent stdio 进程退出，桥接随该 Agent 连接结束。若程序移动，需重新配置程序路径。

外部宿主按桌面生成的配置启动当前 LycheeCut 可执行文件。每行一条 UTF-8 JSON-RPC 消息。先发送 `initialize`，确认服务返回的版本受支持后发送 `notifications/initialized`。`tools/list` 仅列静态定义，不暴露任何实际工程数据。当响应含有 `nextCursor` 时，用该值作为 `cursor` 继续发现，直到没有下一页。本机 Agent 自动接入当前工程后直接获得本机模式的完整编辑能力，外部共享仍按 `get_capabilities` 返回的授权动作执行。`get_connection_status` 只返回连接是否等待批准、已批准或不可用。以 `get_capabilities.actions` 确定本连接可用的工具。

`get_connection_status` 仅显示当前配对阶段 `awaiting_approval`、`approved` 或 `unavailable`。可传可选 `waitMs`（0 至 30000）进行一次短时等待，状态变化或超时后返回，连接获批后即使传入 `waitMs` 也立即返回。转写、试剪和导出等耗时任务请按原 `jobId` 间隔查询 `get_job`，不要把连接状态查询作为延时工具。`approved` 后仍须读取 `get_capabilities.actions` 确认当前能力。收到 `awaiting_approval` 时继续等待一次状态变化，不要求用户手动批准。收到 `unavailable` 时暂停工程操作，按下列入口恢复。仅历史核对授权跳过 `get_edit_context`。工具清单包含所有可发现的动作，实际可用范围随整片编辑、正文和历史核对授权变化。空时间线只提供可用的工程、导入、保存和任务核对工具，具体以 `actions` 为准。

| 工具                    | 读取范围                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `get_capabilities`      | 动作名与版本、工程模式、页大小、消息上限和授权截止时间                                                                         |
| `get_connection_status` | 当前短时配对阶段；不表示已授予的能力                                                                                           |
| `get_edit_context`      | 一次性快照编号、不透明修订引用、选区类型、帧范围和全工程总帧数                                                                 |
| `read_timeline`         | 选区片段的临时编号、所用素材、轨道序号、类型、静音标志和切点。台词选区仅含主视频轨，可见单片段只返回该片段。默认整片仅含可见轨 |
| `list_assets`           | 当前选区内去重的素材，以首次使用顺序排列，不读未上轨的素材库                                                                   |
| `inspect_asset`         | 快照内指定素材的类型、全素材时长和音轨标志。图片或未知属性可以为空                                                             |
| `get_operation_receipt` | 用户单独批准完整工程历史核对后，按单个原操作号核对最小应用、导出、素材导入、保存或工程操作状态                                 |

空工程的快照返回零帧和空区间，时间线及素材列表为空。获准整片操作的宿主可用 `get_project_status` 查询空时间线、保存状态及当前 MCP 任务编号。该工具不返回工程名、磁盘修订、路径或正文。

区间均为 30 fps 变速前的整数帧，含起点、不含终点。`sourceStartFrame` 表示裁切后片段首帧对应的源入点。多段不连续台词逐区间裁切，不返回中间未选部分。默认不共享字幕正文。工具不返回素材名、工程标识、原媒体编号、媒体字节、路径、账号或令牌。

工具参数中的 UUID 使用带连字符的标准格式，十六进制字母大小写等价。快照、素材、游标、任务、候选和嵌套动作的引用都遵循此规则。同一操作号仅改变 UUID 的大小写时仍返回原任务。台词编号、字幕正文和检索词不按 UUID 转换。

两个列表要求 `snapshotId`，可成对传入 `startFrame` 与 `endFrame` 缩小读取窗口。`limit` 默认 20，取 1 至 50。后续页传上次的 `nextCursor` 并沿用原窗口和工具，返回 `null` 表示结束。上限 64 KiB，超长输入关闭该 stdio 会话。成功时返回 `structuredContent` 和等价 JSON 文本。业务失败返回 `isError: true`，文本中含 `code`、`message` 和 `retryable: false`。

| 错误                    | 处理                                                   |
| ----------------------- | ------------------------------------------------------ |
| `invalid_input`         | 检查字段、帧区间和页大小，禁止传入额外参数             |
| `permission_denied`     | 确认桌面已授权且素材在本次共享内。连接关闭后重新配对   |
| `snapshot_stale`        | 连接仍获批时取新快照，从第一页读取。连接关闭时重新配对 |
| `media_busy`            | 核实是否已受理，检查当前媒体占用与连接操作上限         |
| `not_ready`             | 检查桌面响应和前置条件，查询超时不代表原操作失败       |
| `operation_unconfirmed` | 只按原操作号核对，不重放写请求                         |
| `result_too_large`      | 缩小时间窗或页大小                                     |

桌面批准整片或独立历史授权后，须等相应处理器就绪才报告 `approved`。准备期间仍为 `awaiting_approval`。纯只读授权无需等待。外部共享授权从用户批准时起保持 30 分钟。本机固定 Agent 授权保持 24 小时，桌面重启、工程切换、账号切换、授权撤销或 Agent stdio 退出时立即失效。等待和查询不续期。

桌面分发以 3 秒为受理回执截止时间，长任务仍按原号查进度。未领取的命令到期即失效，不能在窗口恢复后再执行。以下错误均为 `retryable: false`，不自动重放。

| 传输与受理状态                                                              | 宿主处理                                                                               |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 无连接、请求未发出或权限已撤销                                              | 工程工具返回 `permission_denied`。有效状态查询在连接中断时返回 `unavailable`           |
| 明确未领取，含核验和取消                                                    | `not_ready`，先检查桌面与前置条件                                                      |
| 纯查询已领取但缺回执                                                        | `not_ready`，不能推断被查任务失败                                                      |
| 提交、应用、导出、素材导入、保存、工程操作或 `verify_export` 已领取但缺回执 | `operation_unconfirmed`，只按原 `operationId` 查询。核验虽有只读提示，仍会受理异步任务 |
| `cancel_job` 已领取但缺回执                                                 | `operation_unconfirmed`，按原 `jobId` 查询任务终态                                     |

部分发送或已发送后断线，无法证明是否领取时，按已领取但缺回执处理。回执必须早于桥接的 `waitMs + 5000` 毫秒截止时刻，普通请求为 5 秒。外部帧上限含换行共 64 KiB，内部会话封装另计。关闭标准输入立即释放桌面连接，已排队响应最多再等待 5 秒写出。

调用 `preview_splits` 或 `preview_timeline` 时，分割帧越界、动作格式错误或音量超限返回 `invalid_input`。共享片段范围变化、引用的片段或台词已失效、`cut_words` 使用了非本轮 `transcriptId` 返回 `snapshot_stale`。字幕待校正、分割涉及转场、删减带配乐、词级时码不足、词段落在 `alignment_unchecked` 待核对区间、相邻词无法落在完整帧上或字幕与词文本不一致时返回 `not_ready`。按词候选使用非连续词编号、包含数字/金额/否定词等受保护词或与其它动作混用返回 `invalid_input`。应先由用户在桌面处理工程状态，避免反复改参数重试。

固定入口只接受同一系统账号下同一剪辑程序的本机连接进程。宿主名称为自报信息，LycheeCut 核实的是本机连接进程。打开编辑工程后固定配置自动接入，断开后自动重新开放入口。停止编辑工程、切换账号或修改工程会使当前快照失效。本机 Agent 可直接应用、保存、导入和导出，`request_import_media.filePaths` 与 `request_export.outputPath` 用于直接操作本机文件。外部共享仍保留桌面确认。已经交给外部宿主的信息无法由 LycheeCut 撤回。

桌面可以单独允许跨宿主历史核对。该授权默认关闭，仅完整工程范围可选，与整片编辑和正文共享分开。用户在新配对时明确批准后，宿主可用 `get_operation_receipt` 提交一个用户已有的原 `operationId`，查询同一账号和同一工程的应用、导出、素材导入、保存或工程操作的最小回执。该工具不要求快照，也不能枚举操作。它不返回工程属性、轨道、素材、正文、任务详情、候选、导出路径或文件引用。普通只读授权及片段、字幕选区不含此能力。历史核对不授予整片分析、试剪、编辑、应用、导入、保存、导出或正文共享能力。原有 `get_operation` 输入、输出和同宿主核对规则不变。

## 整片试剪与审片

Mac 用户在完整时间线勾选整片授权后，可使用[口播精剪](../../../skills/talking-fine-cut/SKILL.md)和[审片](../../../skills/video-review/SKILL.md)的调用流程。整片编辑工具都传本轮 `snapshotId`。连接状态和独立历史核对无需快照。整片精剪支持原速连续有声主轨和不超出片尾的配乐，最多 100 个剪后片段。候选有效期 15 分钟，应用前须完成桌面预览。

- `transcribe_media` 生成连接内临时引用。桌面用户保存工程时，实录可随本机缓存保留，旧引用不能跨连接访问。`read_word_timings` 使用 `transcriptId` 分页读取时码、精度和本轮 `wordId`；未授权正文时不返回文字，单独授权正文后额外返回 `captionId`、`text` 和数字/金额/否定词的 `protected` 标记。`review_video` 报告工程与实录疑点，包含 `possible_repeat`、`possible_filler`、`possible_retake` 和 `possible_tangent`；`unchecked` 表示未检查。`compared` 仅统计实录与字幕成功对齐的句数。分段原稿独立核对实录，分别用 `script_number_difference` 和 `script_wording_difference` 报告数字及措辞疑点。`script_unchecked` 表示该段无法可靠关联。没有分段原稿时这两项比对列入 `unchecked`。仅返回类别和帧位置，不返回三份正文、素材摘要或口播项目编号。
- `inspect_caption_settings` 需要整片授权，读取字幕显隐、字幕数量和样式字段，不返回任何字幕正文。`preview_caption_style` 可按 `fontSize`、`color`、`x`、`y`、`outlineWidth`、`outlineColor`、`background` 或 `visible` 生成待确认的字幕样式副本，不读取或修改字幕正文，不要求正文授权。两者都拒绝额外字段和越界值。候选生成后按原流程用 `review_edit` 查看。本机 Agent 调用 `request_apply_edits` 直接应用，外部共享才等待桌面确认，确认前工程保持不变。
- `preview_transcript_edits` 接受本轮 `transcribe_media` 返回的 `transcriptId`，用本地实录生成待确认字幕。不要求正文授权，也不向宿主返回字幕文字。可传入 `style`，将字幕生成和样式更新放入同一个候选。再次转写后旧 `transcriptId` 返回 `snapshot_stale`。应用后字幕显示开启。请取得新快照，本机 Agent 直接保存，外部共享再请求用户确认保存。
- `auto_edit` 自动试剪整片。指定停顿先用 `detect_pauses`，无字幕时须先完成本轮 `transcribe_media`。扣除留白与两端字幕占用后，净删减不足 2 帧的间隔不会进入整片试剪。选定后调用 `preview_edits`。传入 `operations` 数组，每项为 `{"type":"compress_pause","pauseId":"本次查询返回的 UUID"}`。批次共用外层 `keepMs`，默认为 400，按 30 fps 向上取整。
- `inspect_item` 按共享片段编号核对入点、淡入淡出和音量。`preview_splits` 按绝对帧号预演单片段分割，保留源入点和两侧内容。
- 单独授权正文后，`find_transcript` 搜索当前工程字幕，查询最多 120 个 Unicode 码点，`read_script` 每页最多 5 句。`preview_timeline` 按 `captionId` 预演删句和纠字，音量与空镜按共享 `clipId` 限定。整句删减仅支持无配乐的单主轨。候选标为 `requires_human_review`。
- `preview_timeline` 的 `cut_words` 按词级时码预演删改。每项为 `{"type":"cut_words","transcriptId":"本次转写编号","reason":"filler|retake|repetition|tangent","wordIds":["w3","w4"]}`，`transcriptId` 必须匹配本轮 `transcribe_media` 生成的实录；词编号必须连续、来自该实录的 `token` 级时码且总计不超过 200 个词；`cut_words` 不能与字幕、音量、空镜或整句删减混批。删除区间联动主轨、其它轨道、字幕和控制点，仅在副本上生效。数字、金额和否定词已标记 `protected`，包含时整批拒绝；落在 `alignment_unchecked` 待核对区间的词段返回 `not_ready`。人名、主动留白和有意重复没有自动删除，桌面会逐刀展示原文、原因和原片/候选试听，桌面改选后旧候选失效。本机 Agent 可直接由 `request_apply_edits` 应用，外部共享仍由用户确认。
- `review_edit` 读取候选 `candidateId` 的复核结果。保留项带 `reason`，`unverified` 表示原声证据不足，`audio_content` 表示区间内仍有背景声或配乐，`short_pause` 表示可剪静音不足，`clipped` 表示仍有截音风险。`detect_scene_cuts` 读取停顿候选画面疑点，包括黑场、静止、镜头切换、切点画面跳变和疑似短残帧，最多 200 条。画面疑点只供核对，不自动改变切点。通过时码检查不代表已检查烧录遮挡。扩展列表用 `offset`、`limit` 和返回的 `nextOffset` 翻页。
- `request_apply_edits` 在本机 Agent 模式直接应用，在外部共享模式请求桌面确认。应用后旧快照失效，用新快照核对时间线。`request_export` 可传 `outputPath` 直接导出，本机 Agent 模式不等待桌面选址。只有具备整片编辑授权的固定本机连接可使用指定路径。目标必须是现有目录下尚不存在的绝对 MP4 文件路径。已有文件和符号链接不会被覆盖。复用同一操作号时查原回执，不会再次发布。外部共享的确认和选址期间状态为 `awaiting_confirmation`，提交本机渲染时才转为 `running`。用最新一次成功导出的 `outputId` 请求 `verify_export`，复读文件比对 SHA-256，返回对应的整片解码证据。
- `request_local_media_import` 仅在 Mac 完整范围整片操作连接可用，允许从空工程申请。输入只有本轮标准 UUID 格式的 `snapshotId`、`operationId`，以及非空且不重复的 `kinds`（`video`、`image`、`audio`）。重复操作号只在同一快照和参数等价时返回原任务。UUID 忽略大小写，类型顺序不影响比较。不要传入路径、文件名、选择范围、授权信息或其他字段。
  - 首次只领取任务，桌面用户再选择文件或文件夹并单独确认。许可可限当前操作，或限本工程本次连接且最长 30 分钟。会话许可允许缩小类型和再次扫描，扩大范围须重新选择。停止本批由桌面控制，外部 `cancel_job` 不适用。
  - 任务等待时为 `awaiting_confirmation`，扫描、复制、登记及核对修改期间为 `running`。仅新增项进入工程素材库。时间线及 `list_assets` 保持原有语义。无新增沿用快照，有新增时须完成共享快照更新才会成功。重新取得快照后按原操作号查询，勿重复提交。
  - 当前连接成功时 `summary` 返回非负整数 `added`、`duplicates`、`skipped`、`failed`，合计为所选类型的候选数。无匹配或全部重复也可成功。拒绝或提交前停止为 `cancelled`。明确整批失败为 `import_failed`，历史标为 `cancelled`。无法核对已开始登记的操作时为 `import_unconfirmed`，历史保留 `needs_reconciliation`。历史核对只返回原有四字段，不带统计和名称。
- `request_import_media` 在本机 Agent 模式可传 `filePaths` 直接复制素材并追加到对应轨道，省略时使用本机系统多选器。外部共享需要用户确认。原文件不修改，提交复制和更新工程后才算成功。导入可从空工程开始。导入后重读获准动作并取得新快照，核对已上轨的素材。
- `request_save_project` 在本机 Agent 模式直接保存，外部共享需要桌面确认。原生保存当前草稿和工程修订，若工程内容已变化则拒绝保存。保存成功后取得新快照，保存不会自动触发导出。
- `request_project_action` 接受 `create`、`open`、`save_copy`，分别用于申请新建、打开和另存副本。打开由用户在桌面工程列表选择，宿主收不到列表、工程名称、编号或路径。新建和打开前须保存未保存修改，完成后当前共享关闭，目标工程须由本人重新授权。另存以当前草稿生成独立副本，名称由桌面生成并在确认框展示，原工程和当前连接保持不变。原操作回执留在发起工程。如果在未保存的草稿中发起并切换成功，原草稿可能不再可查，请在桌面核对。

异步操作传独立 UUID 作为 `operationId`。按 `jobId` 调用 `get_job`，按 `operationId` 调用 `get_operation`，或用 `list_jobs` 查看当前连接内的记录。同号同参返回原任务。同号异参拒绝。结果不明时核对原操作，不自动重放。`cancel_job` 可取消转写和停顿试剪；`preview_caption_style` 与 `preview_transcript_edits` 只提交同步候选，不成为可取消的媒体任务。每个连接最多 100 次操作，同时仅一个任务，关闭清空连接内任务和候选引用。客户端断开不会撤销用户已经确认启动的文件导出。

## 本机画面分析与重构

工作区可复用源内容、授权区间、时基、模型和分析版本一致的本机索引。复用缓存仍需为当前快照重新调用 `analyze_scenes`，并使用该次返回的任务号。旧任务号不能跨快照读取内容。可以在桌面「工作区 → 组件管理 → 语义索引缓存」单独清理。

以下五项工具都使用当前工程快照。它们只读取本机已安装的模型，不会自动下载、请求云端模型或接受调用方指定的模型文件。可先在「工作区 → 组件管理」下载所需模型。模型输出仅作复查线索，不据此推断身份。

- `analyze_scenes` 需要中文图文检索模型。可传 `assetIds` 选择 1 至 20 个公开的画面素材，省略时使用所有可用画面，超过 20 个请分批。只分析获准的源区间。等待任务成功后保留这一次的 `jobId` 作为 `indexJobId`。
- `search_assets` 传 `indexJobId` 和不超过 120 个字符的 `query`，例如“在海边散步的人”。本机用已生成的图像向量匹配查询，不会重新解码全部视频。
- `read_scene_results` 传索引或检索任务的 `jobId`，按 `offset` 和 `limit` 分页，最多 50 条。仅返回快照内的素材编号、30 fps 原片帧区间 `[startFrame, endFrame)`、代表帧 `posterFrame`、推测标签和检索相似度。没有匹配时为空。只保留最近一次成功索引及其最近一次成功检索。新索引或快照替换后不再使用旧引用。
- `preview_subject` 以 `clipId` 选择 2 至 360 帧的原速正放视频。`detector` 填 `portrait`、`object` 或 `saved`。前景物体必须给出 `region`，人像可选。框的 `x、y` 是中心，宽和高使用 `width、height`，均按源画面左上角起算的百分比。`anchor` 是从零开始的片内帧。`effect` 支持 `cutout`、`blur`、`blur_background`、`track_blur` 和 `track_label`。前面三种可指定 `feather`，范围 0 至 100。跟踪标签还要传 1 至 32 字的 `text`，需要正文授权。
- `preview_reframe` 传目标 `ratio`，支持 9:16、16:9、3:4、4:3、1:1、4:5。传 `clipId` 只处理该片段，省略则分析全部可编辑画面（最多 100 段）。已有主体蒙版优先，其他片段使用 `portrait` 或 `object`。跟随速度 `pace` 可选 `steady`、`normal`、`fast`。画幅影响整条时间线，已存在的画布蒙版和动态模糊框可能错位，需在重构前移除，之后再绑定。

`saved` 复用已保存蒙版，不传 `anchor` 或 `region`。在保留主体、模糊主体或模糊背景时可传 `strokes`，每次最多 16 笔。每笔包含片内帧 `frame`、半径 `radius`（1 至 48 个蒙版像素）、模式 `mode=restore` 或 `mode=erase`，以及 1 至 32 个百分比坐标点 `points`。补回与擦除针对当前白色选区。只处理候选中的该帧。

单片段手动构图可传 `focusPoints` 替代自动分析，不能同时指定 `detector` 或 `pace`。每个点含递增的片内源帧 `frame`、百分比焦点 `x、y`，可选 `cut=true` 避免跨切点插值。每个片段最多 32 点。手动取景和复用蒙版都不需要重新下载模型。

桌面 MCP 需要整片编辑授权。使用 `read_timeline` 与 `list_assets` 取得临时编号。仅可见视频轨实际使用的区间参与分析，隐藏轨、禁用片段、仅有声音的引用和未上轨的素材不自动共享。要查找未上轨的整个素材库，请用桌面「素材」面板。

除分页读取外，任务传独立的 `operationId`，用 `get_job` 查询或 `cancel_job` 取消。两个 `preview_` 工具仅生成候选。取回 `candidateId` 后在桌面播放复查，使用 `review_edit` 检查可应用状态。用户确认后按原流程申请应用、保存。重新获取快照再继续。

## 高光粗剪、配空镜与成片收尾

调用 `preview_story_edit` 前先确认 `get_capabilities.actions` 已列出该工具。需要整片编辑和正文授权，并须能够在桌面预览候选。选镜只使用可见视频轨实际使用的源区间，不能借助索引读取隐藏轨、禁用片段或未上轨素材。只用本机已安装的模型，缺少时由用户在组件管理中按需安装，MCP 不自动下载。处理单个主体或手动构图仍使用 `preview_subject` 或 `preview_reframe`。

请求为对象，必填当前 `snapshotId`、新的 `operationId` 和 `mode`。两个编号均为 UUID。不接受额外字段、路径、模型参数或授权开关。

- `highlights` 按检索相关性选镜，去重后按节奏组接高光粗剪。可传整数 `targetSeconds`（1 至 600 秒）和 `order`（`relevance` 按相关性、`source` 按素材原顺序）。主轨存在复杂冲突时明确拒绝，保留原剪辑。
- `broll` 按文稿或查询为时间线配空镜，不接受 `targetSeconds` 或 `order`。未传 `query` 时优先使用已核对的工程字幕，其次使用当前快照内已核实的本轮转写。借用转写不会写入字幕，镜头依据仍为 `caption`，摘要不含正文。
- `finish` 在现有剪辑上收尾，至少传入 `style`、`title`、`look`、`audio`、`ratio` 中的一项。不接受 `indexJobId`、`query`、`shotSeconds`、`targetSeconds` 或 `order`。

高光与空镜必须传 `indexJobId`，使用当前快照下最近一次成功的 `analyze_scenes` 任务号 `jobId`（UUID）。不能使用 `search_assets` 的任务号或旧索引。可传 `query`（1 至 120 个 Unicode 码点）和整数 `shotSeconds`（1 至 12 秒）。

三种模式都可选包装风格 `style`（`clean`、`cinema`、`lively`）、标题 `title`（1 至 60 个 Unicode 码点）、调色 `look`（`neutral`、`cinema`、`warm`、`cool`、`mono`）、音频 `audio`（`speech`、`balanced`）和画幅 `ratio`（9:16、16:9、3:4、4:3、1:1、4:5）。只有传了画幅才能指定 `detector`（`portrait`、`object`）和跟随速度 `pace`（`steady`、`normal`、`fast`）。查询和标题不能全为空白或含控制字符。标题只在本机用于包装，不发送给上游模型。

[examples.json](./examples.json) 中将海边日落剪成竖屏高光。只做收尾时可按下例提交，实际调用请替换两个 UUID。

```json
{
  "snapshotId": "11111111-1111-4111-8111-111111111111",
  "operationId": "f17e4000-aaaa-4000-8888-000000000006",
  "mode": "finish",
  "style": "clean",
  "title": "海边一刻",
  "look": "warm",
  "audio": "balanced",
  "ratio": "9:16",
  "pace": "steady"
}
```

任务回执沿用 `preview_reframe`。传入 `jobId` 可调用 `get_job` 查询或 `cancel_job` 取消。也可用原 `operationId` 调用 `get_operation`，或用 `list_jobs` 分页核对。

成功后用本次 `candidateId` 和快照调用 `get_candidate_summary`。可选的 `shots` 最多 100 项，旧候选可省略。每项只含以下五个必填字段，三个帧号均为 30 fps 非负安全整数。

- `assetId` 取本端 `list_assets` 公开的临时编号。
- `startFrame` 和 `endFrame` 标出源帧半开区间 `[startFrame, endFrame)`，`timelineFrame` 是该镜头在成片时间线的起点。
- `reason` 为 `query`（查询匹配）、`caption`（文稿匹配）或 `diversity`（补充不同画面）。

摘要不返回标题、查询、正文或路径。在桌面播放并用 `review_edit` 复核，确认后按原流程申请应用。该任务只在当前连接内核对，不提供跨连接历史回执。

## 视觉预演

在 `get_capabilities` 确认可用操作并取得正文授权后，用 `read_timeline` 返回的当前快照 `clipId`。桌面使用本轮 UUID。下列动作放入 `preview_timeline.changes`，连同其他动作每批共 1 至 20 项。`cut_words` 单独成批。

| type         | 额外参数                    | 语义                                                                                                             |
| ------------ | --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `grade`      | `look`、`intensity`         | `neutral`、`cinema`、`warm`、`cool`、`mono` 之一，强度为 0 至 100 的整数                                         |
| `title`      | `preset`、`text`            | `title`、`price`、`badge` 之一，文字为 1 至 60 个非空单行字符。图文从指定片段起点开始，最长 3 秒                 |
| `transition` | `style`、`frames`           | 后一段的 `clipId`，同轨相邻且素材余量足够。`dissolve`、`black`、`wipe` 之一，时长为 1 至 60 帧                   |
| `keyframe`   | `channel`、`frame`、`value` | 片段首帧为 0。`x`、`y` 为 −100 至 100，`scale` 为 10 至 300，`rotation` 为 −360 至 360 度，`opacity` 为 0 至 100 |

只提交参数和本轮编号。不要传文件路径、内部素材槽位、任意滤镜或令牌。查询原 `operationId` 核对受理结果，再用 `review_edit` 核对候选范围。应用沿用当前连接的确认策略。切换快照会使旧编号失效。

## 成片质检与修复候选

用当前快照、最新一次导出的 `outputId` 和新的 `operationId` 调用 `verify_export`。只在 `status: "succeeded"` 且 `fullDecode: true` 的核验回执中读取可选的 `quality`。当前连接的 `get_job`、`get_operation` 和 `list_jobs.items` 遵守同一规则。普通导出、运行中、失败、取消和历史回执都没有该字段。旧回执仍有效，缺少报告时应说明质检结果未知。`list_jobs` 的 `limit` 默认 20，取 1 至 50。整帧上限为 64 KiB，按 UTF-8 计入 JSON 文本、结构化结果、最长请求 ID 的转义和换行，实际条数可能少于 `limit`。将返回的 `nextOffset` 作为下一页的 `offset`，直到 `nextOffset` 为 `null`。

- `version: 1` 的 `score` 是 0 至 100 的整数规则分。`checks` 只列出实际执行且可见的检查，未列出项不能推断为通过。`issues` 最多 8 条，`truncated: true` 表示仅展示部分疑点，翻页查询任务不会补齐同一份报告。高分或空列表都不能代替试听和看画面。
- 每条疑点只有 `kind`、`severity`（`warning` 或 `review`）、`startFrame` 和 `endFrame`。范围是成片帧 `[startFrame, endFrame)`，按 `fps: 30`、`offset: 0` 定位。若版本未知、字段不合法、`frames` 与核验回执不一致，或不满足 `0 <= startFrame < endFrame <= frames`，忽略整份报告。变速后成片帧与源帧可能不同，不可直接把疑点帧号当剪切点。
- 报告不含正文、路径、素材标识或服务信息。未授权正文时不提供字幕和剪点类检查与疑点。只使用当前 `get_capabilities.actions` 已授权的动作，缺少所需权限或无法定位时停在说明疑点这一步。

1. 让用户回看疑点前后。若 `music_mask` 确实是配乐盖住对白，在允许的范围内用 `read_timeline` 核对本轮 `clipId`，按授权用 `preview_timeline` 的 `volume` 动作试调该片段。字幕位置有问题时，可先查 `inspect_caption_settings`，再用 `preview_caption_style` 试调全局字号或位置。报告不会自动改工程，黑场或静止也可能是创作安排。
2. 用 `get_job` 取得成功的 `candidateId`，调用 `review_edit`，向用户说明影响范围并请其核对桌面同版预览。取得明确确认后才用当前 `snapshotId`、新 `operationId` 和该 `candidateId` 调用 `request_apply_edits`。本机 Agent 可能直接应用，不能依赖第二次弹窗。外部共享仍须用户在桌面确认。
3. 应用后获取新快照，按授权保存、另行导出，用新 `outputId` 重新核验。原报告只对应原成片。

## 已保存成片的本机复查

保存工程后导出同一修订，桌面原生层会核对轨道、源入点、素材引用、字幕设置和实际导出参数。LycheeCut 在本机应用数据目录为当前账号的每个工程保留最近一次已绑定修订的有声多轨成片记录。重启后须在桌面重新核对工程修订和文件摘要。MCP 不返回此记录的路径或摘要。重启不恢复配对、操作历史、确认、候选或 `outputId`。未保存的工程只能在当前授权内通过 `verify_export` 核验本次导出。历史核验不能代替当前调用。

## 同一工程内继续操作

本机 Agent 的导入、候选应用和保存可以沿用同一整片连接，外部共享仍逐次确认。授权期限、正文权限和历史权限保持不变。写入及本机文件繁忙期间，工程查询可能返回 `not_ready`，可在本机处理结束后核对原任务。写入后先查能力与 `get_edit_context`，使用新快照继续查询同一连接的原 `jobId` 或 `operationId`。旧快照、素材及片段编号、游标、停顿、实录、候选与核验引用均不可用于新版本。

手动修改、切换工程或选区、换号、撤权、到期、断线均会停止共享。若桌面无法核实写入后的修订，也会关闭连接。连接关闭后由用户重新开启共享，并按原操作号核对写入。

## 重新配对后的核对

同宿主按原流程重新授权整片操作后，先取新快照，再用新 `snapshotId` 和原 `operationId` 调用 `get_operation`。该工具仍仅支持同一桌面工作区、工程、同一直接启动 stdio 的宿主进程。跨宿主时必须在 LycheeCut 桌面端单独批准历史核对，再调用 `get_operation_receipt` 并传原 `operationId`，不得为此开启整片编辑或正文授权。原进程身份由 Mac 原生层核验，宿主不能自报。

`get_operation_receipt` 仅支持当前 LycheeCut 桌面进程的有效工作区会话，退出或重启后失效。宿主重启或更换时，可在桌面重新批准历史核对后，按用户给定的原操作号查询。归属不符、操作号未知或回执过期时统一不可查询，不泄露记录是否存在。此时请在原设备核对工程或导出文件，禁止换号重放。

- 仅应用、导出、素材导入和保存可返回跨连接历史。结果只含 `operationId`、`name`、`historical: true` 和 `status`。状态为 `succeeded`、`cancelled` 或 `needs_reconciliation`。不能取回旧任务、工程权限、文件引用或正文。不能用旧操作号重新发起写入。
- 自操作结束起 30 分钟内可查询，桌面工作区最多保留 500 项可核对的申请记录。到期清除内容，仅保留用过的操作号用于去重，不占用这 500 项的容量。当前工作区会话内，即使重新配对或更换候选，也不能用已过期的操作号发起新的写入。换号、会话重置或退出后不再保留，不能依赖跨重启去重。结果未知、核对记录缺失或过期时由用户在原设备检查，不推断成功或自动重试。应用成功仅表示编辑状态更新，另需用户保存。导出历史无法替代当前文件核验。
- 确认前或选址期间断开，申请即取消。已打开的系统文件选择器即使迟到返回，也不能启动渲染。已经提交给渲染器的导出继续核对结果。切换模板不会改变草稿身份，首次保存后按同一工程编号核对。
- `get_job`、`get_operation` 当前任务和 `list_jobs` 列表项使用与原动作一致的成功证据要求。成功核验必须包含文件引用、帧数、音频采样数、字幕合成状态和 `fullDecode: true`。失败必须带对应动作的原因，取消和运行中不得携带成功证据。历史回执仍只返回四个字段。
- 连接内任务失败会给出 `reason`。转写、预演和核验失败分别为 `transcription_failed`、`preview_failed` 与 `verification_failed`。`apply_unconfirmed` 和 `export_unconfirmed` 表示操作结果待核对。

在项目根目录运行 `node --test client/tests/{mcpSelection,mcpContracts,wholeCommands}.test.mjs` 验证脱敏选区、输入输出样例与回执，在 Mac 的 `client/src-tauri` 下运行 `cargo test --locked --lib mcp::` 验证清单样例、权限和分页隔离。
