# 核心 Agent 文字对话

2026-12-15 核对口播 `696eb6b` 和核心 `821d88f`。核心服务已上线。下文描述本地源码支持的接口，口播 API 与桌面版本、应用授权、收费开关和技能来源仍需按实际环境核对。

底部 Dock 的「AI 对话」提供多轮对话、历史、流式回复与工具动作卡。客户端只访问口播 API。核心 Agent 持久化会话、历史、审批与动作，口播服务端执行本应用的业务并保存回执。工具身份与回调见[口播工具接入契约](agent-integration.md)。

## 连接配置

管理员在核心后台「管理中心 → 工具接入」为 `likeai-talk` 签发并保存主密钥，再到口播填写同一密钥和核心服务根地址，例如 `https://agent.example.com/core-agent`。启用连接后在核心刷新清单。身份和会话归属仍以应用、租户和用户 ID 为准；应用主密钥轮换步骤见《口播工具接入契约》。

配置保存在现有 Settings 存储中，签名密钥使用现有 `AssetSigningKey` 派生的 AES-GCM 密钥加密。普通用户只能读取可用状态；管理员也不能读取原始密钥或密文。保存时空密钥表示保留，显式清除只在关闭连接时允许。若服务端保护密钥发生变更，需重新保存连接密钥。

`GET /api/v1/admin/agent` 及 `PUT /api/v1/admin/agent` 仅管理员可用。

首次配置的 PUT 示例

```json
{
  "enabled": false,
  "base_url": "https://agent.example.com/core-agent",
  "integration_secret": "",
  "clear_integration_secret": false,
  "paid_generation_enabled": false,
  "spending_paused": false,
  "stepped_schedules_enabled": false
}
```

响应包含 `enabled`、`base_url`、`app_id`、`configured`、`integration_secret_configured`、`paid_generation_enabled`、`spending_paused`、`stepped_schedules_enabled` 及可选 `updated_at`。PUT 必填 `enabled`，已有地址应一并回传。后三个业务开关新配置默认关闭，更新时省略则保留原值。显式清除密钥会同时关闭收费生成。

### 能力开关

| 管理端字段 | 实际范围 |
| --- | --- |
| `enabled` | 控制口播的 AI 对话入口及集成连接。只需暂停收费时保留连接，以便查询和接收原任务结果 |
| `paid_generation_enabled` | 允许发布制片、角色素材分析和创建定时口播三项能力。核心仍须单独授予可写权限，用户仍须有对应授权 |
| `spending_paused` | 暂停 Agent 对话和定时制作的新增业务费用，包括已排队但未向供应商提交的子任务。保留原提交的查询、结算和回报。手动工作台和核心对话模型的费用独立处理 |
| `stepped_schedules_enabled` | 允许在对话和任务页创建 v3 热点口播计划，任务页可预览、修改并重新确认。现版没有整轮执行回退。关闭不改变已确认的分步计划，也不代替核心的全局停派 |

登录后读取 `GET /api/v1/agent/status`。其中 `available` 等于连接已开启且 `configured` 为真，后者仅代表本机服务端已填地址且能解密凭据。口播另外向核心请求 `GET /v1/client-features`。核对失败时，依赖核心的能力按关闭处理，不能据此认定模型或网络正常。

- `interactiveInput` 与 `characterAssets` 表示口播支持交互选项和角色附件。
- `talkingAutoApproval`、`talkingConversationApproval` 与 `talkingSegmentPreference` 分别要求对应的核心能力及口播收费开关。`fullAuthorization` 还要求核心同时提供 `talkingConversationApproval` 和 `fullAuthorization`。这里的布尔值表示**允许选择**该模式，具体会话是否已开启另查会话授权。
- `timelineEditing` 使用核心返回的工作区能力，独立于收费生成。旧版本没有返回的能力按不可用处理。状态接口没有返回 `spending_paused`，可选授权模式不保证本次消费获准。

管理端核对旧任务和回调见[存量交接核对](agent-integration.md#存量交接核对)。定时计划与设备领取使用[单独的执行协议](agent-integration.md#定时计划与设备执行)。

## 用户接口

以下路径均以 `/api/v1` 为前缀，使用口播现有 Bearer 会话鉴权。

| 方法与路径 | 正文 / 参数 | 响应 |
| --- | --- | --- |
| `GET /agent/conversations/{id}/actions` | 可选 `limit`，1～20 | `{items}` |
| `GET /agent/actions/{id}` | 无 | `ActionView` |
| `POST /agent/actions/{id}/refresh` | 无 | 核对原操作后返回 `ActionView` |
| `POST /agent/approvals/{id}/decision` | `{decision,revision}`，决定为 approved 或 rejected | 新动作返回 `ActionView`，历史制作审批返回 `JobCard` |
| `GET /agent/status` | 无 | `{enabled,available,interactiveInput?,characterAssets?,talkingAutoApproval?,talkingConversationApproval?,fullAuthorization?,talkingSegmentPreference?,timelineEditing?}` |
| `GET /agent/conversations` | 可选 `cursor` | `{items, nextCursor}`，每页最多 30 条 |
| `POST /agent/conversations` | `{title,talkingAutoApproval?,fullAuthorization?}` | 201，`{id,title,createdAt,talkingAutoApproval?,fullAuthorization?,talkingApprovalRevision?}` |
| `GET /agent/conversations/{id}/talking-approval` | 无 | `{enabled,fullAuthorization?,revision}` |
| `PUT /agent/conversations/{id}/talking-approval` | `{enabled,fullAuthorization?}` | `{enabled,fullAuthorization?,revision}` |
| `DELETE /agent/conversations/{id}` | 无 | 204，无正文。核心确认删除后清理当前账号在该会话中的本地附件引用 |
| `GET /agent/conversations/{id}/messages` | 可选 `before` 消息序号 | `{items,nextCursor}`，每页最多 30 条，按消息序号升序。消息可含原始创建时间 `createdAt`（RFC 3339） |
| `POST /agent/conversations/{id}/messages` | `{clientMessageId,parts:[{type:"text",text}],assetIds?,characterRef?,interactiveInput?,inputAnswer?,jobRefs?,talkingApproval?,talkingApprovalRevision?,talkingDefaults?,workspaceContext?}` | 202，`{messageId,runId}` |
| `GET /agent/character-choices` | `page`、`page_size`、`q` | `{items,page,page_size,total,pages}` |
| `GET /agent/runs/{id}` | 无 | `{id,conversationId,kind,status,error}`，错误为安全文案 |
| `GET /agent/runs/{id}/events` | 可选 `after` 事件序号 | `text/event-stream` |

客户端可用可选 `jobRefs` 引用最多五张已有卡片。明确重做未知任务时只引用该动作，由核心重新请求确认。动作卡可打开我的订阅、指定角色、指定项目、指定定时任务，或通过 `talk.workspace` 打开口播工作区。定时任务创建成功后返回 `talk.schedule` 链接，携带 `scheduleId` 打开任务中心的对应执行记录。角色素材和项目选择支持对话内弹窗。

对话创建热点口播的预检需要分步开关、收费开关和核心对该工具的写入授权。制作计划独立确认，设备须支持 v3。旧会话里尚未确认的 v2 草稿不能静默改为 v3。出现 `preview_stale` 时先核对旧计划，再按当前版本重新预检。

动作卡可附带 `startedAt`，表示原口播或分析作业的受理时间。核心记录为失败的已批准口播卡可附带 `talkingProgress`，字段为 `sequence`、`status`、`title`、`lines`、`error`，完成时可含 `completedAt`。状态取自原任务回执，也会采用同一账号在项目中确认保存的完整成片。`awaitingAnalysis` 表示批次可在人工重新分析成功后续作。

任务侧栏按开始时间倒序显示。滚动到底部时通过消息的 `before` 游标提取更早的任务卡，按动作 `id` 去重。下拉刷新时读取当前会话的任务状态，已加载的历史卡片仍可查看。

发送素材时先通过 `POST /api/v1/assets/upload` 上传到口播，或选择本人已有资产。对话上传使用 multipart 字段 `purpose=library-upload` 和 `reuse_existing=1`。服务端以实际收到的文件计算 SHA-256，匹配本人已上传、同媒体类型且内容相同的可用素材。命中时返回 HTTP 200 和已有素材（含原 ID、名称），首次保存返回 HTTP 201。聊天素材可以跨会话重复引用，编辑器的草稿清理会保留这些文件。

资产库与对话选择器使用相同的分类。末尾的「素材」列出本人上传的图片和视频，使用 `purpose=library-upload&kind=visual`，也可按 `kind=image` 或 `kind=video` 筛选。「自定义音色」下的「上传音频」使用 `purpose=library-upload&kind=audio`。对话中上传的文件按媒体类型出现在相应列表。

文件列表走 `GET /api/v1/assets?attachable=true&page=1&page_size=24`，可用 `q` 按名称筛选。接口返回 `{items,page,page_size,total,pages}`，条目含 `id`、`kind`、`name` 以及可用的视频封面标记 `has_poster`。本人上传的相同媒体按类型、大小和 SHA-256 折叠，优先展示可重复引用的素材，其余选择最新的一项，同时间按 ID 正序。结果按创建时间倒序、ID 正序分页，历史素材 ID 仍可读取和引用。旧客户端沿用原查询结果。

对话选择场景、已制作音色和成片时，分页查询分别附带 `category=scene`、`category=voice`、`category=finished`，响应回显该分类。返回本人资产对应的可引用文件 ID，分别取场景主视角、音色参考样音和已存在于服务端的完整成片。按资产名称搜索。本机成片需要上传文件后才能作为对话附件。

预览以已登录账号读取 `GET /api/v1/assets/{id}/content` 或已有视频封面 `GET /api/v1/assets/{id}/poster`。每条消息的 `assetIds` 最多包含 6 个本人可用的图片、音频或视频 ID。口播校验归属后才向核心转发 `assetRefs:[{id,kind,name}]`。历史消息也返回这些公开引用，重试继承同一份引用。文件保留在口播端。

支持 `characterAssets` 时，素材选择器可按角色或造型名称分页检索本人有可用形象的角色。每行含 `{id,kind:"character",name,lookId?,lookName?,imageId}`，其中 `imageId` 仅供预览。发送 `characterRef:{id,lookId?}`，每条消息最多选一位角色，计入六份素材上限。口播根据角色与造型关系校验后向核心转发 `{id,kind:"character",name,lookId?,lookName?}`，历史保留已选名称和稳定标识。

删除会话时由核心校验会话归属并撤销该会话的历史读取权限。口播删除相应的本地附件引用，素材文件和已有口播项目继续保留。重试删除时，如果核心返回会话不存在的 `not_found` 错误，并且当前账号仍持有该会话的本地附件引用，口播清理对应引用后返回 204。会话已不可访问且无对应本地引用时返回 404 `agent_conversation_missing`，普通路由 404 返回 `agent_not_found`。

客户端每条新消息生成 UUID `clientMessageId`。请求需含 1～10 个非空文字段，每段最多 32,000 字符。提交响应不确定时保留消息编号、原文、原附件、制作设置与授权范围和修订，通过「确认发送结果」重放原请求。相同账号和会话内同号同内容返回首次受理的 `messageId` 和 `runId`，同号换输入会冲突。历史读取、重新进入会话和续接事件均不提交新消息。

口播服务端使用当前已验证用户的不可变 ID 签发五分钟 HS256 身份：`appId=likeai-talk`、`tenantId=likeai-talk`、`admin=false`、`iss=core-agent-local`、`aud=core-agent`。客户端不能指定其他用户或获得此签名密钥。上游继续验证会话和运行的用户归属。

## 会话授权与计费范围

**默认手动确认。开启「本对话全授权」后，一条消息可能触发多笔单次业务费用。** 用户主动变更授权时按下表设置。授权版本取创建会话响应的 `talkingApprovalRevision` 或授权接口返回的 `revision`。两者均表示当前会话授权版本，和动作审批卡的 `revision` 分开使用。

| 模式 | 创建会话 | 修改已有会话 | 新消息字段与生效范围 |
| --- | --- | --- | --- |
| 手动确认 | 省略两项开关 | `{"enabled":false}` | 省略 `talkingApproval` 和 `talkingApprovalRevision`，需审批的动作逐笔确认 |
| 本对话自动确认 | `talkingAutoApproval:true` | `{"enabled":true}` | `talkingApproval:"conversation"` 与当前修订。每条原请求最多自动批准一次口播制作 |
| 本对话全授权 | `talkingAutoApproval:true` 和 `fullAuthorization:true` | `{"enabled":true,"fullAuthorization":true}` | `talkingApproval:"full"` 与当前修订。每个已获工具权限、预检通过且标记为 `one_time` 的原操作独立生成费用审批 |

例如查询会话授权得到 `{"enabled":true,"fullAuthorization":true,"revision":3}` 后，本次明确使用全授权的消息可发送以下正文。示例中的修订仅作演示，实际请求使用服务端返回值。

```json
{
  "clientMessageId": "b62f5681-2d59-4afa-8600-71ae7ca06efa",
  "parts": [{ "type": "text", "text": "请用我的默认角色制作口播，台词是今天来聊一聊咖啡豆。" }],
  "talkingApproval": "full",
  "talkingApprovalRevision": 3
}
```

- 旧会话缺少 `fullAuthorization` 时按关闭处理。开启全授权必须同时开启自动确认。授权范围或启用状态发生变化时修订递增。关闭再打开不会恢复旧消息的授权。旧版 `talkingApproval:"automatic"` 只授权单条消息的一次口播制作，不携带修订。
- `conversation` 和 `full` 必须携带正整数 `talkingApprovalRevision`，其余模式不得携带。自动授权不能与 `jobRefs`、`inputAnswer` 或 `workspaceContext` 同传。原问题的有效结构化回答可沿用原授权，必须匹配原范围和制作设置。取消、换参数或重做不能继承原请求的授权。
- 全授权不包含周期收费、另需确认的普通写操作、手动工作台或桌面工程写入。`create_talking_schedule` 即使在全授权会话也单独确认。关闭全授权后，依赖旧代次的动作不能继续新增消费。供应商已受理部分仍按原任务核对与结算。已独立审批或按旧版单次授权受理的操作遵循原审批范围。详见[原操作与消费复核](agent-integration.md#原操作与消费复核)。
- 普通消息的 `talkingDefaults` 传递本次口播制作设置。外层字段为小驼峰，内部使用 `aspect_ratio`、`speed`、`voice_mode`、`continuity`、`transition_seconds`、`analysis_model_id`、`generation_model_id`、`generation_resolution`、`image_model_id`、`image_resolution`、`image_size`。核心支持 `talkingSegmentPreference` 时可加 `prefer_long_segments`。新消息沿用原稿但更换会影响产物或费用的设置时重新预检，不复用旧卡。当前模式若仍适用，可按新操作独立自动审批。

| 应答 | 客户端处理 |
| --- | --- |
| 400 `invalid_agent_input` | 核对开关组合、授权修订与消息类型 |
| 409 `talking_auto_approval_unavailable` | 服务暂不能核对权限，重新获取能力。原消息结果未知时不要改用新编号重发 |
| 409 `talking_approval_disabled` | 会话授权已变化，保留输入并重新读取会话授权，由用户选择如何发送 |
| 409 `agent_conflict` | 先核对历史消息、同号输入和当前运行，不创建重复操作 |

## 多轨剪辑对话

从普通 AI 对话中，用户明确说“帮我把工程剪一下”“开始剪辑”或“自动剪辑”时，助手使用 `talk.workspace` 的 `editing` 链接并带 `action:"auto_edit"`。桌面客户端会打开当前智能剪辑工程，并自动启动本机整片精剪。没有字幕时先在本机转写，再生成可预览候选，不会因为缺少字幕直接退回操作教程。候选仍需用户在桌面审片面板确认应用和保存。

多轨工作区仅在 `GET /agent/status` 返回 `available:true` 和 `timelineEditing:true` 时发送剪辑要求。首次发送时新建独立对话，原 AI 对话及其草稿不变。桌面通过既有消息接口提交 `clientMessageId`、`parts` 和 `workspaceContext`，不附带口播生成授权、默认参数、附件、任务重做或交互答复。服务端发送之前用核心 `/v1/client-features` 核对能力，暂不可用时返回 409，不会转成普通聊天。

`workspaceContext` 的 `kind` 为 `timeline`，`id` 与本轮消息 UUID 相同。使用变速前 30 帧每秒的 `durationFrames`、`playheadFrame` 和下列临时引用。客户端在本机比对工程修订，不发送文件路径、素材原件、文件摘要或整份工程。

- `clips` 最多 100 项，含 `id`、`assetId`、`track`、`startFrame`、`durationFrames`、`volumeDb` 和 `selected`。
- `assets` 最多 100 项，含 `id`、`kind`、`name` 和 `durationFrames`。图片可用时长按工程总长计算。
- `captions` 最多 100 句，每句最多 500 字，含 `id`、`startFrame`、`endFrame`、`text` 和 `selected`。选中主视频片段时仅含完整落在片段内的台词，其他轨道片段不附台词。勾选台词时只发勾选的句子。

**快照的保存范围。** `timeline@1` 的临时编号用于约束本轮调用。核心将包含素材名和本轮字幕正文的 `workspaceContext` 写入[对话运行记录](../../core-agent/packages/storage/src/index.ts)。换轮后不可引用旧快照执行新动作，原记录不会因此立即删除。自动剪辑 P1 拟单独登记媒体动作及[审片数据清理规则](../docs/智能剪辑/2026-12-14-智能剪辑改造迭代方案.md#审片数据的保存与清理)，现有消息接口不提供该工作流。

仅接受原会话本轮匹配的成功 `propose_edit` 动作卡。卡片表示方案已生成，应用由桌面用户决定。预览使用临时副本，勾选后的动作经确认后合并为一次可撤销的编辑。原工程发生变化时拒绝应用。发送结果未知时沿用同一消息编号及快照，取得运行编号后仅续读原运行。回到普通对话不会自动带入时间线。

### 内置校字幕技能

仅在多轨已授权且 `GET /agent/status` 的 `timelineSkills` 包含 `{"id":"proofread","version":1}` 时，桌面可以在本轮 `workspaceContext` 中添加 `"skill":{"id":"proofread","version":1,"options":{}}`。消息顶层不接受指定 Skill 名。缺少该字段仍按原剪辑助手处理。任务编号、版本或参数无效返回 400，技能未发布或不可用返回 409。每轮沿用同一消息编号及选区核对，不将失败的技能转为聊天。

核心按已发布的口播目录和当轮权限绑定 `timeline-proofread`，客户端只发送临时素材别名、时间信息和范围内的字幕，不传原视频。现有 `propose_edit` 仅能提交本轮允许的校对决定。成功的 `card.proposal` 含 `kind:"timeline-skill"`、原 `contextId`、`skillId:"proofread"`、`version:1` 和 `decisions`，最多 20 项，不允许重复或选区外字幕。

- 每处建议使用 `{"type":"caption","captionId":"s2","text":"校正后的完整句子","reason":"typo"}`，标点修正的 reason 为 `punctuation`。
- 无需修改只允许 `[{"type":"no_change","reason":"no_match"}]`。缺失、冲突、旧版或越权结果不能作为已完成的校对。
- 方案卡不改变工程，桌面保留修改前后对照。选区、工程或账号变化后旧建议不能应用。

### 内置智能加空镜技能

仅在多轨已授权且 `GET /agent/status` 的 `timelineSkills` 包含 `{"id":"broll","version":1}` 时，桌面可以在本轮 `workspaceContext` 中添加 `{"skill":{"id":"broll","version":1,"options":{"maxCount":3}}}`。`maxCount` 只能是 1～5 的整数，客户端首版固定为 3。消息顶层不接受指定 Skill 名。缺少该字段仍按原剪辑助手处理，任务编号、版本或参数无效返回 400，技能未发布或不可用返回 409。

核心按已发布的口播目录和当轮权限绑定 `timeline-broll`。客户端只发送临时素材编号、类型、名称、时长、时间线和范围内台词，不传图片或视频内容。候选只能使用本工程尚未上轨的图片或视频，不能引用音频、主讲素材、缺失素材或选区外台词。每项格式为 `{"type":"overlay","captionId":"s2","assetId":"a3","reason":"匹配依据"}`，最多 `maxCount` 项，每条台词和每个素材最多一次。没有可靠匹配时只返回 `[{"type":"no_change","reason":"no_match"}]`。

桌面收到候选后先按台词区间生成静音空镜轨预览，原声保持不变。用户确认前不修改工程，应用后写入一次可撤销的时间线变更。停止接收、候选过期、工程修订变化或素材失效都不能自动应用或重发请求。

## 流与恢复

对外事件为 `run.started`、`reply.delta`、`reply.reset`、`reply.completed`、`run.failed`，保留正整数 `id`。`reply.completed` 包含完整消息，时间字段与历史一致。旧服务或旧事件可能省略 `createdAt`。`reply.reset` 清除当前临时回复。服务端转发 action.created、action.updated、approval.requested、approval.decided 的公开字段。历史支持 action part 和旧 job 文字摘要，未知类型显示占位。

已支持交互确认的客户端在发送消息时带 `interactiveInput:true`。助手可在 `reply.completed` 和历史中返回 `input_request` 消息段，内含 `request:{id,question,options:[{id,label,description?,input?:{label,placeholder?}}]}`。点击选项通过同一消息入口提交 `inputAnswer:{requestId,optionId,text?}`，只有声明了 `input` 的选项才携带文字。核心核对本会话最新待答问题，历史保留 `inputAnswer`。用户也可以在主输入框发送补充消息，例如回答旧卡片询问的角色名称。补充消息使用普通文字消息协议，不附带新的费用授权。

`after` 在口播服务端转换为上游 `Last-Event-ID`。断流或收到代理发出的 `stream.error` 时页面保留当前回复、运行 ID 与最后一条有效事件序号。「继续接收」先核对同一运行，完成则读取历史，未完成则续接。五分钟上游身份到期同样按此方式重新签发身份并继续读取，不重发消息。回复结束只说明对话这一轮已经完成，异步制作状态另查原动作卡。

切换 Dock 页面保持当前连接；切换会话关闭当前读取，后台运行继续，返回该会话后根据历史末条用户消息的 `runId` 恢复。切换账号或口播 API 地址清空内存消息与草稿并关闭旧连接。浏览器/应用关闭后可从服务端历史重新进入已接收的会话。

未配置返回 503；上游认证失败转换为 503，避免误判为口播退出登录。归属拒绝、资源缺失、会话冲突和限流分别保留 403、404、409、429，错误正文不返回上游凭据、私有地址或诊断。

### 内置删重复和口癖

当服务声明 `cleanup@1` 时，时间线快照可带 `"skill":{"id":"cleanup","version":1,"options":{"removeFillers":true}}`。由核心绑定 `timeline-cleanup`。选区台词和临时编号随消息发送，实录词表、源文件与路径留在桌面。

一次提交至多 20 项。每项 `{"type":"omit","captionId":"s2","quote":"我想","occurrence":1,"reason":"retake"}` 按原句从左到右非重叠计数，序号从 1 开始。理由限重说 `retake`、重复 `repetition` 和开启口癖识别时的 `filler`。不接受重叠、越权、数字和否定词删除。跑题用 `{"type":"flag","captionId":"s3","reason":"tangent"}`，仅提示。无修改沿用单项 `no_change/no_match`。

桌面用本轮本机实录核对连续完整词和时码。整句必须逐字引用、与实录句界相符。词剪失败禁止扩大到整句。一次确认只写入当前已预览的勾选项。

### 内置一键口播精剪

当服务声明 `polish@1` 时，时间线快照可带 `"skill":{"id":"polish","version":1,"options":{"removeFillers":true}}`。由核心绑定 `timeline-polish`。它先按文稿提出重说、无意重复和口癖候选，再由桌面在语义删减后的时间线上复核句间停顿。

语义候选沿用删重复的 `omit`、`flag` 和选区规则。数字、金额、单位、否定、更正、人名、有意重复和待核对时码不能自动删除。停顿切口、帧号、原声和本机媒体证据由桌面处理，核心不能返回时间码或命令。

桌面只有在语义候选和停顿候选均完成本机媒体核验、预览与用户确认后才应用。只有语义删减时，也会渲染原片和候选并完整核对帧数、音频采样和切口画面疑点。核验失败保留原工程，候选过期、工程变化或取消都不会写入。
