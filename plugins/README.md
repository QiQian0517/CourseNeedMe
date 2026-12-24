# CourseNeedMe 插件协议 v1

从 CourseNeedMe v2.7.0 起支持此协议。v2.6.0 及更早的安装包不支持在线插件。插件权限、提示词与学习整合包从 v2.9.0 起支持。

| 类型 | 分发与管理 |
| --- | --- |
| 原生 | 随主程序安装，用户可以关闭，不能在程序内删除。 |
| 官方 | 由本仓库的 [index.json](index.json) 发布。进入「拓展 → 搜索」，下载后在「已下载」中开启。 |
| 第三方 | 通过 GitHub 链接或复制文件夹导入。默认关闭，检查权限后再启用。 |

## 试用一个网页插件

将 [示例文件夹](examples/reading-guide) 的 GitHub 链接粘贴到「拓展 → 导入」。

```text
https://github.com/QiQian0517/CourseNeedMe/tree/main/plugins/examples/reading-guide
```

开启后进入 https://example.org ，移动鼠标查看标尺。该示例未上架官方目录，按普通第三方插件处理。也可以点击「打开插件文件夹」，将整个 reading-guide 文件夹复制进去。每个插件占一个一级子目录，避免把整个仓库或其他文件放进去。删除会将整个子目录移至系统回收站。

## 编写插件

```text
reading-guide/
  plugin.json        必须，UTF-8 JSON
  main.js            网页脚本
  style.css          网页样式
```

```json
{
  "apiVersion": 1,
  "id": "reading-guide",
  "name": "阅读标尺",
  "keywords": ["阅读", "标尺"],
  "version": "1.0.0",
  "author": "Author",
  "description": "给示例网站添加一条阅读标尺。",
  "matches": ["https://example.org"],
  "scripts": ["main.js"],
  "styles": ["style.css"]
}
```

- 名称允许重复，同名时界面展示 ID 和作者。不同来源不得相互覆盖。建议使用组织或作者前缀，如 acme-reading-guide。
- id 全局唯一，2–64 位，以小写英文字母开头，后接小写字母、数字、下划线或连字符。不得占用原生标识或 classic。版本采用三段数字。
- matches 填准确的 HTTP 或 HTTPS 来源，包含协议、域名和可选的非默认端口，不带路径或结尾斜杠。仅在确实需要全部普通网页时使用 `["<all_urls>"]`。不匹配无痕页、内部页面和子框架。
- scripts 和 styles 至少声明一项；仅提供注册权限、提示词或学习资料时两者和 matches 可为空。按声明顺序先插入样式，再运行脚本。相对路径使用 /，支持子目录。每个路径段使用英文字母、数字、下划线、点和短横线，以字母、数字或下划线开头。不支持绝对路径、上级目录、符号链接和设备名。
- 可选 files 是相对文件路径到小写 SHA-256 十六进制摘要的映射，用于下载并校验额外资源或已列出的脚本和样式。摘要针对文件的原始字节。清单不超过 128 KiB，脚本和样式各最多 32 个，普通插件总计最多 64 个文件、8 MiB。不自动打包依赖，不执行安装命令。
- GitHub 导入支持公开仓库根链接（默认分支）及 `https://github.com/owner/repo/tree/ref/path`，ref 为分支、标签或提交号，不含斜杠。建议使用固定提交。只下载清单及声明的文件。已安装的同名插件不会被覆盖。

## 权限与提示词

插件可以在清单中声明 `permissions` 和 `prompts`，让用户单独控制能力并向 AI 补充使用说明。此类插件可以没有 `matches`、`scripts` 或 `styles`。示例：

```json
{
  "matches": [],
  "scripts": [],
  "styles": [],
  "permissions": [
    {
      "key": "example-action",
      "label": "允许 AI 使用示例插件功能",
      "description": "仅作清单格式示例。每次操作都需要单独确认。",
      "risk": "security",
      "modes": ["off", "ask"]
    }
  ],
  "prompts": [
    "【示例】仅在用户确认后允许 AI 使用示例插件功能。"
  ]
}
```

- `permissions` 最多 16 项。每项包含 `key`、`label`、`description`（最多 600 字）、`risk`（`security`、`privacy` 或 `safe`）以及可选的 `modes`。`key` 为 2–64 位小写字母、数字、下划线或短横线，以字母开头；清单内不可重复，也不得与内置权限或保留标识 `all`、`developer`、`media` 冲突。其他已启用插件注册相同 `key` 时，后扫描到的插件会被拒绝并报错。
- `modes` 是可用模式子集，必须包含 `off`，默认 `["off", "ask", "allow"]`。只提供 `["off", "ask"]` 的权限不能永久允许，审批弹窗不会提供「始终允许」。权限标识由插件定义，宿主按标识保存模式并在对应请求发生时发起审批。
- 启用的插件注册的权限会显示在「AI 控制 → AI权限管理」最后，每个插件一个板块；插件详情页的设置区域也会显示相同的权限开关。停用或删除插件后对应权限、已保存的永久授权和提示词立即失效。「全部权限」的「全部关闭 / 全部询问 / 全部允许」覆盖内置权限和已启用插件注册的权限：不支持永久允许的插件权限在「全部允许」时保持询问；单独调整任意权限会退出总开关，其余权限保持不变。
- `prompts` 最多 16 条，每条 1–2000 字，合计不超过 16000 字。仅在插件启用时按插件顺序追加到 AI 接入提示词中，用自然语言约束 AI，不会强制执行网页操作。停用插件后不再注入。

## 记忆与 SKILL 整合包

插件可以在自己的文件夹里携带 Markdown 格式的长期记忆和 SKILL，并通过宿主注册到长期记忆 / 工作流（SKILL）中。清单增加 `learning` 字段声明相对路径：

```json
{
  "matches": [],
  "scripts": [],
  "styles": [],
  "learning": {
    "memory": ["memory/example-note.md"],
    "skills": ["skills/example-guide/SKILL.md"]
  },
  "files": {
    "memory/example-note.md": "<SHA-256>",
    "skills/example-guide/SKILL.md": "<SHA-256>"
  }
}
```

- `learning.memory` 和 `learning.skills` 都接受 1–64 个 `.md` 相对路径，两项合计至少一个文件且路径不能重复。文件必须位于插件文件夹内，遵循与 scripts/styles 相同的路径限制；版本化或官方发布时必须同时在 `files` 中提供所有学习文件的 SHA-256 摘要。学习文件占用普通插件的文件数量与 8 MiB 总大小限制。
- 记忆文件可选择使用 YAML 头声明 `title`、`category`、`type`（`note`、`tip`、`pitfall`、`preference`、`experience`、`procedure`）、`tags`、`aliases`、`when`、`avoid`、`scope`、`favorite`、`verified`；YAML 头之后为记忆正文。没有 YAML 头时整篇作为正文，标题取自首行。单个记忆正文最多 250000 字符。
- SKILL 文件使用标准 Agent Skills 格式，必须有 `name` 和 `description` 的 YAML 头及 Markdown 正文；每个插件的 SKILL 名称不能重复，也不能覆盖已有技能目录。SKILL 只作为说明文档加载，不执行附带脚本。
- 插件安装并启用后，宿主为每条记忆和每个 SKILL 注册一条独立条目，使用由插件 ID 与文件路径确定的稳定 ID；条目与其他记忆 / SKILL 一样可被 AI 查找、读取和编辑，并保留版本历史。记忆与 SKILL 可来自多个插件整合包，各自以插件 ID 区分。
- 原版文件始终保留在插件文件夹中，宿主不会改写它们。关闭插件后，该插件的记录仍在本地保留，只是不装载（查找、读取与 AI 注入都不再返回）；重新启用后恢复。删除插件后记录也保留在本地数据库，重新安装同一插件并启用即可重新装载；被永久清理的条目在重新同步或重置时由原版补回。
- 插件详情页设置区域会显示「重置记忆」和「重置SKILL」按钮。重置会用插件文件夹中的原版覆盖此插件对应的全部条目（包括恢复被修改、归档、移入回收站或永久删除的条目），不会改动该插件以外的记忆或 SKILL。

## 生命周期与权限

每个普通网页在 DOM 就绪或手动开启时运行一次。脚本按顺序合并在同一函数作用域，在独立的 JavaScript 世界执行，可操作网页 DOM。使用普通脚本，模块和依赖请预先打包。没有 Node.js、主进程 IPC 或右侧栏权限。隔离世界仍能读写网页、访问表单并可能向外发送数据，安装前应审查来源和代码。

```js
const marker = document.createElement('span')
marker.textContent = '已启用'
document.body.append(marker)
window.addEventListener('scroll', () => {
  marker.textContent = String(window.scrollY)
}, { signal })
signal.addEventListener('abort', () => marker.remove(), { once: true })
```

宿主提供 AbortSignal 变量 signal。监听事件时传入 signal，定时器和观察器在 abort 时清理。禁用或删除后，宿主撤销样式，并刷新已注入脚本的页面以清理剩余状态。页面跳转时原文档会被销毁，不保证异步清理完成。编辑清单或脚本后会重新检测，原授权不沿用。目录监听失效时可在「导入」中重新扫描。

## 公开插件库协议

任何人都能维护独立索引或聚合多个作者的发布版本。不要求把插件文件复制到索引仓库。把下面的地址粘贴到「拓展 → 导入 → 添加第三方插件库」，再在「搜索」中选择来源。

```text
https://raw.githubusercontent.com/QiQian0517/CourseNeedMe/main/plugins/examples/index.json
```

试着下载「阅读聚焦示例」。它会自动获取「阅读标尺示例」1.0.1。两者初始均关闭，依次开启标尺、聚焦即可看到效果。移除库不会删除已经安装的插件。

- [官方索引](index.json) 收录旧版网页兼容的多个历史版本。
- [示例索引](examples/index.json) 聚合不同提交中的插件。[聚焦插件清单](examples/reading-focus/plugin.json) 展示完整依赖格式。
- 索引采用 UTF-8 JSON，schemaVersion 为 1，name 是库名，plugins 是按 id 唯一的插件数组。插件项必须包含 id、name、author、description、keywords（至少一个关键词）以及非空的 versions 数组。名称和关键词用于搜索，身份由来源、ID 和校验值确定。
- versions 各项含 version、url、sha256。url 是可直接 GET 的 HTTPS plugin.json 文件链接。不要用网页预览页、带访问令牌的地址、跳转链接或临时签名地址。文件下载相对于清单所在目录解析。sha256 必须是清单原始字节的 64 位小写十六进制摘要。清单的 files 必须覆盖所有脚本、样式及其他要下载的文件。
- 版本严格使用三段非负十进制整数，不带前导零、v、预发布或构建后缀。按主、次、修订号依次比较，1.10.0 高于 1.9.0。由低到高排列，发布新版本只能追加。客户端拒绝覆盖、删除、重排已记录的版本。用户可以选择已发布的旧版。
- 推荐将插件目录先提交到 Git，再把完整 40 位提交号写入下载地址，最后另一次提交更新索引。索引本身可以跟随 main。保留提交历史或不可变归档，不能依赖会移动的标签或分支永久提供旧版。第三方源失效时，客户端无法保证文件仍可获取。

## 依赖

在 plugin.json 的 dependencies 数组中写明每个依赖的 id、精确版本、清单下载地址和摘要。例如：

```json
"dependencies": [
  {
    "id": "reading-guide",
    "version": "1.0.1",
    "url": "https://raw.githubusercontent.com/QiQian0517/CourseNeedMe/00de7158aec8bc5a33d0313a9f20cea3af718385/plugins/examples/reading-guide/plugin.json",
    "sha256": "1e10eedd5b59013b5690e0f0b7040aa71c06668485aeedd022e11aa5da777785"
  }
]
```

下载会递归解析依赖，复用相同版本且摘要一致的文件，每个 ID 同时只安装一个版本。依赖不必和主插件来自同一库。缺失、循环、冲突、校验不通过会阻止安装，不会静默替换其他插件。安装前先完成全部下载和校验，在同一目录暂存再落盘。单次解析的插件和依赖文件总量上限为 256 MiB。

依赖只代表安装和启停顺序，不共享脚本变量或权限。每项单独授权，先开依赖，再开使用者。关闭依赖会停用相关插件。被引用的依赖需先移除引用者才能删除或更换版本。手工复制的目录可在详情页点击「补齐依赖」。版本切换将原目录移至回收站，请勿存放无关文件。

## 发布与校验

使用 Node.js 22 或更高版本。先创建如 `{"schemaVersion":1,"name":"我的插件库","plugins":[]}` 的空索引。

```sh
node plugins/catalog.mjs plugins/index.json
node plugins/catalog.mjs plugins/examples/index.json
node plugins/catalog.mjs my-index.json https://raw.githubusercontent.com/QiQian0517/CourseNeedMe/00de7158aec8bc5a33d0313a9f20cea3af718385/plugins/examples/reading-guide/plugin.json
```

只传文件路径时检查索引格式和版本顺序。再传清单 URL 时下载清单、计算摘要并追加记录。工具不执行脚本，也不会代替作者试装所有依赖。正式发布前，请用空配置测试下载、启用、停用和删除。

[旧版网页兼容](classic) 使用宿主预先注册的播放器接口，专用清单摘要固定在主程序内。更新时同步 src/main/official.ts 中受信任的历史摘要。该接口不向普通网页脚本开放。Ruffle 0.8.0 采用 [MIT 许可](classic/LICENSE_MIT)，详见 [第三方声明](classic/NOTICE.md) 与 [上游源码](https://github.com/ruffle-rs/ruffle/tree/v0.8.0)。
