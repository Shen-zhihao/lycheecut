# 本地热点图文导入 HTTP 协议 v1

API 根地址：`https://dev.likeai.video/likeai-talk-api`。所有接口使用现有 `Authorization: Bearer <session>`，不支持永久采集 Key。采集预检、提交/补传和原恢复查询仍仅管理员可用，并按会话账号隔离；下述灵感共享读取接口向所有登录用户开放。正文元数据定义见 [JSON Schema](source-import.schema.json)，实施背景见[接口方案](../docs/开发计划/2026-11-10-本地热点图文采集入库接口方案.md)。本地助手与定时采集不在本轮交付范围。

## 灵感库共享读取（2026-11-10 用户确认）

`GET /api/v1/inspirations?limit=20&cursor=<不透明游标>`：所有登录用户读取全部上传账号的已入库图文，默认 20 条、每次 1～40 条。按 `metadata.collected_at` 降序及 `_id` 降序排序，新增 `inspiration_collected` 索引。返回 `items`、`has_more`、`next_cursor`（结束时为空）和 `request_id`。游标编码上次最后记录的时间及标识；调用方原样传递，不把它当页码。不返回总页数或虚构总数。

列表仅投影摘要与配图所需元信息，正文摘要最多 220 个 Unicode 字符。每项包含 article_id、source_id、platform、topic、excerpt、author、collected_at、可选 published_at、import_status、image_count、uploaded_image_count，以及可用时的 cover。封面为顺序最前的已入库图片，包含签名 URL 及过期时间；不回显上传账号、bucket 或对象 Key。正文已存但缺图的记录也显示真实状态。

`GET /api/v1/inspirations/{article_id}`：登录用户按文章内部标识读取共享详情，返回 `{ "article": { ... }, "request_id": "..." }`。详情形状沿用下文私有恢复查询的 article，不回显 owner_id、TOS 密钥、bucket 或对象 Key；配图重新签名，URL 默认 1 小时。共享读取不会改变原导入归属和按账号去重规则，也没有新增共享修改/删除权限。

未登录/会话失效为 401，非法 limit 或 cursor 为 400，内容不存在为 404，数据库不可用为 503。共享读取不受采集开关控制。客户端用游标无限追加并去重，无页码；请求失败后由用户重试或刷新，签名图片不可用时可刷新内容取得新地址。仅将原文作为安全文本与图片占位渲染，不执行 HTML/脚本。

## 预检

`GET /api/v1/source-imports/preflight`

返回 `protocol_version`、`user_id`、`session_expires_at`、`accepts_generic_sources: true`、`import_enabled`、`tos_configured`、`database_ready`、`limits`、`request_id`。不再返回用于拦截其他来源的 `platforms` 白名单；旧脚本应升级为通用结构，不按白名单过滤来源。`limits` 为字节值：`metadata_bytes=1048576`、`image_bytes=10485760`、`image_count=20`、`request_bytes=67108864`。200 才允许开始采集；503 `import_unavailable` 仍包含上述就绪状态，不能将 TOS 配置完整解释成真实可写测试通过。预检只 Ping 数据库，不上传 TOS。

## 单篇提交与补传

`PUT /api/v1/source-imports/{source_id}`

使用 `multipart/form-data`，首字段必须为 `metadata` UTF-8 JSON，文件字段为 `image_<image_id>`，可仅附未成功图片。服务端只接收统一结构，不解析平台原始响应，也不访问原文或图片来源 URL。`source_url` 为不含账号密码的合法 HTTPS URL，不限制平台、域名或 URL 末段。`source_id` 是采集端提供的稳定标识，允许 Unicode、冒号等，须为 1～256 UTF-8 字节，不含控制字符、斜杠、反斜杠或首尾空白，不能为 `.`、`..`；作为单路径段编码，避开保留入口 `preflight`。

`metadata.platform` 为可选字符串（最多 80 字符），例如 `weibo`、`toutiao`，没有平台枚举；省略或空值时保留未标注状态，不默认微博。顶层 article.platform 同样为空，客户端显示“图文”。来源标记不参与幂等身份。去重键为 **会话账号 + source_id + metadata.source_url**：重复提交同一组合且规范化正文/图片清单不变时复用文章、返回 `created:false`；正文或图片清单改变仍返回 409。采集批次、来源标记和原始图片链接变化不使同一组合新建文章。不同原文 URL 即使 ID 相同也独立保存；重试和补传须保留原 ID、原 URL 和正文/图片清单，URL 查询串/片段也应保持一致，不由服务端猜测哪些 URL 参数可以删除。

旧 `PUT /api/v1/source-imports/weibo/{source_id}` 保留为相同实现的兼容入口，不再要求微博域名或 URL 末段一致，也不因使用此入口而默认补上 platform。已有微博记录的 platform、文章内部 ID、原文和旧 TOS 引用不改写；新建唯一索引 `source_identity_url` 后仅移除旧 `source_identity` 索引，不删除文章或存储对象。

零配图使用 `images: []`，可不附任何文件。最小 metadata 示例（仅说明请求结构，不是入库指令）：

```json
{
  "schema_version": 1,
  "run_id": "local-import-1",
  "source_url": "https://news.example.invalid/articles/original-link",
  "collected_at": "2026-11-10T12:00:00+08:00",
  "body_text": "由采集端转换完成的正文",
  "images": []
}
```

例如将此 metadata 作为首字段提交至 `/api/v1/source-imports/local%3Astable-001`，ID 无需等于链接末段；如需来源标记可增加 `"platform":"toutiao"`。现有本地头条副本 `runtime/source-imports/toutiao-20261110-one/metadata.json` 可原样提交，无需补 platform 或重新采集；开发阶段只做本地校验，未执行真实补录。

未知元数据字段（包括 owner_id、本地路径、bucket、Key、令牌与余额）拒绝接收。图片 ID 只允许 1～80 位字母、数字、下划线和短横线，顺序须为无重复的 0～N-1。元数据、单图和请求均有独立上限；图片还校验实际大小、SHA-256、类型、可解码性和尺寸（单边不超过 12000、总像素不超过 4000 万）。正文仅规范化换行、Unicode 和外侧空白；无内嵌图片位置时按原顺序追加 `{{image:ID}}`，不执行 Markdown/HTML。`body_sha256` 为规范化正文及 Markdown 摘要，`content_sha256` 额外包含稳定图片身份，用于重复提交冲突检查。

新建返回 201，复用或补传返回 200。响应字段：`article_id`、`source_id`、`created`、`body_saved`、`import_status`（complete/partial）、`uploaded_image_ids`、`missing_image_ids`、`image_errors`、`request_id`。正文已保存但 TOS 未确认的图片逐项列为 `tos_upload_unconfirmed`，不能把 HTTP 成功当作全部完成；complete 必须表示全部清单图片均已保存。

相同内容忽略采集时间、运行 ID 和来源临时链接变化，返回同一文章；不同正文或图片身份返回 409 `source_content_changed`。图片以内容摘要生成独立对象 Key，服务端通过对象元数据中的 SHA-256 和大小复用，不把 ETag 当 SHA-256。数据库确认失败返回 503 `database_unconfirmed`，不得删除已保存正文或已确认图片。

## 查询

`GET /api/v1/source-imports/{source_id}?source_url=<编码后的原文URL>`

`source_url` 可省略：该账号下 ID 只匹配一篇时正常返回；不同原文 URL 造成 ID 碰撞时返回 409 `source_ambiguous`，必须用原始 `source_url` 精确恢复，不任意选择或覆盖文章。旧 `GET /api/v1/source-imports/weibo/{source_id}` 保留为兼容别名，支持同一个查询参数和歧义处理；已有唯一的微博 ID 仍可按旧方式查询。platform 不用于恢复定位。

返回 `{ "article": { ... }, "request_id": "..." }`，article 包含原文元数据、正文和内容摘要、图片映射、创建更新时间与 `pending | partial | complete` 状态。图片包含 image_id、顺序、类型、大小、SHA-256、当前签名 URL 与 `url_expires_at`（1 小时）；bucket 和 object key 不对外回显。未配置 TOS 时既有记录仍可查询，但不提供新的可访问 URL。原图引用在数据库持久保存，URL 到期后重新查询获取。

## 错误及恢复

401 登录失效；403 权限不足；404 本账号无该文章；400 元数据/字段错误；413 超过上限或上传不完整；415 非 multipart；422 元数据语义或图片校验失败；429 并发繁忙（Retry-After: 5）；503 配置、数据库或暂存目录不可用。

响应错误结构为 `{ "error": { "code": "...", "message": "..." }, "request_id": "..." }`。成功及业务错误响应附 X-Request-ID；鉴权层沿用原错误格式。连接失败、响应丢失、超时或 5xx 后先 GET 查询状态再恢复，沿用原 source_id/image_id 和原正文清单，不重新采集已保存正文。PUT 校验失败不写入新文章；缺文件允许保存正文为待补传状态。最多同时处理 2 个导入，同一文章串行合并。临时文件正常请求结束即清理，异常残留启动/每小时按 24 小时兜底清理。
