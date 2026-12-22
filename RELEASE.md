## CourseNeedMe v2.3.0

本次更新将视频理解、图形与空间操作、自我学习和长期记忆整合到右侧「拓展」。可以逐项开启或关闭。

- **自我学习和长期记忆**　独立保存笔记与可复用工作流。支持检索、分类、修改、版本回滚和跨重启保留。工作流可以监听页面事件、区域变化和颜色，按条件执行、计时和提取结果。短暂画面可能漏采。
- **网页与画布**　支持连续曲线路径、画布区域分析、场景筛选和视角调整。具体能力取决于网页组件。
- **截图和音视频**　新增坐标网格、拼图、录制、截取音视频片段及按需取帧。
- **本地语音识别**　可选 Windows DirectML、Windows/Linux CUDA 或 macOS Core ML，失败后自动使用 CPU。可选运行库从 PyPI 按需安装，需 Python 3.10–3.12 和 pip。CUDA 另需 CUDA 12 与 cuDNN 9。Windows DirectML 已验证 SenseVoice 和 Whisper tiny，其他模型及 CUDA、Core ML 仍待实机验证。小模型使用 CPU 可能更快。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.3.0/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.3.0/docs/asr-hardware.md)

### 授权与隐私

拓展下载、密码箱和浏览记录均需分别授权。浏览记录仅供搜索和查看。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.0/CourseNeedMe-2.3.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.0/CourseNeedMe-2.3.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.0/CourseNeedMe-2.3.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.0/CourseNeedMe-2.3.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.3.0/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
