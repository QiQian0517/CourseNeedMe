## CourseNeedMe v2.6.0

### 长期记忆、工作流与快速响应可独立使用

[对比 v2.5.0](https://github.com/QiQian0517/CourseNeedMe/compare/v2.5.0...v2.6.0)

- **长期记忆**保存偏好和技巧，支持跨重启复用。工作流（SKILL）支持标准 SKILL.md，可只写操作指南，也可附带可执行流程。快速响应负责在本机监听事件并及时执行动作。
- **独立控制**。三项拓展分别提供侧栏、开关和 AI 写入权限。升级前已关闭学习功能的用户，升级后三项仍关闭。HTTP 和 MCP 工具目录按新入口组织，保留旧版 HTTP 调用兼容。建议重新复制 AI 接入提示词。
- **侧栏与拓展设置**。AI 控制和拓展固定在顶部，设置和收起固定在底部。空间不足时，多出的拓展收入更多菜单。关闭拓展也能进入齿轮设置。旧版网页兼容关闭时隐藏地址栏按钮，启用站点兼容时刷新页面。
- **视频理解**。视频、下载和转写合并为一个入口。至少下载一款模型才能开启，缺少模型时齿轮标黄。删除最后一款模型会关闭拓展并停止相关任务，保留转写记录。
- **硬件加速**。可按平台单独删除本应用安装的 CUDA、DirectML 或 Core ML 运行库，保留驱动、模型和记录。删除当前选用的后端后切回自动模式。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.6.0/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.6.0/docs/asr-hardware.md)

### 授权与隐私

浏览记录仅供搜索和查看。系统级权限、设备选择等仍可能要求本人操作。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.6.0/CourseNeedMe-2.6.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.6.0/CourseNeedMe-2.6.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.6.0/CourseNeedMe-2.6.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.6.0/CourseNeedMe-2.6.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.6.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.6.0/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，开启「视频理解」，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
