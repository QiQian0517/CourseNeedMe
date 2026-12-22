# Dev 转写硬件加速

在「拓展 → 视频理解 → 设置 → 转写模型 → 硬件加速」选择自动、仅 CPU 或指定后端。自动模式仅尝试已经安装的运行库。Windows 按 DirectML、CUDA 顺序尝试。选择安装按钮后会切换到对应后端。使用六款现有模型的原始文件，模型仍需单独按需下载。

CPU 路径使用随应用安装的 sherpa-onnx。可选硬件路径要求系统能够从 PATH 启动 Python 3.10–3.12 和 pip，Windows 使用 python.exe，其他平台使用 python3。程序从 PyPI 安装固定版本的 ONNX Runtime 1.22.0、NumPy 1.26.4 和 kaldi-native-fbank 1.22.3 到用户配置的 asr-runtime 目录。没有匹配的二进制包时无法安装，仍可选 CPU。硬件转写使用独立进程，音频通过本机管道传递。首次推理分析执行记录，指定后端没有实际执行节点、进程退出或超时会重试当前片段。切换、取消和退出时释放进程，空闲十分钟后释放模型。

| 环境 | 后端 | 验证范围 |
| --- | --- | --- |
| Windows | DirectML | RTX 3060 Laptop 所在电脑运行 SenseVoice 和 Whisper tiny，通过 |
| Windows / Linux | CUDA | 依赖本机 CUDA 12 和 cuDNN 9，未实机验证 |
| macOS | Core ML | Apple M5、macOS 26.6.2、Python 3.12 开发版验证 SenseVoice 和 Whisper tiny，通过。系统决定具体计算单元 |

SenseVoice 使用混合推理，Whisper 加速编码器并保留 CPU 解码。量化模型可能有大量 CPU 计算。硬件路径独立提取特征和解码，输出与 CPU 可能存在差异。其余四款 Whisper 尚未逐一实测。

开发者在 Apple M5 上提供的 v2.3.0 Dev 复测记录中，SenseVoice 和 Whisper tiny 分别执行了 287 和 29 次 Core ML 节点。两款模型都通过取消、无效运行库回退及设置保存检查。终端复测时请保证 python3 优先使用受支持版本，系统 Python 3.9 不适用。该记录不代表其他四款模型或正式安装包的实测结果。

## 复测

安装运行库并准备 tests/fixtures 下的模型和音频后，运行 `npm run build` 和 `npm run test:asr:hardware`。可用 CNM_TEST_PROVIDER 指定 directml、cuda 或 coreml。测试使用隔离配置，切换实际设置控件、识别中文和英文、取消长音频、模拟无效运行库并核对回退文本和偏好保存。

Windows 最后一轮端到端耗时，单位毫秒。包含解码与轮询开销，短样本不能推算长视频性能。

| 样本 | DirectML 首次 / 复用 | CPU 首次 / 复用 |
| --- | --- | --- |
| SenseVoice 中文约 5.5 秒 | 5047 / 516 | 1687 / 392 |
| Whisper tiny 英文约 3.8 秒 | 2271 / 428 | 961 / 345 |

首次推理 DirectML 分别记录 5739 和 417 次后端节点执行。此数字不能换算成 GPU 占比或加速倍数。
