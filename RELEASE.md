## CourseNeedMe v2.8.0

[对比 v2.7.0](https://github.com/QiQian0517/CourseNeedMe/compare/v2.7.0...v2.8.0) · [接入与计数规则](https://github.com/QiQian0517/CourseNeedMe/blob/v2.8.0/docs/learning.md)

### 升级后首次连接

AI 服务启动时默认要求查阅和更新长期记忆、查阅 SKILL。已有自动化脚本请先调用 `app_status`，按剩余步数完成到期项目，再执行原任务。可在对应拓展设置中分别关闭首次强制或调整间隔。

### 本次更新

- **长期记忆**　开启拓展即可写入。读取和写入各自每 200 步检查一次，主动完成后独立重计。工作流内部步骤不计入。
- **工作流（SKILL）**　默认每 500 步查阅一次。无匹配结果也能继续，不要求执行。两项检查同时到期时，读写和查阅可以任意排序。
- **鼠标与链接**　`browser_click` 和 `browser_open` 可传 `realClick: true`，让鼠标移动到目标后按下、松开。链接按网页自身逻辑打开。默认模式保留原行为，并为匹配链接显示点击动画。
- **显示设置**　AI 新建页面默认使用 2560 × 1440，可改为固定比例、其他分辨率或跟随窗口。
- **界面修复**　打开大量标签并选中最右侧时，仍能使用新建和无痕按钮。开始页与设置页统一显示版本号和 GitHub 入口。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.8.0/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.8.0/docs/asr-hardware.md)

### 授权与隐私

浏览记录仅供搜索和查看。系统级权限、设备选择等仍可能要求本人操作。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.8.0/CourseNeedMe-2.8.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.8.0/CourseNeedMe-2.8.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.8.0/CourseNeedMe-2.8.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.8.0/CourseNeedMe-2.8.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.8.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.8.0/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，开启「视频理解」，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
