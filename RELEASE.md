## CourseNeedMe v2.0.0

### AI 控制与视频阅读

- 在右侧「AI 控制」中手动开启本机 HTTP / MCP 服务，复制接入提示词即可连接本机 AI 工具。端口被占用时自动切换。
- 支持浏览普通标签页、按行读取表格、跨标签查找、点击和输入。可以读取字幕、控制内嵌播放器、按时间或场景截帧，先看拼图，再取单帧。
- 新增本机密码箱管理，支持多个域名与描述。AI 填充须单独授权，可选择单次或完全授权。

### 片段转写与检索

- 网页视频、下载记录和本地文件可直接指定转写区间，保留原视频时间戳。
- 支持多关键词、相关句和上下文检索。AI 控制页显示筛选前后的正文 Token 数。
- 有时间信息的 HLS、DASH 任务可保留已完成区间，失败后补齐缺段。四个安装包均内置 FFmpeg。

### 授权与隐私

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.0.0/CourseNeedMe-2.0.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.0.0/CourseNeedMe-2.0.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.0.0/CourseNeedMe-2.0.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.0.0/CourseNeedMe-2.0.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

### 第一次转写

1. 在「设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
