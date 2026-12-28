# like-tikhub 查询与手动获取

## 素材订阅、文案与搜索 v3.1

用户指定公网基址为 `https://hub.likeai.video/collector`，后端保留 `/collector` 前缀并使用应用 App ID 与 Key。本机联调配置为 Git 忽略的 `deploy/test.env`，其中的 `LIKEAI_INSPIRATION_SERVICE_URL` 已设置为上述地址。公网实测和访问阻塞见 [403 排查记录](../docs/联调记录/2026-11-24-采集公网接口403排查.md)。

灵感工作区分别显示「应用订阅」「达人追踪」「我的订阅」「我的素材」。登录用户可按应用目标读取素材。管理员在「管理 → 订阅管理」逐个启停应用目标，可查看和强制停用个人目标。`owner_ref` 由荔壳登录身份确定。已采用的素材仍归本人查看及创作。

所有登录用户都可在「达人追踪」按昵称、抖音号、抖音用户 ID 或 `sec_user_id` 搜索采集端已入库的达人。输入 2–128 个字符后防抖 300 毫秒，按游标分页。搜不到时可提交完整抖音主页链接登记账号，核对资料或账号 ID 后再点「订阅」。

口播用应用 Key 先确保达人已加入应用名单，再创建仅归属当前账号的个人目标。新建快捷目标固定为 `kind=creator`、抖音视频、开启 24 小时作品追踪。活动订阅的重复请求复用同一目标 ID，取消时停用本人的相应目标并保留历史，取消后重新订阅使用新 ID。每人有效达人目标上限由 `LIKEAI_INSPIRATION_CREATOR_LIMIT` 设置（1–100，默认 10），通过高级编辑保存的达人目标同样计入。

方向、关键词和带高级参数的个人目标仍需「自定义个人订阅」权限（字段 `inspiration_subscriptions_enabled`），由管理员在「管理 → 用户权限」的编辑弹窗设置，默认关闭，含管理员。快捷达人目标不能经完整保存或通用启停接口修改。

撤销自定义个人订阅权限时，荔壳先保存权限，再停用该用户除快捷达人目标外的有效个人目标，并以读取到的 revision 清空旧版达人追踪名单。快捷达人订阅保留。如果采集端未确认，荔壳返回 `subscription_stop_unconfirmed=true` 并在界面提示，撤权仍生效。

目标编辑使用完整替换。创建和编辑应用、个人目标时均可按北京时间设置 `starts_at` 和 `ends_at`，各自留空表示该侧不限，两侧都有值时结束时间须晚于开始时间。关注偏好 `focus`（2000 字）和语义排除偏好 `exclude`（1000 字）均可选。填写任一项会使用采集平台的模型筛选额度，`exclude_terms` 仍按硬性排除词处理。单独启停向采集端提交 `PATCH /targets/{id}/enabled`。新目标的新鲜度默认 72 小时，范围 1–72 小时。旧目标超过 72 小时，在完整保存时按 72 小时提交。订阅快捷达人或在高级编辑中保存个人达人目标时，荔壳先以 `PUT /creators/{id}` 把达人加入应用名单，再提交目标。

「我的素材」按视频、图文、历史图文切换。「我的素材」工具栏右侧、口播创作页右上角和应用内快捷键（默认 Ctrl／⌘ + Shift + K）打开同一个「获取分享作品」弹窗。关闭弹窗及切换页面保留当前分享输入与受理状态；获取完成后，当前个人素材列表刷新。

「灵感搜索」由管理员在「管理 → 用户权限 → 编辑」按账号授权，默认关闭，独立于管理员角色和个人订阅权限。开通后「我的素材」工具栏可选择抖音或知乎并按关键词搜索。用户主动提交才发起搜索；采集平台决定是否复用缓存和计入搜索额度。搜索结果展示单页候选及可用原链接，保存抖音作品沿用获取分享作品流程。

应用名单随用户订阅自动补充，桌面端不再有单独的「应用达人库」后台页面。管理员仍可用完整抖音主页或 `sec_user_id` 调用接口给名单中的达人编辑备注、移出达人。移出会停用本应用针对该达人的应用和个人达人订阅，并结束旧版个人追踪。订阅选择展示平台返回的头像、昵称、抖音号、粉丝数和应用备注。

在高级编辑器新建达人订阅时可从应用达人库跨页多选。按下保存后，每位达人以自己的 `creator_id` 和独立 `target_id` 提交一个正式 `kind=creator` 目标，沿用该次填写的筛选条件和执行时段。单条目标分别编辑、启停。是否接受每条保存以采集平台回执为准。

| 荔壳 API | 行为 |
| --- | --- |
| `GET /api/v1/inspiration-subscriptions/{scope}/targets` | `scope` 为 `my` 或 `app`，按 `limit`、`cursor` 分页。`my` 只返回本人目标 |
| `GET` / `PUT /api/v1/inspiration-subscriptions/{scope}/targets/{id}` | 读取目标。`PUT` 仅供有自定义个人订阅权限的用户完整保存自己的 `my` 目标，快捷达人目标除外 |
| `PUT /api/v1/inspiration-subscriptions/my/targets/{id}/enabled` | 有自定义个人订阅权限的用户单独启停自己的目标，仅提交 `enabled`，快捷达人目标除外 |
| `GET /api/v1/inspiration-subscriptions/my/creators` | 返回本人有效达人订阅（应用名单资料加 `target_id`）及 `limit` |
| `POST /api/v1/inspiration-subscriptions/my/creators` | 登录用户显式提交 `profile_url`，通过采集应用接口登记达人，返回 `creator_id` 及可得资料，个人订阅另行确认 |
| `PUT` / `DELETE /api/v1/inspiration-subscriptions/my/creators/{creator_id}` | 登录用户按稳定账号 ID 订阅或取消订阅，无请求体。订阅前自动加入应用名单，超出上限返回 `409 creator_subscription_limit` |
| `GET /api/v1/inspiration-subscriptions/{scope}/targets/{id}/status` | 读取最近同步、命中情况及关键词热度 |
| `GET /api/v1/inspiration-subscriptions/{scope}/targets/{id}/works/{work}/observation` | 读取该目标的作品观察证据 |
| `GET /api/v1/inspiration-subscriptions/{scope}/targets/{id}/ranked-materials` | 读取该目标的当前滚动榜单。以 `copy=include` 获取完整素材，返回快照时间、当前名次及最近的入榜和落榜变动 |
| `GET /api/v1/inspiration-subscriptions/{scope}/targets/{id}/ranking-history` | 分页读取该目标的榜单变动，沿用 `limit` 和不透明 `cursor`，包含该目标的早期修订 |
| `GET /api/v1/inspiration-subscriptions/{scope}/matches` | 按素材 ID 聚合并分页，应用范围需要指定应用目标，个人范围强制本人筛选 |
| `POST /api/v1/inspiration-subscriptions/{scope}/materials` | 用户明确选用可见素材，保存本人关联和来源快照，返回现有创作入口可用的内容身份 |
| `GET` / `POST /api/v1/inspiration-subscriptions/{scope}/materials/{material_id}/copy` | 为当前可见的已入库抖音视频读取或请求原声文案；应用订阅同时传 `target_id`，个人订阅限定本人 |
| `GET` / `POST /api/v1/inspiration-contents/{content_id}/copy` | 已采用或成功获取的分享视频按本人归属读取或请求原声文案 |
| `POST /api/v1/inspiration-copy-drafts` | 校验本人素材与内容版本，使用就绪文案创建口播草稿 |
| `GET /api/v1/admin/inspiration-subscriptions/{scope}/targets` | 管理员分页查看 `app` 或 `user` 目标 |
| `GET` / `PUT /api/v1/admin/inspiration-subscriptions/app/targets/{id}` | 管理员读取、新增或完整编辑应用目标，达人须已在应用名单中 |
| `PUT /api/v1/admin/inspiration-subscriptions/{scope}/targets/{id}/enabled` | 管理员按目标提交 `enabled`。应用目标可启停，个人目标仅可停用 |
| `PUT /api/v1/admin/users/{id}/permissions` | 管理员保存 `role`、`inspiration_subscriptions_enabled`（自定义个人订阅）与 `inspiration_search_enabled`，返回用户新权限 |
| `POST /api/v1/inspiration-searches` | 已开通灵感搜索的用户提交 `platform` 和 `query`，荔壳用应用 Key 请求采集端 `/searches` 并登记本人搜索回执 |
| `GET /api/v1/inspiration-searches/{search_id}` | 校验当前权限和本人回执后查询该搜索。202 带 `Retry-After`，终态 200 由 `state` 与 `error` 表示结果 |
| `GET /api/v1/inspiration-tracking/creators` | 登录用户查询本应用名单，支持 `q`、`limit`、`cursor` |
| `POST /api/v1/inspiration-tracking/creators` | 管理员用 `profile_url` 及可选 `label` 加入达人 |
| `PUT` / `DELETE /api/v1/inspiration-tracking/creators/{creator_id}` | 管理员按稳定账号 ID 加入、修改备注或从应用名单移出 |
| `GET /api/v1/inspiration-tracking/creator-directory` | 登录用户用 `q`、`limit`、`cursor` 只读搜索采集应用的全局达人目录。返回公开资料、应用名单标记 `in_roster` 和资料完整标记 `profile_complete` |
| `GET /api/v1/inspiration-tracking/creator-lookup` | 旧客户端的单达人兼容接口。按抖音号或 ID 精确匹配目录，也可预览完整抖音主页链接中解析的账号 ID |

采集平台按正式订阅的执行时段调度。荔壳直接用 `/matches` 分页展示全部可见命中。所有登录用户都可查看应用目标的素材，个人目标的素材仅本人可见。

订阅可选 `top_n`，取值为 1–100 的整数，留空关闭滚动榜单。编辑时回显原值，完整保存时和订阅条件一起提交。榜单刷新使用该目标返回的完整快照，按采集平台的 `rank` 展示。历史命中继续按素材原有的 `material_id` 读取，榜单中的作品沿用现有查看详情、获取文案和创作接口。

订阅命中和榜单的 `play_sample` 记录播放量的独立采样时间和口径。星图标明含投流的播放量，小时增量按平台返回的可比样本展示。顶层 `sampled_at` 用于其他互动数。

编辑目标时可为普通抖音方向或关键词视频设置点赞门槛及分享收藏合计门槛。v3.0 视频文案使用原声音轨转写，旧补画面开关退出编辑表单。素材详情显示文案来源、可得的累计互动快照时间，以及各可见目标的热门入选依据、语义入选理由和热度分。状态窗展示平台已返回的执行状态及预计下轮同步时间。已就绪的文案可直接创建口播草稿。

缺稿视频上的「获取文案」由用户点击后提交一次无请求体的 POST。已就绪时返回 200 和原声稿；排队或处理中返回 202，桌面端随后只读 GET 查看同一素材的进度。传输结果未知时可查询状态，确认失败后由用户再次发起。分享作品的发布描述和提取的原声稿分别保存。

「我的素材」列表优先读取本人快照。旧抖音记录有归属但缺快照时，已配置应用身份的服务按素材 ID 查询应用 `/matches` 并只返回素材本体。无法读取的个人记录通过分页响应 `unavailable` 返回 ID，用户可单独移除。用户显式刷新通过 `POST /api/v1/inspiration-contents/{content_id}/refresh`，应用分享沿用原回执，订阅素材按原归属刷新。快照保留 `sampled_at`、`copy_coverage` 以及来源关联 `matched_targets`。

应用分享请求使用 `copy=include`。新任务私有检查点保存原分享文本，异步处理及待就绪文案使用相同应用身份、链接和幂等键继续读取，并核对原任务和作品 ID。旧回执缺少原分享文本时继续使用原任务查询流程。

订阅状态窗按榜单来源展示 `rank_gain`、`heat_change`、`observed_at` 和 `previous_at`。作品详情按当前可见目标，通过 observation 路由读取 `starts_at`、`expires_at` 和 `growth`，分别保留最新观测和关联中的 `growth_at_match`。增量与每小时值使用服务端 `change_since_previous`、`per_hour`，升温状态直接采用服务端判断。缺样与不可比值按未知处理，真实零值保留。

图集缺少发布描述时允许用已转存图片进入现有拆解流程，Go 与 Node 均区分 `source_kind=image_album` 和普通文章，保留六图及媒体有效性限制。目标完整保存会省略空的可选字段，所有者仍由服务端确定。作品发现与词热度至少选择一项，停用使用 `enabled=false`。

## 0.1.34 公共与应用接口

荔壳 API 在服务端读取 `LIKEAI_INSPIRATION_SERVICE_URL`、`LIKEAI_INSPIRATION_SERVICE_KEY`。公共热搜、升温榜、走势与作品使用采集端 `/api/v1/public/`。按分享获取素材使用 `POST /api/v1/materials/from-share`，原任务查询和人工采集使用 `/api/v1/operations/`。热搜现在返回统一汇总；热度口径变化时热度线断开，排名独立绘制。

应用身份单独读取 `LIKEAI_INSPIRATION_APP_ID` 及 `LIKEAI_INSPIRATION_APP_KEY`。本项目 App ID 为 `btck92um5yevryw8`。桌面端登录后通过荔壳 `/api/v1/inspiration-tracking/` 读取新作品、选择追踪名单及使用保存查询。个人路径使用荔壳登录用户的 ID；共享名单与查询定义由管理员维护，登录用户可读取或执行已定义的共享查询。每次保存追踪名单携带原 revision，遇到冲突重新读取。全局调度、小时采样、用户上限和付费追踪策略由采集服务管理。素材仅在用户主动获取并成功转存后进入本人的素材库。

管理员可以在本人的分享或采集任务详情中按已保存的 task_id 读取留档状态、HTTP 状态、采样时间及原文大小，原始付费回包保存在采集服务。

## 0.1.28 热搜分享试验版（历史协议）

所有登录用户可以查询 `GET /api/v1/inspiration-topics`。荔壳向采集服务转发 `topics/summary` 的筛选、排序与游标，并展示采集服务聚合后的最近热度和分来源记录。时间筛选按北京时间取自然日，翻页保持原查询。

用户在荔壳内置窗口打开返回的 `open_url`。Windows 使用当前荔壳用户独立的 WebView2 数据目录，登录、验证和退出均由抖音官方页面处理。荔壳客户端把用户主动粘贴的一条分享文案发送给荔壳后端，采集服务 Key 由后端携带。

`POST /api/v1/inspiration-shares` 接收 `share_url` 与原操作幂等键。库存直接命中和异步完成都会把作品关联到原请求的登录用户。异步回执先保存 task_id 和作品 ID，再按 Retry-After 查询原任务，done 后重新读取作品详情。失败、待核对和取消分别显示；核对已知 task_id 只读原任务。受理回包丢失时，可由用户用相同文案和原操作身份核对。用户素材分页、单条详情与新拆解任务均校验归属；同一已存作品可被两位用户分别获取。历史图文沿用原共享入口。

按 2026-11-18 采集契约，分享返回 `ready` 时视频直用 `data.download_url`，封面直用 `data.cover_url`（允许为 null）；图集的 `download_url` 为 null，按 `data.video.media[]` 中 `role=image` 的 `index` 顺序取 `access_url`，不把第一张当封面。异步 `done` 后只读原 `video_id` 的详情，按 `role=video/cover/image` 取各自的 `access_url`。有作品元信息、`cache_hit`、`paid_response_saved` 或只有封面都不代表视频已转存；只有 `media_status=complete` 且所需媒体已 `stored` 并带可用地址时才交付给用户。失败或待核对展示原因，不自动重新提交。

桌面先显示封面，点击播放或展开图集才加载正文媒体；口播拆解直接消费经归属校验的素材 URL。公开域名的 URL 可长期使用；私有桶保留 `access_url_expires_at`，过期后保存到电脑须先从本人详情刷新。只有用户主动选择保存时才写本地文件。

本次测试服部署基线为 `8f1b44a`，采集服务内网基址已更新为 `http://collector.internal.invalid:18090`。新地址的热搜 GET 已返回数据，已发布的 OpenAPI 包含 from-share 路由。分享 POST、后台状态与两个普通用户的权限通过本地替身验证。实际登录保持、单作品获取及上游媒体可用性由桌面人工测试。

状态：用户已通知其他Codex完成并授权合并交付；双方代码已保留并合入dev，功能提交aa9b173已通过本地BAT更新测试服，Windows0.1.21普通包已构建及核对。未执行真实采集或收费调用。交付结果见[客户端说明](../client/README.md)及[部署说明](../deploy/README.md)。

## 职责

桌面客户端通过荔壳API读取采集服务的数据，必要时由用户明确提交一次手动操作。荔壳只保存本次操作的受理回执和状态：原参数、幂等键、task_id、结果引用与错误。

定时调度、账号池、关键词策略、选材算法和以后按用户定制的采集任务全部由like-tikhub负责；荔壳没有计划配置接口、小时任务或自动选材。客户端打开、刷新或后台空闲轮询不创建采集任务。已受理的手动请求可继续处理，运行中断的请求保留待核对状态，不自动新建。

视频、封面和图片由采集服务存TOS；荔壳不再次下载转存，不保存第二套媒体库。浏览使用已实现的灵感读取接口和服务返回的access_url，查询会刷新临时签名地址。采集完成不自动触发拆解或模型。

## 依据与连接

已阅读本机 `D:/work/aigc/like-tikhub/docs/api.md` 和 `docs/openapi.json`，协议v1，应用0.1.0。核对的OpenAPI SHA-256为 `c15c9b0414dcb5595b608495667173998ed981f8b353f69573f4f4e7eee4542f`。

两个现有容器处于不同网络：荔壳为likeai-talk_default，采集为like-collector_default。同网可用 `http://like-collector:8000`；本次从荔壳容器实际验证可用的是 `http://collector.internal.invalid:18090`。没有修改网络、端口、Nginx或容器。

用户授权后将本地dev/deploy/test.env的LIKEAI_INSPIRATION_SERVICE_URL设为上述内网地址；本轮按授权通过既定BAT同步并重建现有容器，已从荔壳容器确认实际加载该地址。LIKEAI_INSPIRATION_SERVICE_KEY保持原配置，当前未加载共享Key且只读GET均200；客户端不接收该Key。

## 荔壳API

手动入口和诊断均要求管理员；来源内容继续按既有登录用户共享读取规则访问。任务沿用原owner鉴权，不对其他用户开放恢复。

| 方法/路径 | 行为 |
| --- | --- |
| GET /api/v1/inspiration-collection/status | 只读查询healthz、readyz、capabilities及sessions/status；区分服务、TOS配置与登录态 |
| GET /api/v1/inspiration-collection/accounts?cursor= | 只读查询采集服务已存达人，100项一页；不是荔壳维护账号池 |
| POST /api/v1/inspiration-collection/jobs | 用户提交一项明确的operation，使用既有Idempotency-Key |
| POST /api/v1/inspiration-collection/jobs/{job_id}/reconcile | 用户核对或继续原请求，沿用原身份，不换键、不改参数 |
| GET /api/v1/jobs 或 /jobs/{id} | 读取inspiration-collect任务、本次采集task_id、阶段、结果引用与具体错误 |

例如：

```json
{"operation":{"kind":"search","keyword":"AI","sort":"likes","publish_period":"day","limit":20}}
```

operation只映射采集服务已实现的六项接口：account.resolve、account.posts、video.detail、video.stats、search、trending。字段与限制沿用采集服务契约；没有任意URL转发、调度或自定义工作流入口。video.detail明确使用self_hosted，不接入自动付费回退。

account.posts的date=today在首次受理时固定为Asia/Shanghai具体日期，重放保留原日期。荔壳为新任务生成并持久保存固定上游幂等键，发送POST前保存提交意图，返回task_id后先保存再查询；仅state=done且persisted及媒体状态有效时完成。HTTP202和查询HTTP200本身不表示采集成功；外层error=null时仍检查任务内data.error。

相同用户、幂等键与参数复用原任务，参数变化冲突；相同操作有未结束或待核对任务时阻止换键重复提交。没有task_id且提交响应丢失时，只在用户主动继续后用原Key再次受理核对；已有task_id只GET原任务。failed保留具体原因，needs_review不自动重发。媒体恢复由采集服务处理，本轮不自动调用其resume。只有尚未提交的本地排队回执可取消；提交过的请求不提供误导性的上游取消入口。

分页只获取用户提交的一页。完成后若has_more=true，结果返回保持原参数与日期的next_operation；客户端提供“主动获取下一页”，每次需要用户点击，使用基于原荔壳任务ID的固定下一页幂等键。空页不被误写成没有后续页，也不自动翻页。话题榜是topics，不当成视频榜、不自动追加搜索。

## 当前只读联通结果

从现有likeai-talk-api-1内执行GET，未上传检查脚本或创建容器：

| 检查 | 结果 |
| --- | --- |
| healthz | 200，status=ok，version=0.1.0 |
| readyz | 200，database=ready、worker_ready=true、tos_configured=true |
| capabilities | 200，上游5.1.11/3c045e11；四类话题榜、无视频榜、搜索需要登录、TikHub未启用 |
| sessions/status | 200，missing，authenticated=false |
| accounts?limit=1 | 200，items为空、has_more=false |
| videos?limit=1 | 200，items为空、has_more=false |

此前采集容器曾持续重启，用户安排采集服务侧修复后上述GET通过。本次只确认连通、响应及空列表读取；没有真实已存视频可核对，platform_verified和tos_write_verified仍为false。搜索实测前需由采集服务侧准备有效登录态，不把readyz当成登录或TOS实写验收。

隔离测试使用临时Store和httptest，覆盖原键/ID先落盘、受理响应丢失后重启恢复、failed及needs_review内层错误、仅显式请求产生采集工作、日期冻结、管理员与owner边界，以及拒绝隐式计划或调度操作。没有新增Mongo、集合/索引迁移或修改现有测试库。原灵感、拆解和口播接口保持。
## 分享回执的封面预览与状态核对（0.1.30）

仅凭当前用户的荔壳分享回执索引原任务。带已识别作品和采集任务 ID 的转存失败回执会返回 `payload.can_preview_cover`、`payload.can_check`；这些标记不是素材库授权。

- `GET /api/v1/inspiration-shares/{id}/preview`：仅回执本人可取标题、作者、作品类型、已存的有效封面地址、视频是否已存及是否被拒绝。既不返回视频/图集下载地址，也不把未完成的作品加入个人素材库。
- `POST /api/v1/inspiration-shares/{id}/check`：服务端只 GET 原采集任务和必要的作品详情，沿用同一回执。此入口不创建采集任务，不调用恢复、不重付费；只有原任务完成、作品 ID 匹配、素材可用才向原用户授予素材。普通浏览热搜不会读取或恢复上一次的作品。
## 0.1.31 桌面选作品与个人素材移除

内置抖音窗口的原生「保存当前作品」由用户点击触发。仅接受抖音官方地址中唯一的作品 ID（视频、图集，或带明确作品 ID 的弹层）；不确定时保留粘贴方式。主界面复核用户范围后使用原分享接口，不向抖音网页提供荔壳凭据，不访问其 Cookie，不截取视频流。Windows 选作品诊断仅在本机限量保存导航类型、允许的主机、HTTP/网络状态和时间，不写完整 URL 或网页内容。

本人调用 `DELETE /api/v1/inspiration-materials/{content_id}` 只移除个人关联，并抑制旧采集回执回显。不调用采集服务删除 API，不删除 TOS 对象、拆解任务或草稿；用户后续主动重新获取成功可重新收藏。

## 0.1.36 达人名单与选材窗口

应用候选达人卡片使用 `profile.nickname`、`profile.handle` 和 `profile.avatar_url`。个人已选集合由个人追踪名单提供。桌面界面暂时隐藏保存查询。Windows 选材窗口中的可拖动保存按钮运行在荔壳自己的本地子视图，抖音页面只负责浏览。作品识别通过后传回本次会话并销毁选材窗口，原账号资料目录继续使用。

## 0.1.37 达人直接订阅

「订阅达人」弹窗顶部可粘贴抖音主页链接或 `sec_user_id`，点「添加并订阅」直接订阅该达人；荔壳先 `PUT /creators/{id}` 将其加入应用名单再提交 `kind=creator` 个人目标，不再要求管理员预先搜索加入固定名单。应用名单下方保留可点选的名单列表。平台未接受时返回 `403 tracking_membership`，界面提示确认主页链接后重试。受采集端能力限制，按昵称模糊找人仍由采集平台决定，接口不接受昵称关键字。

## 0.1.38 按抖音号查询达人（历史）

订阅弹窗合成一个搜索框：链接和 `sec_user_id` 直接给出订阅卡片，其余文本先搜应用名单；名单为空或没有匹配、且输入是一个抖音号时，空状态提供「按抖音号查询并订阅」，通过 `GET /api/v1/inspiration-tracking/creator-lookup` 调用采集端 `account.resolve`（TikHub 用户搜索）取出真实昵称、抖音号、头像和粉丝数，展示后再订阅。查询是有额度的付费操作，只在用户主动点击时发起；昵称模糊搜索（一次返回多个候选）仍未开放。
