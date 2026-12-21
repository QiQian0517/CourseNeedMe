## CourseNeedMe v1.0.2

### macOS 启动修复

- 修复 macOS 应用包签名不完整导致的启动失败。Apple 芯片和 Intel 版本都采用临时签名，构建时会验证签名完整性。应用未经 Apple 公证，首次打开时仍可能出现系统提示。
- 增加 macOS 中英文语音测试，并验证中文视频下载后能从下载记录转为文字。
- Windows 和 Linux 同步更新至 1.0.2，功能与 1.0.1 一致。四个平台均内置 FFmpeg 8.1.4 转写解码器。

### 选择安装包

- Windows x64 请下载 `win-x64.exe`。
- Linux x64 请下载 `linux-x86_64.AppImage` 并赋予执行权限。
- macOS 的 Apple 芯片请下载 `mac-arm64.dmg`，Intel 芯片请下载 `mac-x64.dmg`。

### 第一次转写

1. 在「设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 设置顶部确认内置 FFmpeg 和所选模型均已就绪。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
