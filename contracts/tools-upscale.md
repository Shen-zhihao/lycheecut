# 超清工具与成片目录

2026-11-16。以下接口沿用 `/api/v1`、手机号会话鉴权及本项目用户隔离。平台密钥、TOS凭据和原始调用诊断不交付客户端。

- `GET /library/finished-projects?page=&page_size=`：按创作任务归组分页；`items`含`origin_kind`（talking/edit）、`origin_id`、`title`、`latest`、`count`。最新成功成片为外层代表，片段及独立本地文件的工具任务不进入此分页。
- `GET /library/finished-outputs?origin_kind=&origin_id=`：同任务成功输出。原始及HD结果保留独立ID、`variant`、`parent_id`、来源及时间；片段派生结果带`segment_id/version_id`，成片列表排除片段。URL只在授权读取时返回。
- `POST /library/finished-outputs`：本机新成片的幂等目录登记，传`origin_kind/origin_id/title/local_reference`。本机路径仅存桌面，服务端以当前用户和不透明引用确定登记ID；不扫描补录历史文件。已有服务端成片只读投影。
- `GET /tools/upscale/settings`：返回`upload_limit_bytes`及`tos_available`。默认500,000,000字节。
- `PUT /admin/tools/upscale`：管理员保存`upload_limit_bytes`正整数字节数，立即影响新的上传与尚未提交平台的请求，无需重启。不影响已受理平台任务，也不放宽其他功能的上传限制。
- `POST /tools/upscale/upload`：一次一个`multipart/form-data`视频文件。服务端核实实际字节数、时长、帧率及可用升级档位；≤100,000,000字节中转UStori，超过时上传本项目TOS，均受实时项目上传上限限制。不压缩/裁切绕过限制，不自动换路。返回授权Asset引用，尚未创建模型任务。
- `POST /tools/upscale/preflight`：`model_id/resolution`加下述一种来源。`resolution`为空时返回`facts/target_resolutions`供选择最低可用档位；有值则校验该目标。失败不创建超清任务。
- `POST /tools/upscale`：同一输入，加`Idempotency-Key`，通过服务端预检后返回202及本项目Job。来源可为`asset_id`、`output_id`（本机目录项另带本次已上传的`asset_id`），或`project_id/segment_id/version_id`。只能使用本人可访问、已成功的原视频，禁止HD产物再次超清。时长≤300秒、FPS严格低于60，目标1080p/1440p/2160p须高于源且在实际模型Schema枚举中；本地上传受实时项目上限约束，已有远程URL不重复上传。
- `GET /jobs/{id}`：`kind=tool-upscale`，沿用queued/running/submitted/completed/failed/needs_review。平台任务ID通过既有请求记录关联，不以本项目ID冒充。原提交结果未知时不自动重发。
- `POST /tools/upscale/{id}/reconcile`：仅查询原平台任务；可从已保存的平台受理记录恢复编号。未取得编号时保持待核对，不通过重新生成代替查询。
- `GET /assets/{id}/location`：仅本人HD产物可取得永久结果URL，供主动下载/本地拼接使用；无需先转存TOS。原文件仍沿用带摘要的授权内容下载。

HD结果直接保存UStori永久URL，不在登记或预览阶段下载/重新编码。口播片段的HD派生版本保留原生成输入和父版本，进入同一片段详情，成功不自动更换选用项或触发拼接；用户可主动选用。原方案已改变时不写到其他片段，结果来源仍保留在工具任务与派生输出记录中。

桌面新导出先取得稳定工程ID；完成登记保留原账号/工程上下文与本机授权引用，目录失败只补幂等登记，不重新合成。后台API继续使用当前两个应用容器和独立数据库；新增可选输出记录不回填历史。已有新输出数据后，旧版服务端不识别新记录类型，回退须先停写、核对兼容并保留最新状态。

超清上传独立代理路由采用流式中转，由服务端动态限制大小；其他API保留原代理限制。客户端所有在用文件上传共用真实发送进度与处理状态：100%发送后继续等待服务端/平台确认，未知总量不伪造百分比，不显示速度或预计剩余时间。
