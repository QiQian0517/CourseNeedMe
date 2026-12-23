## CourseNeedMe v2.5.0

### 页内弹窗与 AI 权限管理

与 [v2.4.0 相比](https://github.com/QiQian0517/CourseNeedMe/compare/v2.4.0...v2.5.0)，这次主要解决两件事。网页弹窗出现后，AI 能继续操作。遇到敏感步骤时，用户可以只批准当前请求。

- **网页弹窗留在标签页内**。提示、确认、文本输入、常见下拉选择、日期时间、颜色、离页确认、打印和网站权限请求接入页内界面。AI 继续使用快照、截图、点击和键盘工具。用户审批窗口独立显示，AI 不能替用户点确认。
- **本地文件上传**。页内选择器支持输入路径、浏览目录和多选。可以只允许一次选择与提交。网站可能立即上传，撤销授权无法收回已提交的文件。
- **17 项权限集中管理**。在「AI 控制 → 权限管理」展开风险说明。新配置的 16 项常规权限默认询问，可分别关闭、询问或允许，也可批量调整。点总开关的叉恢复批量调整前的设置。单独调整常规权限后退出批量模式。选择跨重启保留。
- **按操作审批**。普通请求可以始终拒绝、仅拒绝本次、允许一次或改为始终允许。持续授权需要再次确认。摄像头和麦克风独立审批，同时申请时两项均需通过。位置、剪贴板、设备、网络、历史记录、拓展和模型等也可单独管理。
- **密码和登录**。分别设置已保存密码、AI 提供的密码和邮箱、手机号或第三方登录。人机验证默认禁止，只能改为每次询问，不受批量设置影响。第三方登录和人机验证依靠提示词约束，不能强制阻止普通网页操作。网站要求本人完成的验证仍由用户接管。
- **HTTP 与 MCP**。通过 `app_status.permissions` 查询设置。收到 `APPROVAL_PENDING` 后每两秒用 `approvalId` 查询结果，避免重复提交。可用 `abandon` 放弃等待。建议重新读取接入说明。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.5.0/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.5.0/docs/asr-hardware.md)

### 授权与隐私

浏览记录仅供搜索和查看。系统级权限、设备选择等仍可能要求本人操作。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.5.0/CourseNeedMe-2.5.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.5.0/CourseNeedMe-2.5.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.5.0/CourseNeedMe-2.5.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.5.0/CourseNeedMe-2.5.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.5.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.5.0/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
