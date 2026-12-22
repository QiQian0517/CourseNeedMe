## CourseNeedMe v2.1.0

本次大幅优化了 AI 的网页操作能力和用户接管体验。打开右侧首项「AI 控制」，手动开启服务，复制接入提示词即可连接支持 HTTP 或 MCP 的本机工具。

### 看清每一步，随时接管

- 左侧浏览区与右侧控制栏分开。蓝紫色边框和底栏标明 AI 可操作的区域，鼠标标记显示点击、拖动和滚动方向，键盘浮层显示组合键或输入预览。
- 首次点击或滚动即可接管网页，最后一次操作 15 秒后恢复。操作右侧栏不会打断 AI。手动暂停期间只允许读取，满 2 分钟自动关闭服务。
- 标签页支持左右拖动、悬停展开和关闭。地址栏右侧可调整缩放、宽高比与分辨率，浏览记录在独立标签页打开。

### 更灵活的网页操作，更少的重复读取

- 支持原生悬停、横纵滚轮、左右键双击、长按、滑块拖动、文字选择，以及组合键和键鼠联动。
- 支持多关键词搜索、按控件上下文定位、SVG 按钮点按、局部截图、区域拼图、截图坐标回点和批量悬停。
- 支持画面稳定等待、页面差异、操作后验证、失败即停的操作序列。控制页新增调用次数、耗时、图片流量及文字 Token 估算。
- 保留本地转写、字幕、视频拼图与片段检索。四个安装包均内置 FFmpeg，语音模型按需下载。

### 授权与隐私

密码箱和浏览记录可在服务关闭时分别授权。网站账号授权、完全授权和浏览记录授权会跨重启保留，后续接入的客户端也能使用，请及时撤销不再需要的权限。浏览记录接口仅允许搜索和查看，不支持删除。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.1.0/CourseNeedMe-2.1.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.1.0/CourseNeedMe-2.1.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.1.0/CourseNeedMe-2.1.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.1.0/CourseNeedMe-2.1.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.1.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.1.0/docs/mac-security.md)

### 第一次转写

1. 在「设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
