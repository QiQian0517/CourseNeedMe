## CourseNeedMe v2.9.0

### 登录页授权与插件能力扩展

[对比 v2.8.0](https://github.com/QiQian0517/CourseNeedMe/compare/v2.8.0...v2.9.0) · [插件开发与发布协议](https://github.com/QiQian0517/CourseNeedMe/blob/v2.9.0/plugins/README.md)

**升级提示**　「AI控制 → 权限管理」已更名为「AI权限管理」，权限名称统一为「允许 AI …」。全部权限总开关改为全部关闭 / 全部询问 / 全部允许三种直接模式，不再保留批量设置前的恢复列表，并同步覆盖插件注册的权限。

### 本次更新

- **登录与密码页面权限**　在「AI权限管理 → 密码和登录」新增首项「允许 AI 操作登录和密码相关页面」，新配置默认关闭。关闭时沿用登录页保护；设为询问时每个页面首次操作确认一次，本次打开期间放行，刷新、跳转或重新打开后重新确认；设为允许后可直接读取和操作页面。独立于密码箱、自行输入密码和快捷登录授权。
- **AI权限管理**　内置权限与启用插件注册的权限集中展示，每个插件一个板块，插件详情页同步显示对应开关。权限说明和点击区域统一，支持点击名称展开风险说明。
- **插件能力扩展**　插件清单可声明 `permissions`、`prompts` 和 `learning`：注册权限与提示词，或携带 Markdown 记忆与 SKILL.md 整合包。详情页可管理权限和内置资料，并一键重置为插件文件夹中的原版。
- **内置记忆与 SKILL**　插件启用的整合包注册为普通记忆 / 技能条目，支持查找、读取、编辑和版本历史。关闭插件或删除插件后记录仍保留在本地但不装载，重新启用或重装可恢复；多个插件可各自提供整合包。
- **内嵌框架与网页操作**　`browser_click_point` 可直接点击嵌入框架（iframe）内坐标；`page_snapshot` 补充 `cursor: pointer` 可点击候选控件；带 `javascript:`、空链接或页内锚点的按钮链接按按钮处理。修复子框架内输入误触发暂停、弹窗期间立即截图和 HTTPS 页面密码填写条件等。
- **界面与开发者选项**　开发者选项入口移到设置上方，保留 AI 鼠标轨迹显示与自动同意询问。修复学习列表中的插件包来源标记和权限标签显示。

[学习与记忆使用说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.9.0/docs/learning.md) · [硬件加速说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.9.0/docs/asr-hardware.md)

### 授权与隐私

浏览记录仅供搜索和查看。系统级权限、设备选择等仍可能要求本人操作。

AI 服务默认关闭，仅监听本机回环地址。开启后，获得令牌的程序可操作全部普通标签页，包括已登录的网站、提交表单和下载文件。无痕页不开放。网页内容及截图可能由所接入的 AI 工具发送给外部模型。请仅连接可信工具，不要分享令牌。密码填入后目标网站可以读取，建议限定域名并优先使用单次授权。

### 选择安装包

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.9.0/CourseNeedMe-2.9.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.9.0/CourseNeedMe-2.9.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.9.0/CourseNeedMe-2.9.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.9.0/CourseNeedMe-2.9.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v2.9.0/SHA256SUMS.txt) · [macOS 首次启动说明](https://github.com/QiQian0517/CourseNeedMe/blob/v2.9.0/docs/mac-security.md)

### 第一次转写

1. 在「拓展 → 视频理解 → 设置 → 转写模型」下载一款模型即可。中文课程推荐 SenseVoice，多语言可选 Whisper tiny / base / small / medium / large v3。安装包不含模型，未选择下载时不会自动获取。
2. 下载完成后，开启「视频理解」，在视频列表点击「转为文字」，或在「转写」页选择本地文件。
3. 复制全文可获得纯文本，TXT 带有每段开始时间，SRT 字幕包含起止时间。语音识别在本机运行，时间为分段估算。

源码采用 MIT 许可。第三方组件和模型保留各自许可。请仅处理有权下载或转写的内容，不支持 DRM。安装包没有商业代码签名和 Apple 公证，系统可能提示未知发布者或阻止运行。可使用 SHA256SUMS.txt 核对文件完整性。
