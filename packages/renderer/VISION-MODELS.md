# 本地视觉组件来源

| 组件         | 权重来源                                                                                            | 版本                                                                                      | 按需下载         |
| ------------ | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------- |
| 精细人像     | [Xenova/modnet](https://huggingface.co/Xenova/modnet)                                               | MODNet FP32                                                                               | 25.9 MB          |
| 前景物体     | [BritishWerewolf/U-2-Netp](https://huggingface.co/BritishWerewolf/U-2-Netp)                         | U²-Netp                                                                                   | 4.6 MB           |
| 中文图文检索 | [Xenova/chinese-clip-vit-base-patch16](https://huggingface.co/Xenova/chinese-clip-vit-base-patch16) | [OFA-Sys Chinese CLIP](https://huggingface.co/OFA-Sys/chinese-clip-vit-base-patch16) INT8 | 191 MB，包含词表 |

下载清单在 [visionModels.cjs](visionModels.cjs)。三项模型权重都由桌面按需向相应发布页获取，并按固定提交、文件大小和 SHA-256 校验。权重不存放在源码仓库，也不随应用打包。两个 MCP 入口只读取当前用户的已安装模型。

MODNet 和 U²-Netp 的上表发布页标注 Apache-2.0。中文图文检索的发布页及基模型页在本次核对时未标注明确的权重许可证。需要公开分发其权重或用于依赖明确授权的商业交付时，请先向发布方确认。ONNX Runtime 的许可证与模型权重的条款各自独立。

推理引擎为 [ONNX Runtime 1.24.3](https://github.com/microsoft/onnxruntime/tree/v1.24.3) 的 CPU 运行时。复制原生引擎的运行资源时保留 [MIT 许可证](ONNXRUNTIME-LICENSE.txt)。相关依赖与其他通知请参考上游 [ThirdPartyNotices.txt](https://github.com/microsoft/onnxruntime/blob/v1.24.3/ThirdPartyNotices.txt)。
