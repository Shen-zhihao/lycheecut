# 灵感内容读取与异步拆解 v1

历史交付记录（2026-11-16）：当时已合入 dev 并通过本地 BAT 更新测试服（功能提交 `19209bd`），隔离检查和部署健康检查通过；当次未执行真实内容或模型业务。后续采集服务对接见[采集契约](inspiration-collection.md)，测试服现行分支和部署记录见[部署说明](../deploy/README.md)；不能把当时“地址待补充”当作当前环境状态。

现有登录用户调用荔壳API；内容服务Key仅由荔壳服务端读取。浏览接口只访问已存数据，不提交采集、媒体下载或收费请求。

## 内容读取

- `GET /api/v1/inspiration-contents?kind=video|article&limit=20&cursor=<opaque>`
- `GET /api/v1/inspiration-contents/{content_id}`

列表返回 `{items,has_more,next_cursor}`，详情返回 `{content}`。limit为1～40，游标原样传回，不能混用不同来源的游标。

外部适配已对齐like-tikhub的已存读取接口 `GET /api/v1/videos` 和 `GET /api/v1/videos/{video_id}`。该服务当前的 `image_album` 映射为采集图文；正文为它实际返回的description，不能把它声称为完整文章接口。视频和图集共享上游游标，过滤后空页仍可能has_more=true。

历史图文另用 `kind=article&source=legacy` 读取；详情ID为 `legacy:<article_id>`。不迁移或复制历史文章。它与采集图集是明确区分的来源。

内容字段：

| 字段 | 含义 |
| --- | --- |
| content_id | 不透明字符串；采集抖音内容使用douyin前缀，避免超大ID精度丢失 |
| content_revision | 文本与媒体身份摘要；不包含互动计数、采样时间或临时签名 |
| kind / origin | video或article；collector或legacy |
| title / body_text | 展示标题及实际正文/描述 |
| platform / author_name / source_url | 展示来源，不是模型系统指令 |
| collected_at / published_at | RFC3339时间；未知发布时间省略 |
| video / cover / images | 角色、顺序、存储状态、HTTPS访问URL、有效期及内容摘要 |
| media_status | 来源真实保存状态；不等于消费方播放或模型读取已经成功 |
| statistics | 来源累计点赞、评论、分享、收藏及可用播放数；缺失保持null，真实0保留0；不参与内容版本摘要 |

采集服务稳定对象URL不代表私有桶匿名可读，适配器使用其明确签发的access_url。不会把对象Key或服务凭据返回客户端。媒体URL可以按相同内容身份刷新，内容发生变化则拆解校验返回content_changed。

历史列表摘要不带完整内容版本，一键创作前先读取详情。图文多于6张图片或正文超过100000 Unicode字符时拒绝本次分析，不静默截断或拆成更多收费调用。后续更广的输入方案需明确后另行扩展。

## 可用性

`GET /api/v1/inspiration-decompositions/config` 返回目标类型、总体ready、原因、草稿接收端是否就绪、现有通用大模型列表models/default_model_id及输入能力。只读现有模型，不新增模型配置。

服务端配置：

- LIKEAI_INSPIRATION_SERVICE_URL / LIKEAI_INSPIRATION_SERVICE_KEY：内容服务地址与可选共享Key。
- 拆解使用既有「通用设置」的大模型（兼容旧characters归属），不设置灵感专用模型ID或Key；已禁用、已删除或其他用途专属模型不可选。弹窗按视频/音轨/图片实际能力过滤；沿用兼容的已有默认模型，只有一个可用模型时自动选中，多条时由用户选择。提交后冻结所选模型和现有参数，后续交接重试不重新选模。
- 拆解提示词位于server/ai/inspiration/prompts.json，创建任务时保存版本和文本快照。

生产App已将 `App.InspirationDrafts` 装配为轻量适配器，调用既有 `App.CreateDraftFromDecomposition(ctx, ownerID, idempotencyKey, decompositionJobID, title, scriptText)`；没有重复实现项目创建器或另建仓库。正式接收契约见[草稿交接](decomposition-drafts.md)。没有接收端的隔离实例仍返回503 draft_unavailable，不进行收费分析。沿用既有UStori项目/个人凭据及渠道，不要求重新配置平台。

## 提交拆解

`POST /api/v1/inspiration-decompositions`，使用现有 `Idempotency-Key`：

```json
{
  "content_id": "douyin:9223372036854775809",
  "content_revision": "从详情读取的64位内容摘要",
  "target_type": "talking",
  "model_id": "现有通用配置的内部模型ID"
}
```

首期只接受talking。服务端校验所选模型属于通用设置，再按ID重新读取来源、核对版本、媒体状态和模型能力，最后持久排队；客户端不提交任意URL、原文或系统提示词。model_id为空时仅复用兼容的已有默认模型或唯一通用大模型，不遍历试用模型、不创建配置；选择不同模型属于不同请求参数。

新任务返回202公共Job；同一操作身份及相同参数返回200原Job。参数变化返回409。同一用户、内容版本及目标已有queued/running/needs_review任务时阻止新的并行提交，避免客户端重开后重复产生费用。

任务类型为inspiration-decompose，正常阶段：

```text
queued → inspiration-source → inspiration-analysis → inspiration-draft → completed
```

completed表示目标草稿已创建确认。模型结果先保存，之后再创建草稿；页面关闭或客户端退出不参与后台完成条件。

公共Job不暴露系统提示词、模型凭据或私有检查点；payload仅保留来源身份、标题、目标、提示词版本、分析/交接状态和成功后的project_id。用户只能读取自己的任务。

## 查询及安全恢复

- `GET /api/v1/inspiration-decompositions/{job_id}`：读取任务；也纳入既有公共任务列表。
- `POST /api/v1/inspiration-decompositions/{job_id}/retry-draft`：仅在已保存有效结果时恢复草稿交接，不调用模型、不重新读取来源。
- `POST /api/v1/inspiration-decompositions/{job_id}/reconcile`：只核对已保存的本地结果检查点，不再次发送模型请求。

草稿输入为owner、稳定幂等键、拆解JobID、标题、文案；接收端保证重放只得到同一个项目，不覆盖用户编辑、不重建主动删除的草稿。

交接前重新读取已持久化的Store.Jobs，以原任务owner和已保存有效结果为唯一依据。幂等键始终为 `inspiration-draft-<job_id>`，不接受客户端替换；标题非空且最多100、正文非空且最多10000个Unicode码点，长度在去除首尾空白前检查，不截断。草稿成功进入既有项目列表；首页在现有轮询发现项目变化后重新读取当前分页。

`draft_status` 的pending/failed允许在有效结果存在时恢复交接；succeeded且任务completed才公开可打开的project_id。接收端ErrDraftDeleted映射为deleted终态，原ID仅在私有检查点保留；ErrConflict映射为conflict终态；ErrInvalid/ErrNotFound映射为invalid终态。这些任务保留文案、标记failed，恢复接口返回409 draft_terminal，客户端不提供打开或重试入口，协调器不更换key、不重跑Gemini。

模型执行结果未知进入needs_review，不自动重发。模型成功但交接失败保留结果、显示inspiration-draft错误，只允许恢复交接。进程在Node结果落盘后中断时，可以从同一Job私有目录恢复结果；没有完整结果时不猜测成功。

取消仅支持尚未执行的queued任务。开始分析后不承诺撤回平台请求或费用，不提供误导性的取消按钮。

## 验证范围

隔离测试覆盖超大ID、分页异常、重定向不传递服务Key、签名刷新与内容变更、视频多模态输入、无图文章、未知模型结果不重发，以及草稿响应丢失后复用已保存结果和唯一项目。

已用正式草稿接收端及临时本地Store验证结果先落盘、列表/owner隔离、响应丢失后重启恢复原项目、保留用户编辑，以及已删草稿/冲突/参数错误终态。检查不代表真实测试库业务、抖音采集、TOS可读性、Gemini效果或实际客户端媒体播放已联调。

## 客户端接入与当前限制

灵感入口现由InspirationWorkspace组合视频、采集图文与历史文章读取；旧InspirationPage继续承担历史文章展示，其快捷入口转入统一类型弹窗。视频卡片悬停显示一键创作，封面空白区域点击后直接全屏查看。公共任务页展示新类型、结果、已创建草稿入口和仅恢复建草稿操作。

视频列表采用9:16纯封面卡片，不在封面外或悬停层展示标题、摘要、作者、日期等内容。常态底部覆盖层展示真实点赞、评论、分享；未知为“—”，真实0显示0，使用万/亿紧凑表示。悬停或键盘聚焦时隐藏数据层、仅显示一键创作，离开后恢复，不改变卡片尺寸。移除独立预览按钮；点击卡片封面及操作层空白区域，复用FullscreenSurface直接在应用内全屏查看，完整缩放视频，Esc或退出全屏返回列表。创作按钮单独打开类型弹窗，不触发查看。没有曝光量、广告投放天数或综合热度分时不虚构这些指标。图文和历史文章展示保持。

提交网络响应丢失时保留同一操作Key，按服务、用户、内容版本和目标隔离；相同内容已有未结束任务的服务端保护仍是防重复的最终边界。请求迟到或用户切换时不应用到其他来源/账号。

草稿接口已从origin/dev合入并完成生产装配。独立内容服务当前只提供视频与image_album，完整文章读取接口仍待提供。后续只读对接已从荔壳容器验证health/ready/capabilities及空列表，连接地址已写本地配置、尚未部署本轮代码；登录态仍missing，未验证真实媒体或执行采集。手动获取的独立入口及边界见[采集服务调用契约](inspiration-collection.md)。拆解复用已配置的通用大模型，不需灵感专用模型配置。
