# 角色、造型、场景与文件资产

## 个人角色置顶与新建口播默认角色

`PUT /api/v1/library/characters/{id}/pin` 接收必填布尔值 `{"pinned":true}`，取消置顶传 `false`，返回 `character_id/pinned`。仅本人未删除的角色可操作；不可见对象返回 404，缺失或非法值返回 400，存储不可用返回 503。重复设置同一状态不改变置顶时间。

角色列表额外返回 `pinned`，置顶时含 `pinned_at`。先按搜索与归属过滤，再按置顶时间倒序、资料更新时间倒序及 ID 升序排序，最后分页；无分页调用沿用同一顺序。置顶状态独立保存于当前服务端存储，不改变角色内容版本、资料更新时间、共享资料或项目快照；删除角色时同时移除置顶状态。

客户端「我的角色」卡片通过右键菜单或键盘菜单键置顶／取消置顶。新建口播在角色列表首次可用时默认选择首项，并提供「更换」；已保存项目、已有选择和用户手动清空不会被后续刷新覆盖。默认选角不触发项目保存、音色制作或模型调用。角色选择弹窗暂不提供高级制作设置，既有项目参数继续保留。

## 2026-11-14 对象图片历史与文件归属

角色、造型、场景列表支持 `page/page_size/q`，返回 `items/page/page_size/total/pages`；不传分页保留旧调用兼容。角色和场景逻辑删除，已有项目、任务、审核及共享快照保持。新项目不能选择已删除对象；旧项目更新其他设置时可继续使用原冻结资料。

- `GET /api/v1/library/{characters|looks|scenes}/{id}/images`：对象私有图片历史，倒序分页；响应 `version/current_asset_id/record/history`。
- 同路径 `POST {version,asset_id}` 添加自己的已上传图片；`POST .../images/{candidate}/select {version}` 切换当前；`DELETE .../images/{candidate} {version}` 删除历史。删除当前图片清空当前选用，不猜测替代项。生成结果写入对应对象历史；版本已变化时不自动改选。
- `DELETE /library/{characters|looks|scenes}/{id} {version}`：逻辑删除。角色删除隐藏其造型；不物理删除既有快照引用。
- `POST /library/{characters|looks}/{id}/file {version,slot,asset_id}`：角色 `training_video`，造型 `close/medium/wide_image/video` 单槽替换，空ID移除。景别参考归造型；旧角色级参考仅供旧项目快照兼容，新快照不跨造型借用。
- 上传可标记 `purpose=library-upload`；`DELETE /library/uploads/{id}` 仅释放本人的此类上传，且必须无任何持久项目/任务/共享/派生来源引用。用户原文件不变；未删除的任务仍引用时保留，不作无依据的全库清理。
- `GET /voice/library?page=1&page_size=8&q=...` 为本人自定义音色分页；`PUT /voice/library/{id} {name,version}` 改名；`DELETE` 同版本体逻辑删除。已使用的角色/任务保留原快照。录音页直接上传或替换，无文件总库选择。
- 管理模型保存即启用；`DELETE /admin/models/{id}` 退役配置，已有任务配置保持。功能 `general` 包含角色和场景等通用制作，兼容旧 `characters` 标记。停用的旧预设不在已配置卡片中展示。

## 2026-11-12 火山语音与三种角色参考

豆包语音改为服务端直连火山新版 API；本节覆盖下方“等待 UStori 音频”的旧状态。仅服务端部署配置读取 `LIKEAI_VOLC_VOICE_API_KEY`，不回显、不由客户端保存；UStori 的个人 Key 不参与火山语音请求，也不作失败回退。

`Character.studio.voice.references` 分别保存 `uploaded/builtin/cloned` 三份参考，每份含 `asset_id/source_asset_id/demo_asset_id/speaker_id/model_id/status/revision` 的必要字段。`voice.source` 标识当前选中项，原有 `clean_asset_id/speaker_id/origin` 等字段为当前选中项的兼容投影。上传、内置和自定义相互保留；制作结果不自动改选其他方式。角色可随时选择已就绪项，新项目只消费该项，不能在项目中另换非当前音色；已有项目/任务继续冻结提交时快照，主动采用最新角色资料才更新。

- `GET /voice/catalog`：登录用户读取已导入且兼容 TTS 2.0 的目录，支持 `q` 搜索；当前 473 项。目录来自一次性官方公开文档快照，其他版本仍保留在数据库原快照中，不自动同步、不探测授权、不伪造头像/试听地址。
- `GET /voice/capabilities`：返回配置就绪状态，不代表已验证真实平台授权。
- `POST /library/characters/{id}/voice/reference`：`revision/source/asset_id?`。上传项可保存本人的有效音频；其他项须已生成参考音频。选择只更新当前项，不触发模型。
- `POST /voice/jobs`：需 Idempotency-Key，`operation:clone|tts|asr`。角色执行携带 `character_id/revision`；内置短参考为 `purpose:reference/reference_source:builtin/voice_type/text`，自定义短参考为 `reference_source:cloned`。正文 TTS 携带已保存的 `project_id/project_revision/segment_id/purpose:speech`，服务端读取项目冻结音色与正文；ASR 使用本人的 `asset_id`。
- `POST /voice/jobs/{id}/reconcile`：只查已知复刻音色/ASR 任务，或归档已完整接收的 TTS 文件；TTS 无历史查询且结果未知时不可重发。复刻训练样音获取失败可再次查询，不重新训练。

复刻使用后付费自定义音色 V3；视频/音频准备最多前25秒的24kHz单声道样本，原素材保留。查询只采用2.0对应的训练样音，下载归档后保存为自定义参考；不自动发起正式 TTS。用户另行正式合成时才涉及后付费音色转正。内置参考使用 `seed-tts-2.0`，复刻 TTS 使用 `seed-icl-2.0`；分别解码音频分块，确认结束标识后归档，不把部分响应视为成功。ASR 使用 `volc.seedasr.auc` 的标准版 submit/query，提交音频副本的签名地址，保留平台实际返回的 task_id、logid 和毫秒换算的句级时间；结果未知保留原输入供核对。没有 mock 或跨供应商回退。

语料可保存 `asr_job_id`，须为本人、同来源文件且已完成的识别任务；完整转写与句级时间仍存于该任务结果。复制共享角色时清除私人任务关联，三份参考文件分别建立独立身份。正文 TTS 继续可选；选中上传参考时可直接驱动视频模型，不暗中克隆来合成正文。

## 2026-11-12 共享角色发布与审核

### 管理列表与上下架

客户端“管理 → 共享角色管理”分为角色列表和审核记录。角色列表包含内置案例、已上架及已下架角色；审核记录保留待审、通过和不通过的提交，不以审核记录代替已发布角色目录。共享角色卡片点击打开详情弹窗，资料区独立滚动，标题和操作栏固定。

- `GET /api/v1/admin/shared-characters`：仅管理员，返回全部共享角色摘要，包括 `hidden`、内容 `version`、`publication_revision`。普通公共列表只返回未下架角色。
- `PUT /api/v1/admin/shared-characters/{id}/publication`：仅管理员；请求 `{ "hidden": true, "version": 1, "publication_revision": 0 }` 下架，`hidden:false` 上架。必须携带当前内容版本及上下架修订，冲突返回 409；缺失状态返回 400。状态变化递增上下架修订，记录操作管理员和时间，不增加内容版本或伪造内容更新历史。
- `hidden` 缺省为 false，已有记录和“孟总”默认仍上架；启动不覆盖已保存的下架状态。下架不物理删除资料。
- 下架后普通登录用户不能新读取该共享详情、共享资产或复制角色。管理员仍可检查详情和素材；角色需上架后才能新复制。先前已成功复制的同键请求仍可返回该用户自己的已有副本，不创建新副本。
- 原作者资料、用户已复制的角色/素材及项目快照不受下架影响。已经签发的媒体链接不因此保证即时撤销，仍遵循既有有效期和下载鉴权规则。
- 对下架角色的内容更新审核通过后，增加内容版本但仍保持下架；重新上架必须由管理员显式操作。恢复旧版本 API 时不能忽略此字段，否则会错误公开已下架角色。

共享角色是独立快照，不是个人角色的公开标志。登录用户读取 `GET /library/shared`、`GET /library/shared/{id}`；列表只含已发布摘要，详情提供当前角色、造型、语料及版本记录。内置“孟总”采用同一结构，初始资料来自参考源码，未配套真实媒体，不标记形象/音色已就绪。

`POST /library/shared/{id}/copy` 携带当前 `version`、Idempotency-Key，创建当前账号独立且可编辑的角色/造型/语料和文件记录，记录 `shared_source_id/shared_source_version`。现有口播选择器直接使用该个人副本，保存和创作无需审核。共享更新不会自动改变个人副本或已有项目。

`POST /library/shared-submissions` 携带 `character_id/revision/contributor/description`；更新另带 `shared_id/base_version`。作者署名必填（最多60字），描述可选（最多1000字）。服务端校验所有权与当前版本，冻结已保存资料（总量最多2 MiB）及独立文件引用。重复同键同正文复用，改正文返回409；用户通过 `GET /library/shared-submissions` 查看自己的提交。

携带 `page` 和可选的 `page_size` 时，`GET /library/shared-submissions` 返回 `items/page/page_size/total/pages`，按提交时间从新到旧排列，同一时间按提交 ID 排序。省略 `page` 时沿用 `items` 响应。

客户端内管理员使用 `GET /admin/shared-submissions` 及 `POST /admin/shared-submissions/{id}/review`（`approve/note`）。仅 pending 可审核；通过时再次比较发布版本并原子发布。冲突返回409，不覆盖新版本；管理员可拒绝后让提交者采用新版重新修改。拒绝不增加公共版本号。原作者保持不变，记录贡献者、发布时间、自动递增版本和可选描述，前台不展示差异，服务端保留审核快照与审核人。

参考文件使用不可变上传文件本体和独立所有权记录，不依赖作者之后的角色记录；不复制临时媒体、平台上传句柄或私有诊断。共享文件可由登录用户读取，审核文件仅提交者和管理员读取；普通用户不能读取他人的待审资料。后续若增加文件物理删除，必须检查所有快照和副本引用，不能删除仍被引用的本体。

审核通过仅推进提交者个人角色的 `shared_source_id/shared_source_version`，不覆盖其内容；首次发布者也能沿此关联继续提交更新。版本记录的 `contributor_id` 来自已认证提交账号，客户端署名不能改变真实关联，原作者 ID 不变。角色语料中的已选档案、正文及关联媒体保持副本身份；旧项目不静默跟随公共新版本。

## 2026-11-12 口播音色与配图输入

`POST /library/ai` 的 `talking-draft` 新增可选 `tone: original|plain`，省略按 original（保留角色原语料表达）；plain 为本次去说教选择，不改角色。服务端将近30天内该账号同角色已完成稿件（最多8篇、每篇最多1000字摘要）冻结为去重参考，不当新事实来源；角色提炼依据最新有效语料日期计算相对风格权重，无日期不伪造。

`inspiration_image_ids` 可选，最多6张，须来自本次已确认来源快照。按选择顺序校验图片 ID/摘要/类型/大小并在执行时解析存储地址，作为模型的实际图片输入；需模型 image 能力。任务仅保存 ID 和原来源，URL 不持久化，不接受客户端任意 URL。缺图、来源变化或模型不支持图片会明确停止本次请求，不静默换图；用户可取消配图继续纯文本创作。

`Character.studio.voice.clean_asset_id` 关联已自行整理的音色参考，原录音 `reference_asset_id` 独立保留，不把上传视为已训练。`Production.voice_mode` 支持 reference（新项目默认，优先 clean）、origin（原录音）、tts（本段正文语音）；audio_policy=model 保留模型原音，replace 使用本段正文录音。reference/origin 有有效音色参考时不要求 `speech_asset_id`；tts 或 replace 必须有本段正文语音。目标视频时长须为模型范围内整数秒，正文音频仍按实测时长组织；默认分析建议4～15秒分段。旧项目保持已保存模式，不自动切换。

豆包复刻、短音色样本制作、正文 TTS 和 ASR 继续等待正式 UStori 协议，没有新增假接口。可选换轨只估算整体起点，保留安全裁切约束，不承诺逐字口型。没有正文音频时不执行音频节奏匹配。

## 2026-11-11 灵感来源与成片联动

`POST /talking/projects` 可选 `inspiration_id`。服务端从共享灵感库读取正式文章，保存不可变 `project.inspiration`（文章/来源 ID、内容摘要、正文/Markdown、标题、作者、来源 URL、采集/发表时间和配图 ID/顺序/摘要/类型），不接受客户端伪造快照，不保存 TOS 对象键或临时签名地址。项目的角色、文案和灵感来源彼此独立，角色库仍为人物资料来源。旧项目没有此字段仍可用。

`POST /library/ai` 的 `talking-draft` 任务可选 `inspiration_id`，服务端读取并将完整来源快照保存到任务 Payload；已有项目优先采用项目冻结的来源，拒绝另换文章。模型输入使用当前选择的改写正文与来源信息，完整原文继续留在任务/项目。原文超过一万字时要求用户选择正文片段，不截断或丢弃来源。未保存新草稿在首次生成文案任务或保存项目时才持久保存来源；打开入口不创建收费请求。

后续分段、视频及服务端拼接任务用 `source_inspiration` 记录文章 ID/内容摘要及原来源 ID，通过项目读取冻结正文与图文清单。配图保留来源引用，界面按需获取可用地址；缺图不阻止文字创作，不自动用作角色形象或自动上传给模型。

口播本地成片可从本次应用生成记录直接导入；服务端成片经已登录的 `/assets/{id}/content` 下载、SHA-256 核对并复制到统一工作目录。不会打开文件选择器，不自动执行剪辑 AI。智能剪辑已有未保存内容时先确认，导入建立新工程并携带口播文案；已选的视频模板可保留选择但使用新参数草稿，未选模板时先选模板。旧工程文件及原始成片保留。下载/媒体信息检查后临时文件清理，凭据只通过独立 Node 进程 stdin 传递，不保存进工程或命令行。

角色是用户级资源，不属于口播项目。核心字段沿用荔壳语义：`Character.base_image_asset_id / default_look_id / voice_asset_id / trait`；造型含 `character_id`、当前修订、候选历史、有效候选及 `active_asset_id`；场景含 `asset_id`。文件资产与上述业务实体的 ID 不混用。

新增 `/api/v1/library/{characters,looks,scenes,corpus}`：登录用户 GET 自己的记录，POST 新建（需 Idempotency-Key），PUT `/{id}` 局部更新（需当前 version）。同键同正文复用，改正文返回 409；跨账号查改不可见。新增资料尚无图片时为 draft，已关联图片为 ready；后者只表示资料可用，不代表生成效果验证通过。

`Character.studio` 是口播扩展，包含人物资料、项目默认文字/视觉风格、景别参考、独立声音绑定及四类语料档案。录音文件 ID 与平台 speaker_id 含义不同。豆包音频未发布，复刻/TTS/ASR 不可调用，不将人工填写 ID 视为训练成功。

`/library/characters/{id}/profiles` 返回档案版本；`POST .../profiles/restore` 传 version、profile_id，创建一个新版本，保留旧记录。

`/assets` 继续使用已有上传、下载和鉴权。增加 media_type、source_type、content_type、size_bytes、duration_ms、checksum、status、version 等文件字段，保留 kind、size、duration（秒）、sha256、owner_id 供旧客户端使用。历史文件不改变 ID、内容或存储位置。角色/造型/场景不再作为文件 kind 新建。

口播快照显式 `source: library` 才将 character_id/look_id/scene_id 解析为实体；冻结 `library` 资料与实际文件快照。省略 source 的历史项目继续按原文件 ID 语义读取，不能自动推断或偷换。更新项目资料需显式保存，已有版本保留，变更后重新判断生成有效性。

本项目仍使用独立数据库的既有原子状态记录机制，新增有类型的逻辑记录桶；没有连接荔壳业务库，也不声称 MongoDB 集合布局、账号和生产数据已互通。未来同步需要单独的账号/ID 映射与迁移流程。

## 制作扩展与接口

`POST /library/corpus/parse`：multipart `file`，支持 TXT/Markdown/SRT/DOCX、最大 5 MiB；UTF-8 或带 BOM 的 UTF-16，正文最多五万字。只解析用户提交的本地副本，不访问来源 URL、不调用 ASR；临时文件请求结束即清理。返回 `title/raw_text/cleaned_text`，由客户端编辑后保存语料。原文和整理稿分别保存。

`POST /library/media/prepare`：`{asset_id,operation:audio|frame,seconds}`，从自己的持久音视频抽取最多 300 秒参考录音，或按真实时间抽帧。产物为独立文件资产，源文件不修改；这是媒体处理，不是声音训练或声音合成。

`POST /library/ai` 需要 Idempotency-Key：kind 为 `talking-profile`（指定 character_id/revision、model_id、corpus_ids）、`talking-draft`（operation 为 derive/write/rewrite，topic/input_text/outline/style/style_source/duration_seconds）、`talking-image`（operation 为 portrait/look/scene，target_id、prompt、aspect_ratio）或 `talking-broll`（prompt、reference_asset_id 可选、duration_seconds、aspect_ratio）。文字模型声明 text；图片声明 image_generation；人物视频/空镜声明 talking_generation 并配置有效 min_seconds/max_seconds/resolution。模型共用服务端项目 ID/凭据。

文案/空镜可以携带 project_id/project_revision，此时采用该项目冻结的角色资料；不静默读取角色库新版本。同一角色同类任务未结束或待核对时不接受重复创建。提炼成功只在角色版本未变化时写入新档案版本，事实仍是候选；冲突保留结果，不覆盖手工编辑。图片同样检查目标资料版本，冲突时文件仍保留，需人工关联。

`POST /library/jobs/{id}/reconcile` 只查询已保存的平台图片/空镜任务 ID；没有编号时不重发。管理员可在原管理请求核对入口记载明确失败/未受理的依据，解除待核对状态，不调用模型。请求/任务编号保存在 Job.platform_requests，不能以本地 ID 冒充。

口播 `source:library` 快照输入可携带 character_version/look_version/scene_version，过期返回 409；库更新后需显式采用最新资料。Production 记录 voice_mode、speed、tone_fidelity、continuity、audio_policy、transition_seconds。语速和还原模式是待 TTS 接入的设定；当前自行准备的录音不做伪装的 TTS 控制。

分段保存可选 speech_asset_id 及 Performance（情绪、强度、语速标注、重音、停顿、神态、动作、视线、景别）。数值未提供保持缺省，不用零冒充未标注。关联正文音频时必须有实测时长，视频目标秒数为至少 4 秒的向上取整并留 0.2 秒余量；未关联时使用设置的整数目标秒数。超过所选模型范围需拆段，不裁掉正文继续提交。声音参考与正文语音分别映射参考数组；不混用首尾帧字段。此前的文件快照、取消排队、SHA 校验、选版本与本地/服务端合成协议保留。

CompositionTask 与 talking-concat 本地任务新增可选 transition_seconds（0～2 秒，0 硬切）；未提供保留旧硬切行为，新角色项目默认 0.3 秒叠化。叠化按真实片段时长处理、最多六输入一组，最终时长重新读取；不把目标/叠化前时间写成成片时长。新任务每个视频版本与 Job 在同一存储事务登记，避免排队版本没有执行记录。

任务用的补静音、静音视频及尾帧为内部临时引用，不出现在文件素材库、不允许关联为角色或正文语音；明确终态后清理，待核对状态保留。原始素材、角色参考、生成版本和成片是持久文件，不能当缓存删除。

## 2026-11-13 可选正文TTS与快捷音色切换

口播项目的 `production.voice_mode=reference` 为默认短参考方案；选择“口播音频生成方案 TTS”设置为 `tts`。TTS仅允许当前项目已冻结、可用的火山内置或自定义音色，不能拿上传录音当作平台speaker。`production.voice_source` 可选uploaded/builtin/cloned，从角色已保存参考中为本项目选择，不改变角色库默认选择；通过现有snapshot接口保存并保留版本校验。没有制作的音色回角色库准备。

分析接口在入队前校验：参考方案为当前账号2～15秒音频；TTS方案为已配置语音服务及可合成音色。点击“AI 分段与动作规划”即明确执行，无重复授权复选框。TTS选择本身不调用平台；执行按钮触发文本分析和正文合成，复刻音色首次正式TTS的既有转正计费规则保留。

模型逐句返回表演标注，服务端按4.2×项目语速估算、整句组合约12秒片段，保留lines逐句内容；长句按从句细拆。参考路线采用统一估算，不声称是实测时间。TTS路线由同一个talking-analysis父任务调度持久voice-tts子任务，实测超过12秒继续细拆合成；合格音频自动关联到最终分段，生成时补静音对齐整数秒，不截正文、不自动改为替换视频音轨。取消停止后续步骤，已送到平台的语音请求仍需等待或核对。

父任务检查点保存分析、队列、完成片段和子任务编号；已知成功阶段不重新调用，结果未知先核对子任务，明确失败后仍需用户主动续作。音色、语速、项目版本和语音凭据指纹冻结；项目变化时停止后续调用，已生成音频保留。所有平台请求标识记录在对应父/子任务中，不用本地任务ID冒充平台ID。只运行隔离单元与界面检查，不执行真实模型、上传、语音或业务流程。
