# 口播工具接入契约

2026-12-15 核对口播 `696eb6b` 和核心 `821d88f`。核心服务已上线。下文另标明核心基线之后的本地协议清理，部署情况以实际服务为准。下文描述本地源码支持的接口，口播 API 和桌面版本、核心技能来源、应用写入授权、工作流绑定和存量计划版本需按环境逐项核对。

口播集成根地址为 `/api/v1/agent-integration`。核心 Agent 登记 `appId=likeai-talk` 后，使用服务端委托访问口播。桌面使用口播登录会话。两者的路由分别验证自己的身份。

| 当前进度 | 范围 |
| --- | --- |
| 口播源码已实现 | 纯工具清单、执行和查询、异步回调、逐笔消费复核、热点口播 v3 分步执行、交接核对 |
| 按应用配置生效 | 核心 Skill 发布、可写能力、`timeline@1` 工作区、`talking-output@1` 核验、v3 计划开关 |
| 切换前仍需核验 | 旧客户端和存量整轮计划已妥善交接，核心已接管九份 Skill，真实设备、收费与回退经过独立验证 |

## 连接与身份

在核心 Agent 后台「管理中心 → 工具接入」新增 `likeai-talk`，填写核心可访问的口播集成根地址，点击「签发密钥」，复制本次生成的专用主密钥后保存。测试环境同样从对应的核心后台单独签发。在口播管理端「AI 对话连接」填入相同的主密钥和核心服务地址，再回到核心后台刷新清单。两端各自加密保存密钥。核心 API 与 Worker 读取后台保存的配置，新增应用无需修改环境文件或重启服务。服务端按 HKDF-SHA256 派生三个 32 字节子密钥，salt 为 `core-agent`，info 为 `likeai-integration:<purpose>`。

| 用途 | 签发方 | 接收方 |
| --- | --- | --- |
| assertion | 口播 | 核心 API 校验用户断言 |
| delegation | 核心 Agent | 口播校验工具委托 |
| callback | 口播 | 核心 API 校验回调原文 |

核心对口播的委托请求使用 HS256 Bearer JWT。共同字段为 `iss=core-agent`、`aud=likeai-talk`、`iat`、`exp` 和 `jti`，有效期最多 300 秒。用户调用另有 `tid=likeai-talk`、`sub=<口播用户 ID>`、`phase`、`cap` 和 `op`。仅在 `execute` 需要审批的能力时携带与原操作匹配的 `apv`，包括免费的角色应用。服务端再次检查账号、数据归属、资源与所选通道。反向的用户断言见[文字对话](agent-chat.md#用户接口)。

### 应用主密钥轮换

1. 在核心后台编辑应用，保留当前主密钥，点击「签发备用密钥」，复制新主密钥后保存。此时核心仍以旧密钥签委托，同时能验证两把密钥派生的用户断言。
2. 在口播管理端保存新主密钥。新断言和新操作的回调使用新密钥。口播加密保留上一把 **delegation 子密钥**，最多五分钟用于验证核心正在切换的入站委托。两把密钥均须通过相同的应用、身份、阶段、审批与期限校验。重复保存相同主密钥不会延长窗口。
3. 五分钟内将核心的新主密钥设为当前值、旧密钥设为上一把。核心开始用新密钥签委托。待旧实例退出且旧短期断言全部过期，撤下核心的旧断言验签位。口播到期即拒绝上一把委托子密钥。停用连接后显式清除主密钥会同时撤销两把委托验签密钥。
4. 已受理操作仍向原地址重试原签名回调。按发送队列状态保留核心的旧回调专用验签材料，待这些操作结束并确认收讫后再撤下。

## 路由

| 方法与相对路径 | 委托 | 响应 |
| --- | --- | --- |
| GET /capabilities | `phase=manifest`、`cap=*`，无用户、操作和审批 | 版本 1 清单，工具前缀为 `talk` |
| GET /handoff | `phase=handoff`、`cap=handoff`，无用户、租户、操作和审批 | 只读交接计数 |
| POST /invoke | `phase=preview/execute`，`cap/op` 与正文一致，`Idempotency-Key` 等于操作 ID | 同步结果、预检、受理或业务错误 |
| GET /operations/{id} | `phase=query`，`op` 等于路径 ID | 当前进度及可公开的结果 |

查询达人示例由 `talk__lookup_creator` 生成。

```json
{
  "capability": "lookup_creator",
  "phase": "execute",
  "operationId": "op_example",
  "input": { "douyinId": "creator-example" },
  "context": {
    "conversationId": "12345678-1234-4123-8123-123456789012",
    "manifestDigest": "example-digest"
  }
}
```

查到达人时返回 `{"status":"ok","result":{"creatorId":"creator-example","profile_verified":false,"nickname":null,"handle":null,"followerCount":null}}`。业务错误使用 HTTP 200 和 `status=error`，包含 `code`、安全中文 `message` 和可选 `retryable`，缺省为 false。身份无效使用 HTTP 401 和 `delegation_invalid`。副作用结果仍待核对时使用 HTTP 503，调用方以原操作查询。

## 多轨工作区工具

开通助手前先核对[清单来源](#清单与技能来源)、[版本交接](#版本交接与回退)和后台授权。核心按清单中的 `workspace:"timeline"` 隔离工具。应用须绑定 `timeline@1`、授权 `propose_edit` 写入方案卡且当前用户具备完整四项能力，才返回 `timelineEditing:true`。任一项不可用时整组关闭，不混入普通对话。该工作区独立于口播收费生成开关。专用 Skill 名为 `timeline-editing`。快照通过 `context.workspaceContext` 传入，仅服务于该轮工具调用，字段见[剪辑对话](agent-chat.md#多轨剪辑对话)。

| 工具 | 输入与行为 |
| --- | --- |
| `open_workspace` | `workspace:"editing"` 可附带 `action:"auto_edit"`，打开当前智能剪辑工程并启动本机整片精剪。省略 `action` 时只打开工作区 |
| `read_timeline` | 返回片段、播放头、帧率和总帧数 |
| `read_transcript` | 返回本轮可用台词、起止帧和选中状态 |
| `search_assets` | 可选 `query` 按素材名称筛选，不读取媒体原件 |
| `propose_edit` | 同步写入方案卡，保持桌面工程不变，不允许自动执行 |

前三个工具支持从 1 开始的 `from`。按 `nextFrom` 继续读取，单页不超过 20 项和 8192 字节。方案输入 `changes` 是 JSON 数组字符串，返回 `card.proposal` 包含 `kind:"timeline"`、`contextId` 及解析后的 `changes` 数组。每轮最多 20 项，操作类型为删句 `cut(captionId)`、改字幕 `caption(captionId,text)`、片段音量 `volume(clipId,volumeDb)` 和静音空镜 `overlay(captionId,assetId)`。音量是 -60 至 12 的整数分贝值。禁止修改选区外对象或重复同一操作，同一句不能同时删除及修改。操作摘要绑定本次快照，相同操作编号的重放只能获取原回执。通用操作查询只返回摘要。

**协议边界。** 上述四类修改只适用于 `timeline@1` 的方案卡。`cut` 按字幕编号删整句，不能表示句间停顿的源区间。对话费用全授权不授予工程写入、素材上传或导出权限。即时桌面示例 `interval-review@1` 仅用于隔离测试，定时口播 v3 的设备声明也不能替代本轮剪辑授权。

**自动启动边界。** `action:"auto_edit"` 复用桌面已有的本机转写、停顿分析、试剪和审片流程，不等同于短视频平台的高光混剪、转场、调色、配乐或自动导出。现有 `changes` 仍不接收这些新动作，候选应用、保存和导出仍由用户在桌面确认。

## 能力与回执

| 类型 | 能力 |
| --- | --- |
| 普通只读，9 项 | `list_hot_topics`、`get_topic_trend`、`lookup_creator`、`list_my_creators`、`list_characters`、`list_talking_projects`、`get_talking_project`、`list_editing_projects`、`list_schedules` |
| 普通同步写入，5 项 | `subscribe_creator`、`unsubscribe_creator`、`create_character`、`create_character_look`、`open_workspace` |
| 免费预检审批，1 项 | `apply_character_to_project` 单独确认后执行 |
| 剪辑专用，4 项 | `read_timeline`、`read_transcript`、`search_assets`、`propose_edit` |
| 单次收费，2 项 | `create_talking_video`、`analyze_character_materials` 预检通过后返回 `billing:"one_time"`，执行后异步回报 |
| 计划授权，1 项 | `create_talking_schedule` 预检通过后返回 `billing:"recurring"`，计划创建和确认独立于每轮制作 |

每项能力的输入、必填项和长度限制见在线清单。列表默认最多 20 条，口播项目列表最多 10 条。只读模糊匹配不会自动订阅。达人目录的可用 ID 和资料完整度独立返回。查询不到、存在歧义和超出检索范围分别使用 `creator_not_found`、`creator_ambiguous`、`creator_lookup_incomplete`。

### 本机剪辑工程索引

桌面端登录后回填当前账号已保存的工程。首次配对、换绑、恢复在线、同步对话重新启用或心跳间隔达到 45 秒时，重新扫描本机列表。登录与首次上线共用一次同步。正常心跳不重复扫描。手机重新选中已在线的电脑时，选择动作只发生在手机上。收到包含“工程”或“项目”的手机消息时，桌面在派发前补同步，同轮已有同步则复用。同步失败会提示，仍允许继续对话。可在“应用设置 → 远程控制”查看上次结果并重新同步。

保存时使用 `PUT /api/v1/editing/projects/{id}`，批量回填使用 `POST /api/v1/editing/projects/sync`。每项只提交工程 ID、名称、修订摘要、本机更新时间和安装标识。账号来自登录会话。每批最多 500 项，只有完整单批列表带顶层 `device_id`，用于清理同账号同安装已删除的项目。明确的空数组可清空该安装的索引，缺失或为 `null` 的列表会被拒绝。目录不可用、文件不可读、摘要不完整或需分批时，只合并有效记录。

用户在桌面“打开剪辑工程”列表确认删除后，客户端按工程 ID 和修订摘要核对本机文件，移入各工作目录的 `projects/已删除`，保留素材和成片。正在编辑的工程有未保存修改时不能删除。删除后重新读取工程列表并同步，完整单批按原规则更新。如果只能部分读取或需要分批，先用 `DELETE /api/v1/editing/projects/{id}` 和正文 `{device_id}` 移除同账号同安装的指定索引，成功返回 204。此接口不删除本机文件。

`list_editing_projects` 按当前账号和名称关键词 `query` 查询索引，最多返回 20 条，安装标识不返回给模型。工程正文、素材和路径保留在电脑上。查询结果反映上次成功同步的记录，不能证明已打开工程或读取时间线。

### 清单与技能来源

[口播工具注册表](../server/internal/app/agent_manifest.go)绑定工具与实际业务处理函数。关闭 `paid_generation_enabled` 时发布 19 项，开启后增加最后两类共 3 项，合计 22 项。实际可用范围还取决于应用状态、用户权限、停用项、写入授权和工作区绑定。新登记应用默认只开放已启用、同步、免审批的读取。写入、异步或需审批的能力必须另行获准。核心 `821d88f` 对已同步的旧清单保留权限兼容逻辑。后续清理版按[授权名单](../../core-agent/packages/storage/src/integrations.ts)判断，未登记的写入许可与工作区绑定默认为空。切换前逐项核对并显式保存。

口播的 `GET /capabilities` 只返回 `schemaVersion`、`appId`、`toolPrefix` 和 `capabilities`，不依赖请求头选择技能来源。九份技能和总指令由核心发布。新登记应用同步工具后，在「管理中心 → Skill 库」对照并确认核心版。技能绑定不会自动授予写入或剪辑工作区权限。

1. 已接入应用发布版的环境，升级口播前先对照并确认核心版，检查正文、覆盖版、依赖和停用项。未切换就刷新纯清单时，核心可能因原技能缺失而保留原有效版本。
2. 核心管理员读取 `GET /v1/admin/integrations/{appId}/skill-source/{source}`，再向同一路径 `PUT` 提交 `{comparison}`。来源为 `core` 或 `application`，对照变化返回 409。刷新清单与发布 Skill 是两次独立操作。
3. 发布或回退不会恢复已停用能力或覆盖已有后台修改。原始版本若只有工具，回退到该版本后新消息不会加载该核心目录。已受理的任务仍按原版本核对。可回退范围由核心保存的原版本决定。

口播 `53147ea` 曾在未携带 `X-Core-Skill-Source: core` 时返回 `skills` 和 `instructions`。口播 `696eb6b` 起固定提供纯工具清单，后续核心构建移除了协商头。恢复旧技能须核对核心原快照和匹配的口播版本。

刷新遇到重名、无效定义、不兼容的已启用工具、已绑定工作区缺项或核心发布版缺少已启用工具时，核心拒绝切换并保留原有效版本。显式停用在执行前仍生效。内置 Skill 的必需依赖不齐时不可用，可选工具关闭时隐藏对应分支。例如保留项目查询并不代表能创建口播视频。

### 产物核验

启用产物核验工作流前，先升级口播 API 并刷新工具清单。管理员在核心「工具接入」中按应用绑定 `talking-output@1`，原写入授权和全局调度开关仍须有效。未绑定时沿用原流程。已绑定却缺少必要核验能力时，禁止退回到单独调用原写操作。

`get_talking_project` 的输入仍为 `projectId`。核心按原制作操作号与项目回读证据比对。当前选中的片段均可用且属于本人的同一原制作批次时，详情可返回 `productionOperationId`。核对项目和成功片段数，完整成片还须核对 `compositionId` 和 `assetId`，`compose:false` 不要求这两项。原批次、当前方案、片段版本或素材不匹配时只保留可确认的证据。成功回执和产物可以先后到达，只有两者齐备且一致才完成该步。核验只读取业务记录，不读取桌面文件、不补做片段或拼接。

### 原操作与消费复核

创建形象时，`create_character_look` 使用同一用户的画像资产，可新建角色或给已有角色新增造型。`analyze_character_materials` 在确认模型、素材和费用后调用现有角色资料分析队列，通过原动作卡返回结果。应用到项目时，`apply_character_to_project` 先锁定项目修订号和角色、造型版本，用户批准后在原项目保存快照。

写操作绑定应用、租户、用户、会话、能力、清单版本和输入摘要。涉及制作设置时同时核对冻结的 `context.talkingDefaults`。同一操作号和相同输入只返回原回执。更换参数、会话或已绑定的清单版本时拒绝沿用原操作。旧记录未保存清单版本时仍可按原归属查询。达人订阅响应丢失后只查原目标，无法核实时不自动重复提交。

1. 口播以 `phase=preview` 固定适用的分析、视频和分镜生图模型、角色与造型版本、素材、制作参数及计费身份，默认 24 小时有效。业务预检成功且属于收费能力时才声明 `billing`。按[会话授权与计费范围](agent-chat.md#会话授权与计费范围)决定交互方式，每笔审批均有独立记录。免费审批、周期收费和重做不继承全授权。
2. 执行时由核心用原 `operationId` 和审批 ID 发起委托。口播在新建付费业务前向核心发送 `POST /v1/actions/execution-check`，正文为 `{operationId,approvalId,capability,conversationId}`。成功回执含 `{authorized:true,operationId,approvalId,manifestDigest}`。核心核对原身份、审批、输入摘要、能力、有效全授权代次和工作流。无法核实则不新增消费。
3. 受理父任务后，每次将收费子任务交给供应商前仍要[复核原授权和暂停状态](../server/internal/app/agent_spending.go)。已排队但未提交的分镜、配音、片段不能越过停费设置。已受理的继续按原供应商任务号查回和结算，结果不明时仅核对原操作。核对旧回执不触发新审批或新制作。

未开放收费工具时，新调用可返回 `capability_unavailable`。暂停新增消费时可返回 `spending_paused`，原授权无法复核可返回 `execution_denied`，预检输入变化可返回 `preview_stale`。这些属于 `status:"error"` 的业务结果。写入响应不明确或收到 HTTP 503 `operation_unconfirmed` 时查原操作，`not_found` 也不足以证明上次未执行。

`create_talking_video` 接受完整 `script`，并可选择角色库角色（`characterId`、可选 `lookId`）或项目照片（`imageAssetId`、可选 `voiceAssetId`）。两者均省略时使用本人角色列表中首个形象与音色可用的角色，排序与新建口播一致，置顶优先。照片路径默认复用预设样音作为参考，也可指定本人 2～15 秒录音。用户确认保存新角色时，`saveCharacterName` 随口播预检展示，并在批准制作后保存。可选 `analysisModelId`、`videoModelId` 分别选择分析和视频模型。受理结果的 `externalJobId` 指向原 `talking-auto` 父任务，项目链接另带 `projectId`。

新预检默认制作成片，一次确认覆盖自动分段、生成和采用片段、拼接和保存成片。使用 `storyboard` 时，预检同时展示分镜生图模型、计费来源与预计图片张数（预计片段数加一），按实际用量结算。完整成片的确认授权采用本批次全部成功的分镜图，然后继续生成视频。分镜图有失败或结果待核对时保留原任务及成功图，等待在原项目处理。`compose:false` 只生成片段，分镜仍按项目提示确认。已保存的旧预检仍按其原授权范围执行。项目详情的 `automatic_production` 提供当前 Agent 完整批次的实际阶段与状态，可带同一批次的成片 ID。

完整成片使用对话制片专属的 `agent_compose` 路径，预检要求口播媒体服务可用。工作台手动与自动成片、热点定时口播继续由桌面本机拼接。保持 `LIKEAI_ENABLE_TALKING_SERVER_COMPOSE` 关闭，保留已受理任务的原查询和收尾路径。

## 回调与查询

受理时保存恒定的核心回调地址和加密密钥引用。口播在业务状态提交时写入发件箱，POST 到 `/v1/integration-callbacks/likeai-talk`。请求头 `X-Core-Signature` 为 callback 子密钥对原始 JSON 正文的 HMAC-SHA256，使用无填充 base64url。

```json
{
  "eventId": "evt_example",
  "operationId": "op_example",
  "sequence": 1,
  "occurredAt": "2026-12-02T12:00:00Z",
  "status": "running",
  "progress": "已受理，正在分析文案"
}
```

同一操作按序发送。核心按应用和事件号去重，复用事件号更换操作或业务结果时返回 HTTP 409。进度回调先到时，后到的受理回执只补作业号。失败重试沿用原始事件 ID、序号和正文。经过 30 秒、2 分钟后重试间隔为 10 分钟，超过 24 小时标为待核对。查询根据本次父任务返回 `running/succeeded/failed/cancelled`。无已执行记录、已清理或跨归属查询返回 `not_found`。查询本身不会再次批准或创建生成任务。

分镜阶段按原批次回报取景准备、已生成张数、待确认或原图片任务待核对。片段生成与拼接继续回报同一批次的实际进度与结果。

## 定时计划与设备执行

热点口播 `hot_topics_talking` 由核心按已确认版本逐步决定选题、写稿、制作和拼接。只读热榜 `hot_topics_daily` 沿用核心 Worker 执行，无需口播桌面领取。

### 预览、确认和恢复

以下相对路径以口播 `/api/v1/agent` 为前缀，使用已登录账号。核心对应路径以 `/v1` 为前缀。原用户通过 `GET /schedules`、`GET /schedules/{id}`、`GET /schedules/{id}/executions` 和 `GET /schedules/{id}/executions/{executionId}` 查询计划和历史轮次。

| 方法与相对路径 | 正文与行为 |
| --- | --- |
| `POST /schedules/preview` | 提交草稿，核对可用性和费用范围，不启动制作 |
| `POST /schedules` | 提交草稿，客户端为同一创建请求保留同一个 `Idempotency-Key`。代理在请求未提供时生成的键不能跨请求找回 |
| `PUT /schedules/{id}` | `{expectedRevision,draft}`。编辑生成新版本，需重新确认。旧计划不得在未获确认时切换到新版 |
| `POST /schedules/{id}/confirm` | `{expectedRevision,summary,authorization:{mode:"plan_budget",note?}}` 用于热点口播确认。按已保存修订核对。重复确认同版同内容时返回当前计划视图与该版冻结草稿，不重新授权或重算触发时间 |
| `POST /schedules/{id}/pause`、`/resume`、`/end` | 各动作提交 `{expectedRevision}`。确认不能恢复已暂停计划，须由本人明确恢复。已结束计划拒绝再次确认 |

- 任务页预览、新建和修改热点口播要求 `workflowVersion:3` 且新建开关开启。口播按真实角色、造型和模型核对原用户，补入 `characterVersion`、`bindingDigest`、`billingSource`。冻结榜单、数量、时长、画幅、模型和 `talkingDefaults`。领取时使用原确认版本，禁止按当前设备偏好重算。核对不通过时返回 409 `authorization_required`，旧版本或未开放时返回 409 `unsupported_schedule_version`。
- 对话 `create_talking_schedule` 使用 `billing:"recurring"`，须单独确认。预检失败可返回 `invalid_schedule`，旧卡执行时版本或绑定不一致返回 `preview_stale`。口播服务按原操作号向核心创建草稿并确认。首次响应丢失时通过核心 `GET /v1/schedules/by-operation/{operationId}` 核对，不自动确认不匹配或仍未确认的草稿。

### 设备领取和单步回执

对话和任务页新建或修改热点口播只使用 v3。管理员在「AI 对话连接」中管理 `stepped_schedules_enabled`，默认关闭。桌面通过 `GET /api/v1/agent/schedule-runs/protocol` 读取 `protocolVersion` 和 `newPlansEnabled`。未开放时不回退整轮执行，已确认的分步计划仍能领取。周期扣费必须单独确认。

桌面只申请 v3 分步轮次。口播按当前用户、登录会话和安装号派生设备身份，核心通过应用断言中的 `scheduleDevice` 核对设备与能力。分步轮次只使用 `/next`、`/receipts` 和 `/lease?protocolVersion=3`。写稿和制作携带 `schedule_lease.protocolVersion=3`，收费前口播按原计划、修订、租约和操作号调用核心 `/v1/schedule-runs/{executionId}/execution-check`。定时成片仍由原设备本机拼接，`inspect` 只核对现有队列和已登记文件。

以下路径以口播 `/api/v1/agent/schedule-runs` 为前缀。口播服务端对 v3 请求替换转发的 `runnerId`。换号或重新登录不能续用旧租约。

| 方法与相对路径 | 请求 | 结果 |
| --- | --- | --- |
| `POST /claim?recoverAccepted=1` | `{runnerId,protocolVersion:3,capabilities}` | `{run}`，无可领任务时 `run` 为 `null`。声明支持接回原操作不授予新的消费权 |
| `POST /{executionId}/lease?protocolVersion=3` | `{runnerId,leaseGeneration}` | `{leaseUntil}`。仅在有效执行租约内续租 |
| `POST /{executionId}/next` | `{runnerId,leaseGeneration,planRevision}` | `{command}`。有指令时包含 `operationId`、`inputDigest`、`stepKey`、`itemKey`、`mode` 和 `input` |
| `POST /{executionId}/receipts` | `{runnerId,leaseGeneration,planRevision,operationId,inputDigest,result}` | 204。只回报原操作结果，核心核验并确定后续步骤 |

`capabilities` 必须完整声明 `inspiration_topics`、`talking_draft`、`scheduled_production`、`local_composition` 和 `finished_output`。旧版领取、设备声明不完整或续租未指定 v3 时返回 400 `unsupported_schedule_protocol`。操作号与输入摘要必须匹配已下发指令。

| `stepKey` | 设备执行与验收 |
| --- | --- |
| `topics` | 读取 `/inspiration-topics`，传 `board`、`limit=20`、`sort=hot_value`、`order=desc`。回传 `{kind:"topics",board,items}`。核心按已选记录去重。四个榜单为 `hot`、`society`、`entertainment`、`challenge`，不能用对话 `list_hot_topics` 的分类或升温筛选替换 |
| `draft` | 通过 `POST /library/ai` 提交 `kind:"talking-draft"`，按原操作请求核对。核心核实作业与正文摘要 |
| `video` | 按原稿核对作业和 `textDigest`，用 `POST /talking/scheduled-productions` 提交定时制作。核心核对项目、批次、修订与选用版本 |
| `compose` | 原设备完成本机拼接、文件核验和成片登记。回传 `kind:"composed"`、`jobId`、`projectId`、`batchKey`、`revision`、`fileVerified:true`、`localReference` 与 `finishedOutputId`，核心核对已登记产物 |

上表的业务路径相对于口播 `/api/v1`。写稿和定时制作按原操作号提交，附 `schedule_lease:{runnerId,leaseGeneration,planRevision,protocolVersion:3}`。口播向核心核权时，设备版本由签名断言传递，核权正文为 `{runnerId,leaseGeneration,planRevision,stepKey,itemKey,operationId}`。已确认计划、角色、计费来源、有效租约、能力和停派状态均须允许。付费动作后设备回报 `{kind:"check"}`，由核心查回原作业，设备不能直接指定付款作业或宣布步骤成功。

### 定时口播的原操作查询

停派后可接回原设备已受理的操作，`recoveryOnly:true` 不得再启动新收费。若另有 `reconciliationOnly:true` 与 `reconcileUntil`，原执行租约已结束。设备只可在补证期限内获取 `compose` 的 `inspect` 指令并核对原队列和已有文件，不续租、不启动拼接、不提交整轮结论。未取得证据时保留待核对状态。

核心使用 `phase=query`、`cap=create_talking_schedule` 委托访问 `GET /operations/{id}`。写稿操作号为 `schedule-{executionId}-topic_{n}-draft`，制作操作号为 `schedule-{executionId}-topic_{n}`。查询只读本人的原操作，首次响应丢失时无需先提供作业号。没有唯一匹配的受理记录或缺少租约凭据时返回 `not_found`，不得重发创建请求。桌面原有 `/talking/scheduled-operations/{operation}` 仍可续查历史作业。

`result` 包含 `operationId`、`kind`、`jobId`、`batchKey`、`planRevision`、`leaseGeneration`、`runnerDigest` 和 `bindingDigest`。`runnerDigest` 是设备标识 SHA-256 十六进制摘要的前 32 位。写稿的 `batchKey` 等于操作号，成功时另带去除首尾空白后的正文 SHA-256 摘要 `textDigest`。制作的 `batchKey` 为制作操作号加 `/auto`，另带 `projectId`。原批次的选用片段和素材就绪后返回工程 `revision` 和最近 20 条有效本机登记 `outputs`。每项只含 `localReference` 和 `finishedOutputId`。只有设备核验文件且核心按同一项目、批次、修订和本机引用核对登记后才算成片成功。

### 版本交接与回退

口播 `53147ea` 曾允许整轮和分步并存，对话创建 v2，任务页可选 v3。口播 `696eb6b` 起移除了整轮领取与 `/steps`、`/complete` 代理，桌面只走 v3。核心 `821d88f` 仍有整轮接口，后续清理版只接受 v3，`recoverAccepted=1` 也只核对已受理的 v3 操作。关闭创建开关不暂停现有 v3 计划。要停止派发，使用计划暂停、结束或核心全局调度控制。暂停新增制作费用另用[消费开关](agent-chat.md#能力开关)。

升级前先核对未来、周期、暂停、待确认及在途计划。旧计划由本人在任务页编辑为 v3 并重新确认，已入队的轮次不会跟随改版。旧客户端、旧轮次和待核对记录仍依赖原路径时，先保留匹配版本处理存量，不把失去执行权的旧请求重新交给新设备。恢复旧版也不得恢复已撤销的授权。

**按发行包核对。** 即使本次只发布[剪辑 P0 修复](../docs/智能剪辑/2026-12-14-智能剪辑改造迭代方案.md#p0-发版条件)，也要对照核心 API、Worker、口播 API 和桌面协议。只向已交接或确认无旧依赖的设备推送仅支持 v3 的安装包。旧版本仍在处理时，应保留能查询和回报原操作的配套服务，单独保留旧安装包不足以完成交接。

### 存量交接核对

核心管理员在「工具接入 → 交接核对」按应用读取 `GET /v1/admin/integrations/{appId}/handoff`。核心用独立的应用级委托 `phase=handoff`、`cap=handoff` 读取口播 `GET /api/v1/agent-integration/handoff`。委托不带用户、租户、审批或操作号。口播管理员可直接读取 `GET /api/v1/admin/agent/handoff`。两个口播入口都只返回原操作、回调、消息引用和定时业务记录的计数。

口播没有全部安装设备的版本清单，`client_coverage=unknown` 表示仍须核对实际支持范围。接口不可用、旧版计划未交接、待核对操作或回调未收讫时，保留原操作的只读查询和回执。核对不会接管计划、发送回调、清理数据或触发消费。

核心汇总 `blockers` 与 `manualChecks`。阻塞项清零后也要分别核对客户端覆盖、回退演练、独立工作台和真实设备验收。
