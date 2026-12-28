# LycheeCut（荔剪）对照评估 · 2026-12-27

**建议先做好一条从挑镜头到交付的流程。** 鼠标划过素材找到一句话，选定范围交给 AI，在时间线上逐个看改动，保留横版，再拖动取景框出竖版。第一批特效选「重点句推近」「逐词高亮」「切点转场」，三个效果都能直接在这条流程上使用。

对照的是本地独立版和下载的 [Editroom](https://github.com/robbietilton/Editroom) `31c3b3bb`。[项目截图](../../../Editroom/docs/screenshot.webp) 用来判断信息层级，[标记设计稿](../../../Editroom/design/markers-mock.png) 用来看布局细节，实际功能以同一份 Swift 源码为准。上一轮的[独立版规格](2026-12-26-editor-polish-and-mcp-next-spec.md)已经提出可调布局、版本和导出预设，下面只列可以进一步明确的交互、优先级和验收方法。

## 先修复会中断剪辑的操作

| 顺序 | 实际观察 | 建议修法与验收 |
| --- | --- | --- |
| P0　保护多版本 | 在 1080 × 1440 的主剪辑中新建时间线，把第二条改成 1920 × 1080。切回主剪辑后，工程显示无改动，点撤销却把主剪辑改成横版。保存第二条，模拟重开只剩一条名为主剪辑的横版。[标签状态](../../client/src/pages/smartEdit/index.tsx#L124) · [历史记录](../../client/src/pages/smartEdit/hooks/useMultitrackHistory.ts#L57) · [存档](../../client/src/hooks/useEditorProject.ts#L48) · [原生结构](../../client/src-tauri/src/project.rs#L54) | 工程保存全部时间线及当前时间线标识。每条独立撤销，切换不产生编辑记录。新建、切回、撤销、保存、重开后两版的画幅、字幕和片段要各自保持。改完前，重要版本先用「保存版本」留独立副本。 |
| P0　确认能写入刚看过的候选 | 10 秒、两句文稿的样例选掉 2 秒，界面正确显示 8 秒，点「应用删句」后没有确认框。预览让父级进入锁定，子级遇到锁定直接返回。[父级锁定](../../client/src/pages/smartEdit/index.tsx#L231) · [传参](../../client/src/pages/smartEdit/index.tsx#L623) · [应用入口](../../client/src/pages/smartEdit/components/TranscriptPanel/index.tsx#L118) | 普通编辑继续锁定，当前候选保留确认和放弃。只有媒体就绪、工程版本和候选一致才可确认。确认一次只写入一次，成片变 8 秒，撤销回 10 秒。 |
| P0　AI 逐项采纳 | 用模拟回复生成「音量 −3 dB、改第二句」两项，传入预览已就绪，两项均不能勾选，点「应用选中」仍提示等待。发送时生成一次方案，渲染时又生成新对象，应用用对象身份判断。[重算](../../client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx#L191) · [预览和应用](../../client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx#L316) · [勾选](../../client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx#L472) | 预览和应用引用同一份已校验方案。每次变更勾选都产生新候选，旧预览不允许确认。只选调音后应仅调音，字幕保持原样。 |
| P0　模板能返回 | 在原前端点「选择模板」后，编辑区只剩提示文字，区内按钮数为 0。[切换](../../client/src/pages/smartEdit/index.tsx#L392) · [页面分支](../../client/src/pages/smartEdit/index.tsx#L1023) | 模板先用工作区内的选择面板，取消或 Esc 回到刚才的选区。完整入口接通前先收起这个按钮。 |
| P1　面板状态一致 | 勾掉「时间线」后仍占 288 px。关闭属性再点「导出」，导出内容已切换但透明且无法点击。刷新后属性又打开。存的是 JSON 字符串，读取函数期望对象。[工作区](../../client/src/pages/smartEdit/index.tsx#L115) · [布局读取](../../client/src/domain/workspaceLayout/index.ts#L27) · [导出按钮](../../client/src/pages/smartEdit/index.tsx#L572) | 菜单和实际面板共用同一状态。恢复布局时解析已保存值。导出独立打开，关闭回到原布局。 |

## Editroom 最值得借鉴的 5 处界面

| 操作 | Editroom 的做法 | 独立版怎么接 |
| --- | --- | --- |
| 挑素材 | [素材库](../../../Editroom/Editroom/UI/LibraryView.swift#L41)能用文件名、场景标签和引号内的台词搜索。[缩略图](../../../Editroom/Editroom/UI/LibraryView.swift#L303)横向划过可看源帧，[源素材预览](../../../Editroom/Editroom/Model/SourcePreview.swift#L5)独立于成片播放。 | [当前素材列表](../../client/src/pages/smartEdit/components/MediaLibrary/index.tsx#L19)增加双列缩略图、角标时长、已用次数。先复用[时间线已有的缩略图和波形](../../client/src/pages/smartEdit/components/MediaVisuals/index.tsx#L26)与已有转写。移开恢复原画面，播放中仅更新小图。按 I、O 截取一段，选「插入」「覆盖」或「放到上层」。 |
| 看画面 | [窗口布局](../../../Editroom/Editroom/UI/ContentView.swift#L21)能拖动素材栏宽度和时间线高度，[顶部](../../../Editroom/Editroom/UI/ContentView.swift#L174)把工程标签、导出进度、Magic 和导出放在一排。 | 合并重复的工程名与保存状态，版本、模板、连接设置收进工程菜单。保留素材、文稿、审片三页。预览下固定播放键和时码，AI 只在需要时展开，避免遮住时间线。 |
| 调特效 | [属性面板](../../../Editroom/Editroom/UI/InspectorView.swift#L822)按片段类型提供可加的效果，添加后展开并滚到该项。每组能[单独复制、粘贴、重置和移除](../../../Editroom/Editroom/UI/InspectorView.swift#L1706)。 | 把[当前片段表单](../../client/src/pages/smartEdit/components/MultitrackProperties/index.tsx#L13)分成画面、声音和字幕，选中什么就显示什么。每个效果有开关，关掉保留数值，拖动一整次只记一步撤销。多选时支持「只粘贴调色」。 |
| 精调切点 | [时间线](../../../Editroom/Editroom/UI/TimelineCanvas.swift#L373)在片段上直接拖淡变和音量，用[斜纹块](../../../Editroom/Editroom/UI/TimelineCanvas.swift#L1545)标注转场。另有[标记和区间](../../../Editroom/Editroom/UI/TimelineCanvas.swift#L1660)、[吸附、相邻片段跟随和滑看](../../../Editroom/Editroom/UI/TimelinePanel.swift#L35)。 | 波形上显示可拖音量线，剪点处拉宽转场，M 加标记，I/O 设区间。把「停顿」「字幕有疑点」「AI 建议」做成可点标记。保留普通删除，增加波纹删除，并在确认前标出哪些画面、字幕、音乐会移动。 |
| 横竖版交付 | [导出面板](../../../Editroom/Editroom/UI/ExportSheet.swift#L119)支持全片或选区，能选音频和响度。[裁切预览](../../../Editroom/Editroom/UI/ExportSheet.swift#L643)压暗框外，可直接拖动亮框。 | 先做一次性导出取景，宽高、字幕安全区与预计时长同步显示，取消不影响母版。要逐镜跟人时，复制为独立竖版再调。当前[工程画幅](../../client/src/pages/smartEdit/components/MultitrackProperties/index.tsx#L33)直接改时间线，和导出裁切要分开。 |

### AI 结合手动操作的机会

[Editroom 在提交时读取播放头、选区和入出点](../../../Editroom/Editroom/Magic/MagicMentions.swift#L3)，也能引用素材、标记、文件夹。独立版已经有选区与素材引用，但[发给模型的播放头固定传 0](../../client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx#L271)。当前「平台竖屏版」[卡片](../../client/src/domain/editWorkflows/index.ts#L22)只[填入提示词](../../client/src/pages/smartEdit/components/WorkflowCards/index.tsx#L10)，内置助手的[四类可执行修改](../../client/src/pages/smartEdit/components/LocalEditAssistant/index.tsx#L287)不含改画幅。

建议让用户在时间线上选中一句话，点「对这段提要求」，输入「只给这句加推近，下一句回原景」。输入框显示片段名、时间范围和作用轨道。结果卡显示「第 2 句 · 画面 100% → 112% · 原声不变」，点击回放前后各一秒，可逐项取消、预览并撤销。当前能力无法执行的动作不要显示为可执行方案。显示真实变更，模型返回的原始 JSON 留在可展开的技术详情中。

## 剪辑特效的开发顺序

下面的数值是建议的试用起点。预览和最终成片需要分别验收。

| 批次 | 特效与用法 | 实现边界 |
| --- | --- | --- |
| 首批 | **重点句推近**。推近、拉远、推近停留再拉回，支持拖动焦点。口播从 100% 推到 112%，说完恢复。[ZoomMove](../../../Editroom/Editroom/Model/ZoomMove.swift#L3) · [曲线编辑](../../../Editroom/Editroom/UI/InspectorView.swift#L3506) | 缩放、位置和缓动属于片段。分割后切点两侧构图连续，素材不足时不露黑边，字幕独立排版。 |
| 首批 | **逐词字幕**。提供整句、当前词高亮、逐词显现。整句先排好位置，字出现时整行不跳。[CaptionRenderer](../../../Editroom/Editroom/Engine/CaptionRenderer.swift#L22) | 复用[词级与分段精度](../../packages/editor-core/src/timelineSpeech.ts#L37)。只有句级时码时保留整句。改字、变速、切句后重新核对词与时码，预览和[烧录字幕](../../packages/renderer/caption-ass.cjs)要一致。 |
| 首批 | **切点转场**。现有叠化增加拖动时长，再加过黑、方向擦除。独立调节画面和声音淡变，用直线、缓入、缓出、平滑四种曲线。[转场模型](../../../Editroom/Editroom/Model/Project.swift#L274) · [淡变曲线](../../../Editroom/Editroom/Model/Project.swift#L108) | 先显示实际可用的前后素材余量。叠化、擦除需要同时有两幅画面，过黑可以跨切点做。无法满足时显示可用帧数，不悄悄缩短成片或错开后续字幕。[参考实现](../../../Editroom/Editroom/Model/Project.swift#L1330) |
| 第二批 | **局部变速、定格和倒放**。为运动镜头做「正常 → 慢动作 → 恢复」，定格可配标题。[SpeedRamp](../../../Editroom/Editroom/Model/SpeedRamp.swift#L7) · [定格与倒放](../../../Editroom/Editroom/Model/EditorModel.swift#L2600) | 当前[速度和增益曲线](../../packages/renderer/runtime/automation.js#L1)作用于全局。局部变速要只影响选定片段，并明示原声、字幕和后续片段的处理方式。 |
| 第二批 | **统一画风**。先做曝光、对比度、饱和度、色温、色调和 LUT 强度，再做颗粒、羽化蒙版和画中画阴影。[调色模型](../../../Editroom/Editroom/Model/ColorGrade.swift#L3) · [遮罩及颗粒](../../../Editroom/Editroom/Engine/ClipEffects.swift#L183) | 优先支持同一组镜头批量复制和开关对比。复杂混合、绿幕、示波器、HDR 等到预览与成片色彩一致后再排。 |
| 第二批 | **对白和配乐**。波形上做独立淡变、静音与独奏，配乐遇到对白自动降低，可手调。导出前试听响度变化。[音轨控制](../../../Editroom/Editroom/UI/TimelinePanel.swift#L646) · [响度选择](../../../Editroom/Editroom/UI/ExportSheet.swift#L77) · [Premiere 自动压低配乐](https://helpx.adobe.com/premiere/desktop/add-audio-effects/adjust-volume-and-levels/automatically-duck-audio.html) | 先让用户指定对白轨和音乐轨，只改音乐。区分静音试听与正式导出，手工修改过的音量点再次生成前提示。 |

## 其他成熟工具给出的取舍

- [DaVinci Resolve 快编页](https://www.blackmagicdesign.com/products/davinciresolve/cut/)将素材连续浏览、选段、插入、叠放串在一起。素材多时，先让用户快速挑出三秒钟，再考虑复杂的素材分类。
- [Final Cut Pro 的片段连接](https://support.apple.com/zh-cn/guide/final-cut-pro/ver7a77ef9e/mac)允许配图跟着主片段走，也允许暂时保留原位置。删一句话时，跟着人声走的配图和要卡拍的音乐应能选择不同处理方式。
- [Premiere 的自动重构图](https://helpx.adobe.com/in_hi/premiere/desktop/add-video-effects/commonly-used-effects/add-auto-reframe-effect-to-a-sequence.html)会生成目标画幅的序列副本。独立版先实现拖框导出，待多时间线保存和撤销可靠后，再做逐镜智能跟随。

## AI 与文字剪辑的参考做法

| 产品 | 官方可核对的操作 | 可借鉴的交互 |
| --- | --- | --- |
| Descript | 在 AI 回复下点 `Revert`，工程回到该轮编辑前，之后的手工修改也可能一并撤销。[Undo changes made by Underlord](https://help.descript.com/ai-assistant/revert) | 在每轮回复旁提供回退入口，确认前列出会被撤销的后续修改。 |
| ChatCut 桌面版 | 让 AI 复制出 A、B 两版，只替换 B 版开头 5 秒，再切换时间线全屏对比。[Pancake Timeline & Focus Mode](https://chatcut.io/docs/pancake-timeline) | 标出两版不同的片段，切换时从同一位置播放，方便比较开场节奏。 |
| ChatCut 桌面版 | 点转写稿中的词可定位到词首。选词按 `Delete`，会剪掉所选轨道的对应片段并合拢空隙。[Transcript and Captions](https://chatcut.io/docs/transcript-and-captions) | 选词时同步高亮时间线范围，分开显示「只改文字」和「剪掉片段」。 |
| Descript | 英文转写中的口头禅可逐处试听，开启 `Avoid harsh cuts` 可跳过易误剪相邻词的位置。[Filler words](https://help.descript.com/script-editing/filler-words) 词的起止位置可另在 [The wordbar](https://help.descript.com/script-editing/the-wordbar) 对照波形拖动校正。 | 让用户连听剪点前后一句，若吞字可直接拖动切点再听，确认后再删。 |
| CapCut 桌面版 | 选中片段，开启自动重构图，选择目标画幅，调整防抖和镜头移动速度后应用。[Auto Reframe Video Instantly](https://www.capcut.com/tools/auto-reframe) | 横转竖时叠加取景框，循环预览人物移动的一段，调好跟随速度再应用。 |

## 移植与验证边界

- **技术落点。** Editroom 是原生 Mac 工程。独立版保留 React、Tauri 和现有媒体管线。先扩展[时间线片段结构](../../packages/editor-core/src/timeline.ts#L13)，再让[预览和导出共用的合成逻辑](../../packages/renderer/timeline.cjs#L74)读取同一份效果参数。加效果后要检查[简化导出条件](../../packages/renderer/timeline.cjs#L40)与[缓存标识](../../packages/renderer/timeline-cache.cjs#L4)，防止预览有、成片没有。现有多轨验证为 30 fps、最多 8 轨、100 个片段，预览长边上限 720 像素。[校验与预览](../../packages/renderer/timeline.cjs#L10) 不能据此推断实机 4K 播放性能。
- **复用边界。** [Editroom 本地许可证](../../../Editroom/LICENSE)采用 [MIT](https://opensource.org/license/mit)。若直接复用代码或其中实质部分，应保留原版权和许可声明。第三方组件另查[工程说明](../../../Editroom/README.md#license)。本次只参考设计与交互，未拷入 Editroom 代码或资源。
- **本次证据。** 在隔离副本中构建原前端，用无头 Chromium 验证模板和布局。用两句字幕、300 帧的合成工程验证候选、导出面板、时间线切换和撤销，保存与打开使用内存模拟桥接，AI 组件使用模拟模型回复和就绪信号。文稿、版本、工作流、布局、素材库 5 组共 19 项纯逻辑测试通过。未运行 Editroom 或独立版原生应用，未实际写入用户工程、调用真实模型、渲染视频或试听。
