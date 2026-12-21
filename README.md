# CourseNeedMe

桌面视频下载浏览器，支持网页媒体发现、文件下载和本地语音转文字。基于 Electron 45、Vue 3 和 TypeScript。

[下载 v1.1.0](https://github.com/QiQian0517/CourseNeedMe/releases/tag/v1.1.0) · [MIT 许可](LICENSE) · [反馈问题](https://github.com/QiQian0517/CourseNeedMe/issues)

## 安装与使用

| 系统 | 直接下载 | 使用方法 |
| --- | --- | --- |
| Windows x64 | [下载 .exe](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-win-x64.exe) | 运行安装程序 |
| Linux x64 | [下载 .AppImage](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-linux-x86_64.AppImage) | 赋予执行权限后运行 |
| macOS Apple 芯片（arm64） | [下载 arm64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-mac-arm64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |
| macOS Intel（x64） | [下载 x64 .dmg](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/CourseNeedMe-1.1.0-mac-x64.dmg) | 打开磁盘映像，将应用拖入「应用程序」 |

[查看 SHA-256 校验值](https://github.com/QiQian0517/CourseNeedMe/releases/download/v1.1.0/SHA256SUMS.txt) · [下载源码 ZIP](https://github.com/QiQian0517/CourseNeedMe/archive/refs/tags/v1.1.0.zip)

当前版本没有商业代码签名或 Apple 公证，操作系统可能提示未知发布者或阻止运行。请核对发布页的 SHA-256。请只处理你有权下载或转写的内容。

1. 在地址栏打开页面，播放视频。右侧视频卡片提供等大的 **下载视频** 和 **转为文字** 按钮。
2. 仅下载视频无需语音模型。首次转写请打开 **设置 → 转写模型**，只点需要的一款。中文课程推荐 SenseVoice。首次成功下载会选中该模型，后续可点击「使用」切换。
3. 四个安装包均内置 FFmpeg 转写解码器。已下载的模型可在设置中单独删除，转写记录会保留。删除当前模型后会自动切换到其他已下载模型。模型支持暂停和继续，进度条下会显示换源和校验状态。
4. 返回视频卡片点 **转为文字**，或在「转写」中选择本地文件。可以复制结果，导出 TXT 或 SRT。

![视频卡片上的下载与转写按钮](docs/course.png)

启动后在后台向 GitHub 检查最新正式版。仅发现新版本时显示提示，点击后打开发布页，超时或离线时静默结束。

## 从源码运行

建议使用 Node.js 22.18+ 和 npm。正式包由 GitHub Actions 先运行 `scripts/build-decoder.sh`（Linux、macOS 或通过 MinGW 交叉编译 Windows）生成 `decoder/`，再执行 `npm run dist`。本地也可按相同步骤 生成当前系统的安装文件，输出位于 `release/`。

```bash
npm ci             # 需要联网：第一次会下载 Electron 和 ffmpeg 的二进制文件、语音识别引擎
npm run dev        # 开发模式：界面改动即时生效
```

构建与运行：

```bash
npm run build:native  # Windows 原生浏览组件，需要 .NET SDK 和 WebView2 运行时。其他平台跳过
npm run build      # 产物在 out/
npm start          # 等同于 electron-vite preview，加载 out/ 里的构建产物
```

如果 Electron 二进制下载失败，可以先设置镜像再重装，例如 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。

## 功能

### 浏览器

- 多标签页、前进后退、重新加载、新标签页（时钟、搜索框、常用网站）、内置错误页。
- 地址栏可以直接输入网址，也可以输入关键词用搜索引擎搜索（必应、百度、Google、DuckDuckGo，可在设置里切换）。
- `target="_blank"` 和 `window.open` 都在当前窗口的新标签页里打开，不会弹出第二个窗口。
- 点击标签栏的无痕图标可新建无痕页。无痕页共用独立的临时会话，关闭最后一页后清除站点数据。网页打开的子标签继承无痕模式，加号仍打开普通页。无痕页不记入浏览记录，也不能恢复关闭的页面。下载任务和转写结果在本次运行中仍然可见，下载和导出的文件会保留。
- 网页使用独立的会话，登录状态、缓存与界面层互不影响。
- 权限请求（通知、定位、摄像头等）会弹窗询问；除 `mailto:`、`tel:` 外的外部协议（网盘、游戏平台等客户端的唤起链接）交给系统里其他程序打开前会先确认。

| 快捷键 | 作用 |
| --- | --- |
| Ctrl+H | 打开浏览记录 |
| Ctrl+Shift+N | 新建无痕标签页 |
| `Ctrl+T` / `Ctrl+W` | 新建 / 关闭标签页 |
| `Ctrl+Tab`、`Ctrl+PageDown` / `Ctrl+PageUp`、`Ctrl+Shift+Tab` | 切换到下一个 / 上一个标签页 |
| `Ctrl+1` … `Ctrl+8`、`Ctrl+9` | 切换到对应序号 / 最后一个标签页 |
| `Ctrl+Shift+T` | 恢复刚关闭的标签页 |
| `Ctrl+L` / `Alt+D` | 聚焦地址栏 |
| `F5`、`Ctrl+R` / `Ctrl+Shift+R` | 重新加载 / 忽略缓存重新加载 |
| `Esc` | 停止加载 |
| `Alt+←` / `Alt+→` | 后退 / 前进 |
| `Ctrl+J` | 打开下载任务页 |
| `Ctrl+0`、`Ctrl++`、`Ctrl+-` | 页面缩放（界面本身不缩放） |
| `F11` / `F12`、`Ctrl+Shift+I` | 窗口全屏 / 开发者工具 |

### 记住密码

**在当前标签页登录并下载视频**（Windows、macOS、Linux）

密码管理默认关闭。首次点击普通 HTTPS 网页的账号框或密码框，选择“开启密码管理”。开关对本机普通标签页生效，无痕页不启用。以后只可在“设置 → 密码管理”关闭，关闭后停止保存和填充，已有记录保留。

在带有 CourseNeedMe 和网站地址的面板中输入一次账号密码，点击“填入登录页”，再按网站要求登录。登录完成后在右上角核对账号，点击“保存”或“更新”。应用根据页面跳转和登录框状态判断结果，部分多步认证可能无法识别。若直接在网页中输入，应用不会提取或保存密码，也不会要求重填。

下次点击登录框时选择账号即可填入。不同账号分别保存，相同账号会更新。临时凭据只在内存中加密保留，切换标签、拒绝或超时后丢弃。也可以在地址栏钥匙面板里选“保存并填充”。可在“设置 → 已保存的密码”逐条删除，清除浏览记录不影响密码。

内置密码库使用 Electron safeStorage，网站来源（协议、主机和端口）作为本地索引。系统安全存储不可用时不保存。无痕页、嵌入框架、跨站提交和 GET 表单不支持填充。只在可信网站使用，网页脚本可以读取已填入的内容。

**直接在网页里输入，使用浏览器的保存提示**

从网站首页点击地址栏钥匙，选择“原生浏览窗口”（Windows WebView2）或“在系统浏览器打开”（macOS、Linux 及未构建 Windows 组件的开发环境）。仅传递 HTTPS 页面地址，移除查询参数和片段。请在新窗口重新走登录流程，是否提示保存由浏览器、网站和本机策略决定。此方式使用独立的密码库、登录状态和浏览记录，不会将密码或登录状态导入下载标签页，也不支持应用内视频发现。Windows 使用 CourseNeedMe 独立的 WebView2 配置文件，不会读取日常 Edge 配置。

### 右侧边栏

侧边栏的最右边是一条常驻的活动栏（VS Code 风格），四个按钮对应四个页面，再点一次当前页面的按钮会收起侧边栏；侧边栏与页面之间有可拖动的分隔条。

1. **当前页面视频**：列出当前标签页里的视频，每张卡片有缩略图、名称、分辨率、大小、来源站点。支持按名称或地址筛选、按类型（文件 / HLS / DASH）过滤、「全部下载」和「重新扫描」。
2. **下载任务**：所有下载任务及其进度、速度、剩余时间；可以暂停、继续、取消、重试、打开文件、打开所在文件夹、全部暂停、全部继续、清除记录。网页自己触发的下载（点击下载链接、另存为）也会出现在这里。
3. **转写**：把视频和音频里的话转成文字，见下一节。
4. **设置** 包含密码管理、下载文件夹（不设置就用系统的「下载」文件夹）、同时下载的任务数、分片并发数、ffmpeg、搜索引擎。

点击地址栏右侧的时钟图标或按 Ctrl+H 打开浏览记录。记录按时间倒序显示，支持按标题或网址包含的关键词和访问时间组合筛选。支持单条删除、清除匹配项和清空全部。自定义范围包括结束时间所在的分钟。清除记录不会删除 Cookie、下载文件或转写结果。

在网页里的视频上点右键可以「下载此视频」，不必经过右侧列表（列表里没有的地址也能下载）。

### 转写（视频转文字）

在本机用开源的语音识别模型把视频里的话识别成文字，不需要联网，音频不会离开这台电脑。

- **从哪里开始**：视频列表里每张卡片的「转为文字」、「转写」页的「转写文件」（选一个本地的视频或音频）、下载列表里已完成的任务（已下载的文件不用再取一遍）。
- **不保存视频**：网页上的视频是边取边处理的——分片取下来就交给 ffmpeg 抽出声音，识别完即丢，硬盘上只留文字。多码率的流只取码率最低的一档（声音都一样），音视频分开的流只取音轨。
- **一种例外**：索引在文件末尾的 MP4 没法边读边解，会先存成一个临时文件，读完立刻删除。
- **结果**：逐句带时间戳，边转边出现；可以复制全文，导出成带时间戳的文本（TXT）或字幕（SRT）。记录保存在 `%APPDATA%\videodownloader\transcripts.json`，重启后还在。
- **识别模型**：默认是 SenseVoice（中英日韩粤，228 MB），也可以换成 Whisper 的各档。安装包不含模型，转写时缺少模型只会提示。用户在设置中点击下载后才会请求 Hugging Face，失败时尝试 hf-mirror.com，支持暂停、续传和 SHA-256 校验。Windows 文件在 `%APPDATA%\videodownloader\asr-models`。

| 模型 | 大小 | 适合 |
| --- | --- | --- |
| SenseVoice | 228 MB | 中英日韩粤都支持，速度很快，适合中文课程。推荐 |
| Whisper tiny / base | 99 / 154 MB | 多语言，体积小、速度快，准确率一般 |
| Whisper small | 358 MB | 多语言，英文和带口音的中文比 SenseVoice 稳，慢一些 |
| Whisper medium | 903 MB | 更准，但只用处理器转写一节课要花不少时间 |
| Whisper large v3 | 1.7 GB | 最准也最慢，很占内存 |

在 i7-12700H 上，SenseVoice 转写速度大约是音频时长的 27 倍：一节 90 分钟的课 3 分多钟转完。同一时间只转写一个，其余的排队。

**Whisper 需要指定语言**：它不会自己判断视频里说的是哪种语言，所以选用 Whisper 时会多出一个「语言」选项（默认中文）。SenseVoice 能自动判断，不需要这个选项。

### 下载前重命名

在视频列表里点击名称（或名称旁的笔形图标）就能就地修改文件名，回车确认，`Esc` 取消。文件名里的非法字符 `\ / : * ? " < > |` 会被替换成空格；自定义过的名称可以一键恢复默认。重命名的结果只用于保存，不影响视频地址。

### 能下载什么

| 类型 | 说明 |
| --- | --- |
| 直链文件 | `.mp4` `.webm` `.mov` `.mkv` 等；支持断点续传、自动重试 |
| HLS（`.m3u8`） | 多码率主清单可选清晰度；AES-128 加密（显式 / 隐式 IV）；TS 与 fMP4 分片；字节范围分片 |
| DASH（`.mpd`） | 静态清单；`SegmentTemplate`（含 `SegmentTimeline`）、`SegmentList`、单文件 |
| 其他 | 通过 `fetch` / MediaSource 播放的地址靠网络响应识别；没有扩展名的地址按 `Content-Type` 判断 |

下载请求会带上浏览器会话里的 Cookie 和当前页面的 Referer，所以需要登录、或者有 Referer 防盗链的站点大多也能下载。同一目录下重名时会自动保存为 `名称 (2).ext`。

**ffmpeg 是可选的。** 装了 ffmpeg（在 `PATH` 里能找到，或在设置里指定路径）时：音视频分离的流会合并成一个文件，TS 封装的 HLS 可以转封装成 MP4（只重新封装、不重新编码，可在设置里关闭）。没有 ffmpeg 时，音视频分离的流会分别保存成「名称 [视频]」「名称 [音频]」两个文件。

未完成的任务先存放在下载文件夹下的 `.vdl-tmp` 子目录里，完成后移到上一级，不会在下载文件夹里留下半成品。下载文件夹不设置时，用的是系统的「下载」文件夹。

### 播放地址带时效的站点

不少站点（在线课堂、点播平台常见）的播放地址带有有效期：页面每次播放时向服务器换一个新地址，过期后服务器以 403 拒绝。遇到这种情况：

- 卡片会提示「播放地址已过期」，并暂时禁用下载按钮；
- 在页面上重新播放一次，播放器请求到的新地址会自动接替旧的（同一个主机和路径、30 分钟内），列表里不会多出重复项；
- 这时点失败任务的「继续」即可：任务改用新地址重新解析播放列表，已经下好的分片保留，只补下剩余部分。

地址只能用一次、或者有效期极短的站点，需要在页面播放后尽快点下载。

## 已知限制

- **受 DRM 保护的视频无法下载**（Widevine、FairPlay 等）。这类视频会显示在列表里并标注「受 DRM 保护」。
- **直播流不完整支持**：DASH 的动态清单（`type="dynamic"`）会明确报错；HLS 直播只会下载开始时已有的分片。
- **只支持 AES-128 的 HLS 加密**，SAMPLE-AES 不支持。
- **网页脚本自己加的请求头不会复现**。有些站点的播放器用 `fetch` 请求分片并在请求头里带签名，这类流只能看到一个个分片（通常不含音轨），拿不到完整的播放列表。
- **内嵌框架里的视频**能被发现，但跨域框架里的视频截不到画面缩略图，会显示占位图标。
- 播放列表用字节范围切分同一个文件、而服务器又不支持 `Range` 请求时，会把整个文件取回内存再切，文件上限为 256 MB。
- **转写的准确率取决于录音**：口音很重、多人同时说话、背景很吵时会有错字；专业术语可能识别得不准。
- **判断「有没有人在说话」只靠音量**：背景噪声和人声差不多响的录音，静音段可能不会被跳过；说得很轻的段落会尽量保留，但极端情况下可能漏掉。
- **字幕的时间是估算的**：一段话按字的多少分摊时长，不是逐字对齐。
- **直播流不能转写**，只处理能完整读取的视频。
- 使用旧版数据目录 videodownloader，保留已有设置和转写记录。

## 第三方组件与许可

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)（Apache-2.0）：本机语音识别引擎。
- 识别模型来自 sherpa-onnx 发布的转换版本：SenseVoice（FunAudioLLM）、Whisper（OpenAI，MIT），使用时请同时遵守各自模型的许可。
- [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1) 用于开发测试。发布包包含独立的 FFmpeg 8.1.4 音频解码程序（LGPL），源码随 Release 提供。单独下载的备用版本由上游提供，使用 SHA-256 校验。
- 项目源代码采用 [MIT](LICENSE) 许可。第三方库、模型和独立工具保留各自许可，详见 [第三方声明](THIRD_PARTY_NOTICES.md)。

## 项目结构

```
src/
  main/            主进程
    browser.ts       窗口、标签页（每个标签页一个 WebContentsView）、快捷键、页面脚本通信
    videoRegistry.ts 每个标签页的视频清单：合并页面脚本与网络嗅探两路来源
    stream/           HLS / DASH 清单解析（hls.ts、dash.ts、xml.ts）
    downloads/       任务管理（manager.ts）、下载引擎（engines.ts）、ffmpeg（ffmpeg.ts）
    transcribe/      转写
      models.ts        识别模型的目录与下载（换源、断点续传、校验）
      recognizer.ts    识别引擎的封装（sherpa-onnx，异步识别不卡主进程）
      segmenter.ts     把连续的音频按停顿切成小段，跳过静音
      sources.ts       数据从哪里来：直链、HLS / DASH、本地文件；按顺序交出字节
      pipeline.ts      ffmpeg 解出声音 → 切段 → 识别；管道读不了时退回临时文件
      formats.ts       导出 TXT 与 SRT
      manager.ts       转写任务：排队、运行、保存结果
    http.ts          下载专用会话：注入 Referer、带上 Cookie、手工跟随重定向
    image.ts         缩略图的可用性判断
    log.ts           主进程日志
    ipc.ts           类型化的 IPC 分发
  preload/
    index.ts        界面层：只暴露一个 window.api
    view.ts         注入到每个网页（含内嵌框架）：发现 <video>、链接、媒体请求
  renderer/        界面（Vue 3）
    src/components/   标签栏、工具栏、状态栏、活动栏、新标签页
    src/components/side/  侧边栏四个页面与视频卡片
  shared/          主进程、preload、界面层共用的类型与工具函数
tests/
  server.mjs          本地测试站点（两个源：页面与媒体分开，模拟跨域与防盗链）
  selfcheck-server.mjs 核对测试站点本身是否正确
  run-smoke.mjs       冒烟测试编排
  setup-fixtures.mjs  下载样例视频与播放器脚本、识别模型，并生成语音素材
  setup-speech.mjs    用系统语音合成生成「内容已知」的音频，用 ffmpeg 做成 MP4 / TS / fMP4
  segmenter.test.mjs  音频分段器的单元测试
src/main/smoke.ts     应用内的冒烟测试（electron . --smoke）
```

几个设计要点：

- **页面视图是原生的 `WebContentsView`**，叠在界面层占位元素的上方，位置由界面层通过 `ResizeObserver` 上报。所以视频进入页面内全屏时，由主进程把视图铺满整个窗口。
- **发现视频有两路来源，按 URL 合并**：页面脚本读 DOM（`<video>` 的标题、封面、时长、分辨率，以及指向媒体的链接），网络嗅探读响应头（`Content-Type`、文件大小）。这样既找得到还没播放的视频，也能拿到文件大小。
- **沙箱 + 上下文隔离**：网页拿不到任何 Node 能力，页面脚本与主进程之间只传经过逐项校验的数据。
- **转写的数据只在内存里流过**：数据来源归结成「按顺序交出字节」，喂给 ffmpeg 的标准输入，声音从标准输出出来；识别跟不上时反压会一路传回数据来源，不会把整个视频攒在内存里。

## 测试

```bash
npm test                # 类型检查 → 分段器单元测试 → 准备素材 → 测试站点自检 → 构建 → 冒烟测试
npm run test:smoke:dev  # 不构建，直接测 electron-vite dev（即 npm run dev 走的那条路）
```

第一次运行会从 w3.org、MDN、jsDelivr、Apple 下载约 10 MB 的样例素材，并下载转写测试用的识别模型（SenseVoice 228 MB、Whisper tiny 99 MB，从官方源或国内镜像），之后只在缺失时下载。

转写测试用的音频是**现场生成**的：用 Windows 自带的语音合成读出几句内容已知的话，再用 ffmpeg 做成索引在开头和末尾的 MP4、TS、fMP4，所以识别结果可以逐字核对。这需要 Windows；别的系统上这部分步骤会被跳过（记为「跳过」，不算失败）。

冒烟测试会启动应用、打开一个最大化的窗口，用真实的界面和网络请求逐项验证（发现视频、缩略图、重命名、下载、暂停续传、取消、HLS / DASH、地址过期、内嵌框架、快捷键、转写……），大约一分半钟。它使用独立的用户数据目录，不会碰日常使用的设置和浏览记录。测试期间请不要操作这个窗口，否则窗口状态会被改变。

```bash
VD_SMOKE_ONLY="直链,缩略图" node tests/run-smoke.mjs   # 只跑名称包含这些关键字的步骤
```

每次运行后，截图、报告 `report.json` 和日志 `run.log` 写在 `tests/artifacts/`（已加入 `.gitignore`）。

## 排查问题

下载失败的原因会写进主进程日志：Windows 上在 `%APPDATA%\videodownloader\logs\main.log`（超过 1 MB 时轮换成 `main.old.log`）。每个失败任务的种类、错误信息、去掉查询参数的地址和所在页面都记在里面。转写失败的原因、模型下载时换源的记录也在这份日志里。

### 自动发布

更新 `RELEASE.md` 和本页下载链接，用 `npm version patch --no-git-tag-version` 同步更新版本号与锁文件，再将变更合入 `main`。正式版本号升高后，GitHub Actions 会从同一提交构建四个平台的安装包，检查通过后自动创建标签并发布。普通代码提交不会发版。无需再手动推送同名标签。
