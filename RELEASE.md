## CourseNeedMe v2.7.0

### 插件库、独立安装与热插拔

[对比 v2.6.0](https://github.com/QiQian0517/CourseNeedMe/compare/v2.6.0...v2.7.0) · [插件开发与发布协议](https://github.com/QiQian0517/CourseNeedMe/blob/v2.7.0/plugins/README.md)

**升级提示**　旧版网页兼容已从安装包移出。需要播放 Flash 或本地 SWF 时，在「拓展 → 搜索」下载旧版网页兼容，再到「已下载」手动开启。以前的站点设置会保留。

- **三个入口**。「已下载」管理本机插件，「搜索」浏览官方或自建插件库，「导入」接收 GitHub 链接、插件库地址及本机目录。视频理解、图形与空间理解、长期记忆、工作流和快速响应仍为原生拓展，可关闭但不能单独删除。
- **热插拔**。复制插件文件夹后自动识别。普通网页脚本和样式在声明的网站范围内运行，关闭脚本可能刷新相关网页。删除会将整个插件文件夹移至回收站。
- **公开插件库**。支持自建索引和聚合其他仓库，按名称、作者、关键词或简介搜索。后台刷新目录，保留缓存，网络慢时仍可切页。下载显示进度并可取消。
- **版本和依赖**。使用三段数字版本和固定下载链接。支持选择历史版本、校验清单和文件、递归下载依赖。相同依赖只下载一次，每个 ID 同时安装一个版本。遇到依赖冲突或循环时停止安装。
- **来源与权限**。同名不同 ID 的插件可以共存。不同来源的相同 ID 不会互相覆盖。下载和导入默认不授权运行，依赖也要手动开启。插件可读写获准网站的内容，请审查代码和访问范围。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.7.0/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.7.0/docs/asr-hardware.md)

### 授权与隐私

浏览记录仅供搜索和查看。系统级权限、设备选择等仍可能要求本人操作。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.7.0/CourseNeedMe-2.7.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.7.0/CourseNeedMe-2.7.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.7.0/CourseNeedMe-2.7.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.7.0/CourseNeedMe-2.7.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.7.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.7.0/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，开启「视频理解」，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
