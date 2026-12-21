## CourseNeedMe v1.1.0

### 新功能

- 地址栏支持历史记录补全。点击右侧的历史记录按钮，可按时间、标题或网址筛选并清除记录。
- 新增无痕标签页，使用独立的浏览会话。下载到磁盘的文件仍会保留。
- 新增可选的本机密码保存与填充，可在设置中管理。无痕页不使用密码库。
- 转写模型支持单独删除。删除当前模型后会自动选用其他已下载模型，已有转写记录会保留。
- 更新应用图标，精简工具栏和转写提示。四个安装包均内置 FFmpeg 转写解码器。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

### 第一次转写

1. 在「设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
