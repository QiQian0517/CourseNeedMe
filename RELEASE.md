## CourseNeedMe v1.0.0

在左侧打开网页，右侧点「下载视频」或「转为文字」。支持直链、HLS 和静态 DASH，也可以直接转写本机文件。

### 选择安装包

- Windows x64 请下载 `win-x64.exe`。
- Linux x64 请下载 `linux-x86_64.AppImage` 并赋予执行权限。
- macOS 的 Apple 芯片请下载 `mac-arm64.dmg`，Intel 芯片请下载 `mac-x64.dmg`。

### 第一次转写

1. 在「设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 如果没有 FFmpeg，在设置中指定已有程序，或单独下载转写解码器。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
