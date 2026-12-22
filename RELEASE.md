## CourseNeedMe v2.3.1

- macOS 默认使用 sRGB 合成画面，让 CSS 色值、录屏取样和工作流颜色触发使用相同的色彩空间。此设置仅作用于应用，不会修改显示器设置。需要其他色彩空间时可显式传入 Chromium 的 `--force-color-profile` 参数。
- 颜色监听优先处理按顺序到达的订阅帧，丢弃与待处理帧重叠的备用截图，降低重复触发风险。
- 预录片段以录制器实际调用启动的时刻为基准，扣除首帧处理和进程通信造成的计时偏差。播放设备和采集管线仍可能引入延迟。
- 修复新标签页冷启动慢时，AI 地址栏动画结束后可能误报标签页已变化的问题。用户切换标签页或暂停时仍取消跳转。
- 脚本执行计时从沙箱初始化后开始，避免较慢机器把初始化时间计入脚本预算。脚本中断限制和外层超时保护仍然生效。
- 修复通过独立 Electron 测试入口启动时 macOS 找不到图标的问题。验证 JPEG 证据时先转换到 sRGB。
- Apple M5 开发版已验证 SenseVoice 和 Whisper tiny 的 Core ML 推理。具体计算单元由系统分配。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.3.1/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.3.1/docs/asr-hardware.md)

### 授权与隐私

拓展下载、密码箱和浏览记录均需分别授权。浏览记录仅供搜索和查看。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.1/CourseNeedMe-2.3.1-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.1/CourseNeedMe-2.3.1-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.1/CourseNeedMe-2.3.1-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.1/CourseNeedMe-2.3.1-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.3.1/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.3.1/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
