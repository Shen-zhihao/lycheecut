# 灵感拆解到口播草稿的服务端交接

状态：服务端接收能力已实现；灵感协调器已接入现有入口，使用正式接收端完成隔离检查，接入协议见[inspiration-decompositions.md](inspiration-decompositions.md)。本能力不增加客户端 HTTP 创建接口。

## 调用入口

```go
func (a *App) CreateDraftFromDecomposition(
    ctx context.Context,
    ownerID, idempotencyKey, decompositionJobID, title, scriptText string,
) (projectID string, err error)
```

实现：server/internal/app/talking_drafts.go。底层同签名方法位于 talking.Service，文件 server/internal/talking/decomposition.go；使用现有 App.Talking 和 talkingRepository，不需要重新装配 App 或另建仓库。

调用者必须是可信服务端协调器。ownerID 来自已持久化拆解任务，不从当前打开的客户端会话取值。首次创建时，现有 Store.Jobs 中必须存在 decompositionJobID，且 OwnerID 匹配；不要求该任务已标记 completed，以便模型结果保存后、交接仍在执行时调用。接收端不读取任务结果或原媒体，也不绑定灵感任务种类；结果校验和任务状态由灵感侧负责。

## 字段限制

| 字段 | 限制 |
| --- | --- |
| ownerID | 1～200 UTF-8字节，不含空白或控制字符 |
| idempotencyKey | 1～128 UTF-8字节，不含空白或控制字符 |
| decompositionJobID | 1～200 UTF-8字节，不含空白或控制字符 |
| title | 非空，最多100个Unicode码点 |
| scriptText | 非空，最多10000个Unicode码点 |

全部字符串必须为有效UTF-8。内容长度在去除首尾空白之前校验；随后仅去除标题和正文首尾空白，保留正文内部换行和文字，不截断。首次和重放都使用规范化内容计算摘要，因此仅首尾空白差异视为同一输入。身份字段不自动修剪。

## 持久化与幂等

- 项目直接进入现有 projects，字段 title、script 及 decomposition_job_id；不保存原视频URL、图片、来源正文快照或供应商凭据。
- 初始项目使用既有结构：revision=1、script_revision=1、空片段/历史/成片；source=library，画幅默认竖屏 3:4，角色、造型、场景和音色等待选择。
- 独立 talking_draft_receipts 保存 owner、幂等键、拆解任务、目标项目ID、初始输入摘要及创建时间。回执不复制文案，不能随项目删除或任务清理而删除。
- 项目和回执在同一次 Store.Update 中提交，沿用现有单API JSON/Mongo提交原子边界。Mongo提交重放已登记该记录类型。
- 同一owner＋幂等键只能交接一项拆解；同一owner＋拆解任务只能绑定一个幂等键和项目。输入相同返回原ID；标题、正文、绑定任务或幂等键变化返回 talking.ErrConflict，不改任何已有项目。
- 不比较或覆盖用户后来编辑的正文、标题和修订号。回执存在后，即使原拆解任务已清理，仍可恢复相同project_id。
- 请求成功、协调器回写project_id之前中断，可用同一输入恢复。创建失败不表示需要重新调用模型。

## 项目删除后的重放

当前没有新增项目删除页面或路由。现有或后续删除流程必须保留 talking_draft_receipts。目标项目记录不存在时，重放返回原projectID和 talking.ErrDraftDeleted，并持久保存删除留痕；后续重放保持终态，绝不重建。

调用者须先检查错误，再将projectID作为可打开项目使用：

```go
id, err := app.CreateDraftFromDecomposition(ctx, ownerID, key, jobID, title, text)
switch {
case errors.Is(err, talking.ErrDraftDeleted):
    // 终态：目标已删除。保留id用于追溯，不重试创建、不重跑Gemini。
case errors.Is(err, talking.ErrConflict):
    // 终态：交接身份或原始输入不一致，需要排查，不换key规避。
case errors.Is(err, talking.ErrInvalid), errors.Is(err, talking.ErrNotFound):
    // 参数错误或首次创建的任务不存在/归属不符，不盲目重试。
case err != nil:
    // 保存已有模型结果，只恢复草稿交接。
default:
    // 回写id，允许按现有项目详情入口打开。
}
```

不支持原地将原项目记录替换成任意“已删除”JSON；删除应移除项目记录并保留回执。回执及其删除留痕不属于可过期缓存。清空整个数据库不在业务幂等保证范围内。

## 列表、编辑与执行边界

现有 GET /api/v1/talking/projects（含page/page_size）和 GET /api/v1/talking/projects/{id} 可直接读取草稿，权限仍按owner隔离；没有角色、没有片段不会阻止进入列表。客户端继续使用 openProject(project_id) 加载现有编辑页，列表主动刷新机制由灵感接入阶段对齐。

本入口不创建作业、不入生成队列、不改原拆解任务、不解析素材、不执行文案模型、分段、TTS、图片/视频生成或拼接。后续创作仍由用户主动执行，并按原规则校验角色和素材。

本次仅新增能力与记录类型，不补录、迁移、重建或重跑历史业务数据，不部署测试服、不打包客户端。

## 隔离验证

临时本地状态覆盖：无素材创建及标准列表/分页/详情、跨用户隔离、24路并发重放、输入和身份冲突、用户修改后重放、原任务清理、项目删除和重启后的防重建、Unicode与字节长度边界、取消、存储失败原子性及Mongo提交重放。未访问真实数据库、模型或媒体。
