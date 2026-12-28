# 共享渲染器与模板

本目录包含可交付客户端、也可由服务端媒体执行器复用的公开代码与资源：

- [`renderer/`](renderer/)：Node 渲染器，负责模板预览和导出、口播片段拼接、多轨相关处理、媒体工具调用及进度事件。桌面 Rust 宿主与服务端媒体执行器按任务调用它。
- [`editor-core/`](editor-core/)：不依赖口播账号、生成任务或桌面控制器的通用剪辑核心，包含时间线、多轨剪辑、字幕与实录对齐、语义剪辑和审片模型。现有客户端通过兼容导出继续使用。
- [`renderer/runtime/`](renderer/runtime/)：模板播放、参数、时间换算、字幕等共享运行时代码。
- [`templates/`](templates/)：内置模板及其公开参数、样式、素材和字体；[`catalog.json`](templates/catalog.json) 是内置目录，实际可用模板还取决于服务端管理配置和版本。

普通拼接和音视频处理使用 FFmpeg，桌面多轨使用 MLT，网页动画模板导出使用 Node、Playwright/Chromium 和 FFmpeg。具体能力以对应实现和任务类型为准。

本目录不得引用服务端私有提示词或凭据。模板的私有 AI 指导在 [`server/ai/`](../server/ai/)；不把历史参考 manifest 中的私有指导原样发布到客户端。
