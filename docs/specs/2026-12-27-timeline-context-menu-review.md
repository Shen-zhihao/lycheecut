# 视频轨与音轨右键菜单调研

2026-12-27 · LycheeCut（荔剪） · 多轨时间线

**第一优先级是让用户在点命令前就知道会改到什么。** 在当前独立版右击 A1 联动原声，选「移除片段」，V1 的对应画面也会被移除。独立配乐的同名操作只移除音乐。建议先拆开这两种菜单，再把现有特效、音量和转场能力放到手边。

## 当前软件实测

在临时副本中构建前端，用无头 Chromium 打开「展开多轨」。测试工程有 10 秒有声视频、两句字幕、两段独立配乐。两段配乐分别占第 0～2 秒和第 4～6 秒。工程读写、素材和媒体就绪消息用现有测试桥接模拟，检查的是实际前端菜单、确认框与保存载荷。没有操作真实工程或调用模型。

| 右击位置 | 观察到的结果 | 影响与建议 |
| --- | --- | --- |
| V1 视频、A1 联动原声、A2 独立配乐 | 三处均显示相同的七项命令，包括按播放头分割、移除、波纹删除、闭合前方间隙、打开属性、向 AI 提要求和复制到轨尾。[片段菜单](../../client/src/pages/smartEdit/components/EditorTimeline/index.tsx#L922) | 右键命中时保留轨道行类型和联动状态。原声行优先给声音操作，视频行优先给画面操作。 |
| A1 原声片段 | 点击「移除片段」后，保存载荷只剩两个音乐片段。撤销一次，画面和原声恢复。再移除 A2 第一段音乐，视频与第二段音乐保留。[原声行生成](../../client/src/pages/smartEdit/lib/timelineRows/index.ts#L52) · [移除逻辑](../../client/src/pages/smartEdit/hooks/useMultitrack.ts#L204) | A1 与 V1 共用片段 ID。当前可把联动删除明确写成「移除画面和原声」，并从原声菜单首层移走。保留一步撤销，源文件不受影响。 |
| 播放头在第 0 帧，右击片段中部 | 右击未改变播放头。「在播放头分割」仍可点击，随后提示边界无效，片段数保持为 1。[点击处理](../../client/src/pages/smartEdit/components/EditorTimeline/index.tsx#L478) · [分割调用](../../client/src/pages/smartEdit/index.tsx#L605) · [边界检查](../../packages/editor-core/src/timeline.ts#L182) | 首项提供「在此处分割」，显示鼠标时码。保留「在播放头分割」，目标帧无效时提前置灰。 |
| A2 两段音乐之间、最后一段之后 | 右击中间 2 秒空隙直接弹出「确认波纹操作」，清楚列出音频轨前移、视频轨不动。取消没有写入。右击末尾没有自定义菜单。[间隙命中](../../client/src/pages/smartEdit/components/EditorTimeline/index.tsx#L486) · [确认面板](../../client/src/pages/smartEdit/components/TimelineActions/index.tsx#L136) | 保留现有影响说明，先让用户选择「闭合此间隙」「粘贴到此处」或「添加轨道」。末尾没有下一段时不显示闭合。 |
| 轨头 | 视频轨头有锁定、隐藏画面、原声静音、加轨、排序和删除空轨。独立音轨头有静音、独奏等。联动原声轨头有按钮，右击未弹自定义菜单。[轨头分支](../../client/src/pages/smartEdit/components/TrackHeader/index.tsx#L44) | 给联动原声轨头提供「整轨原声静音／独奏／定位关联视频轨」。锁定时写明锁定范围。 |
| 淡入手柄、标尺和字幕 | 右击音频淡入手柄弹普通片段菜单。标尺没有自定义菜单。字幕已有编辑、删除、定位三项。[手柄](../../client/src/pages/smartEdit/components/EditorTimeline/components/ClipControls/index.tsx#L118) · [标尺](../../client/src/pages/smartEdit/components/EditorTimeline/index.tsx#L655) | 让手柄、切点先于片段响应。标尺提供标记、入点、出点和循环。 |
| 锁定 V1 后的联动原声 | 分割、移除、波纹、闭合和复制到轨尾均置灰，属性和「对这段提要求」可打开。[锁轨策略](../../client/src/pages/smartEdit/lib/timelineInteraction/index.ts#L95) | 保留只读查看能力。AI 即使在锁定前生成建议，写入时也应按最新锁定状态复核。 |

## 专业剪辑工具怎么分配命令

以下为明确出现右击或 macOS Control 点按的例子。Editroom 按本地源码 `31c3b3b` 复核，其余产品依据原厂手册或教程。不同版本、页面和所选对象可能改变菜单，本表不声称覆盖所有版本。

| 产品与对象 | 可核实的交互 | 适合借鉴的细节 |
| --- | --- | --- |
| Editroom · 视频与音频片段 | [片段菜单源码](../../../Editroom/Editroom/UI/TimelineCanvas.swift#L1210)根据点击对象和选区提供分割、合并、分离声音、定位素材、定格、倒放和倍率。相邻画面才有前后转场，音频片段另有电平均衡。 | 右击已选组内的片段保留选区，点组外改选目标及关联对象。播放头在片段外时分割不可用。 |
| Editroom · 属性和调色 | [复制与粘贴](../../../Editroom/Editroom/UI/TimelineCanvas.swift#L1277)区分整套属性和仅调色。多选粘贴显示涉及的数量。[内部剪贴板](../../../Editroom/Editroom/Model/EditorModel.swift#L2725)将效果与片段分开。 | 让用户能只复制调色，保留每段单独调好的音量与时码。 |
| Editroom · 轨头和空隙 | [轨头](../../../Editroom/Editroom/UI/TimelinePanel.swift#L674)支持改名、清除名称、增删轨。音轨可指定遇到哪一轨压低，以及压低 6、12、18 或 24 dB。[空隙](../../../Editroom/Editroom/UI/TimelineCanvas.swift#L1294)区分闭合当前空隙和本轨全部间隙。 | 例如让配乐只避让对白，环境音不触发。片间空隙与片尾空白给不同选择。 |
| Premiere · 音画关联与变速 | [单个片段解除链接、多选后重新链接](https://helpx.adobe.com/ee/premiere-pro/how-to/create-edit-sequence.html)。[速度与持续时间](https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-speed/change-clip-speed-using-the-speedduration-option.html)入口包含倒放和是否移动后续片段。 | 把「改本段速度」和「后续片段要不要跟着移动」放在同一次操作里决定。 |
| Premiere · 切点、轨名和批量属性 | 右击[片尾或所选剪辑点](https://helpx.adobe.com/ph_fil/premiere-pro/how-to/premiere-pro-add-transitions-cc.html)可应用默认转场。右击[轨道名称](https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/rename-tracks.html)可改名，右击[目标片段](https://helpx.adobe.com/in_hi/premiere-pro/how-to/copy-paste-effects.html)可粘贴属性。 | 给高频动作直接入口。右击已有转场和右击普通片段分别处理。 |
| DaVinci Resolve 20 · 音轨和音频片段 | [官方入门指南](https://documents.blackmagicdesign.com/UserManuals/DaVinci-Resolve-20-Beginners-Guide.pdf#page=172)第 2、3 课列出从轨头添加轨道、调整音轨顺序，以及多选音频后从片段操作进入电平归一化。即使联动选中了视频，归一化只改声音。 | 区分联动选区和单个命令的实际作用范围。不要因音画相连就让纯音频命令改变画面。 |
| DaVinci Resolve 20 · 转场 | [同一手册第 2 课](https://documents.blackmagicdesign.com/UserManuals/DaVinci-Resolve-20-Beginners-Guide.pdf)说明右击时间线转场可创建预设、改变转场相对切点的对齐位置。 | 想要居中叠化时，先看切点两侧可用余量，无法居中再提供靠左或靠右的方案。 |
| Final Cut Pro · 手柄和角色 | Control 点按[音频淡变手柄](https://support.apple.com/zh-cn/guide/final-cut-pro/ver39580fed/mac)选择线性、S 曲线、+3 dB 或 −3 dB。Control 点按[所选片段](https://support.apple.com/zh-cn/guide/final-cut-pro/verb71cbb80/mac)可分配音频或视频角色。 | 在手柄上直接改变曲线。对白、环境音、配乐等用途可由用户赋予，不靠文件名猜测。 |
| Kdenlive · 间隙 | [编辑手册](https://docs.kdenlive.org/en/cutting_and_assembling/editing.html)明确写出右击片间空白移除间隙，并提醒仅移动当前轨可能打乱多轨同步。 | 你的软件已有移动影响确认，建议继续保留。 |

## CapCut、剪映和 ChatCut 的桌面端证据

| 产品与位置 | 右键操作 | 官方文档 |
| --- | --- | --- |
| CapCut PC/Mac 视频片段 | 提取音频、按场景分割 | [桌面版教程](https://www.capcut.com/resource/capcut-desktop-tutorial) · [按场景分割](https://www.capcut.com/resource/split-a-video-at-scene-changes-in-capcut-then-check-every-cut) |
| CapCut 多选片段 | 创建复合片段 | [批量修剪片段](https://www.capcut.com/resource/how-to-trim-all-clips-at-once-in-capcut) |
| CapCut 音乐片段 | 自动标记节拍 | [照片配乐卡点](https://www.capcut.com/resource/how-to-make-a-photo-slideshow-synced-to-music-in-capcut) |
| 剪映专业版 · 音频轨道 | 生成同步字幕，未指明轨头或片段 | [智能字幕](https://www.jianying.com/pc/features/smart-captions/) |
| 剪映专业版 · 多机位 | 轨道可选「仅切换视频画面」，已切片段可改机位 | [多机位与多时间线](https://www.jianying.com/pc/features/multicam-timeline/) |
| ChatCut 视频片段 | 定位源素材、粘贴效果、分离音频。分离前提示会移除相应交叉淡化。检测场景切点限单选 | [片段菜单与场景检测](https://chatcut.com.cn/zh/docs/timeline) |
| ChatCut 含对白的音视频 | 增强人声、恢复原始音频 | [隔离说话人声](https://chatcut.io/docs/timeline) |
| ChatCut 剪辑点 | 素材有余量时，可分别或同时加画面叠化、音频交叉淡化。连续源素材还可移除分割点 | [速度、特效和转场](https://chatcut.com.cn/zh/docs/timeline) |
| ChatCut 空白区 | 粘贴、全选、适配视图、重置轨高、删除空轨 | [时间线](https://chatcut.io/docs/timeline) |
| ChatCut 轨头 | 改名、配置按钮、录旁白（音轨）。确认删轨会连带删除片段 | [轨头右键菜单](https://chatcut.com.cn/zh/docs/timeline) |

国内剪映与 CapCut 分开核对。本次从剪映官方页面能确认音频轨道和多机位场景的右击方式，无法据此还原所有轨头命令。未从这三款产品的上述资料确认右击空白直接闭合间隙。

## 建议的首版菜单

以下是给独立版的设计建议。先让同一操作只有一套行为，菜单和属性面板复用相同的校验、预览和撤销逻辑。

| 右击对象 | 首层优先展示 | 需要新能力后再开放 |
| --- | --- | --- |
| 视频片段 | 在此处分割、在播放头分割、定位源素材、构图与运动、变速与定格、复制或粘贴效果、对这段提要求、移除画面和原声 | 分离音频、按场景切分、保时长替换、批量粘贴到选中片段 |
| 联动原声片段 | 调整本段原声音量、独立声音淡变、对白增强与降噪、定位对应画面。把影响画面的操作放进明确标为「音画一起编辑」的子菜单 | 仅静音此段原声并可原值恢复、分离为独立音频、重新链接 |
| 独立音频片段 | 在此处分割、片段音量、淡入淡出、均衡与降噪、音乐卡点、配乐压低、复制音效、移除音频、波纹删除 | 多段电平归一化、选定对白轨触发闪避、独立音轨转写 |
| 视频轨头 | 锁定、隐藏画面、整轨原声静音、上移和下移、添加轨道、删除空轨 | 重命名、按点击位置插入同类轨、轨高与颜色 |
| 音频轨头 | 静音、独奏、锁定、上移和下移、添加音轨、删除空轨。联动原声行只显示对应轨道的动作 | 录旁白、轨道增益、指定闪避来源 |
| 片间空隙 | 闭合此间隙并显示时长、在此添加标记、添加轨道。片尾空白省略闭合动作 | 粘贴到此处、闭合本轨全部间隙并预览影响 |
| 剪辑点和手柄 | 相邻视频显示叠化、过黑、擦除；相邻独立音频显示交叉淡化；淡变手柄显示曲线和重置 | 等价连续片段无损合并、保存转场预设 |
| 标尺与字幕 | 标尺提供标记、入点、出点和循环。字幕保留编辑、定位、删除字幕，与文稿删句清楚区分 | 批量校对、选区送入 AI |

### 实施顺序和容易误判的边界

1. **先修作用范围。** [右键状态](../../client/src/pages/smartEdit/components/EditorTimeline/index.tsx#L227)目前只存屏幕坐标和片段。建议增加行类型、轨道 ID、联动状态、点击时的时间线帧与命中位置。视频、联动原声、独立音频即使片段 ID 相同，也应能给出不同菜单。右击不自动跳播放头，不直接写工程。优先识别手柄和转场，再识别片段和间隙。
2. **随后接已有功能。** [画面运镜和风格](../../client/src/pages/smartEdit/components/MultitrackProperties/components/VisualEffects/index.tsx#L26)、[局部变速和定格](../../client/src/pages/smartEdit/components/MultitrackProperties/components/PlaybackEffects/index.tsx#L26)、[声音淡变和均衡](../../client/src/pages/smartEdit/components/MultitrackProperties/components/AudioEffects/index.tsx#L33)和[效果复制](../../client/src/pages/smartEdit/components/MultitrackProperties/components/InspectorSection/index.tsx#L75)已有实现。音乐卡点需[预选所点的独立音频并检查可用范围](../../client/src/pages/smartEdit/components/BeatCuts/lib/beatAnalysis/index.ts#L10)。曲线变速不能当作任意倍率及持续时间编辑，片段音量也不能当作多段响度归一化。
3. **再做音画分离与多选。** Editroom 的[分离动作](../../../Editroom/Editroom/Model/EditorModel.swift#L2393)解除现有链接。独立版的原声是画面片段的派生行，[渲染端目前要求音频轨对应音频素材](../../packages/renderer/timeline.cjs#L33)。需要先定义如何独立引用原声、如何停止视频原声重复播放、如何保持原入点与淡变、如何撤销和重开。当前[配乐压低](../../packages/renderer/clipRender.cjs#L207)由混合信号触发，指定某条对白轨还需扩展。当前[单选模型](../../client/src/pages/smartEdit/hooks/useMultitrack.ts#L35)也要先扩展，才能支持批量命令。

### 建议验收

- 右击 A1 联动原声做声音调整，V1 的素材、入点和时长不变。涉及画面的删除写明范围，取消无写入，确认后一步撤销。
- 播放头停在 2 秒，右击 7 秒。「在此处分割」切 7 秒，「在播放头分割」切 2 秒。缩放、滚动和变速后仍按实际帧定位。任务不可用时说明原因。
- 右击真正的片间空隙显示长度，右击片尾不误闭合。主轨确认框继续列出移动轨、保留轨、字幕和标记的变化。[波纹编辑逻辑](../../client/src/pages/smartEdit/lib/timelineInteraction/ripple.ts#L16)
- 多选时右击选区内保留多选，点外部换选。锁轨、离线、素材余量不足、跨类型粘贴和 AI 候选预览中都要重查可用操作。菜单打开后切换时间线应关闭旧菜单。
- 右键、键盘菜单键或 Shift+F10 可打开，Esc 和点外部可关闭，窄窗口和右下角自动避让。打开「对这段提要求」只带入选区，不自动发请求、不扩大 MCP 权限。

本次只增加这份调研文档。竞品未逐一安装实测，独立版未验证真实原生鼠标菜单、真实音频回放或成片导出。
