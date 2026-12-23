# CourseNeedMe 插件协议 v1

此目录供支持插件管理器的开发版使用。v2.6.0 及更早的安装包不支持在线插件。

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
  "version": "1.0.0",
  "author": "Author",
  "description": "给示例网站添加一条阅读标尺。",
  "matches": ["https://example.org"],
  "scripts": ["main.js"],
  "styles": ["style.css"]
}
```

- id 全局唯一，2–64 位，以小写英文字母开头，后接小写字母、数字、下划线或连字符。不得占用原生标识或 classic。版本采用三段数字。
- matches 填准确的 HTTP 或 HTTPS 来源，包含协议、域名和可选的非默认端口，不带路径或结尾斜杠。仅在确实需要全部普通网页时使用 `["<all_urls>"]`。不匹配无痕页、内部页面和子框架。
- scripts 和 styles 至少声明一项。按声明顺序先插入样式，再运行脚本。相对路径使用 /，支持子目录。每个路径段使用英文字母、数字、下划线、点和短横线，以字母、数字或下划线开头。不支持绝对路径、上级目录、符号链接和设备名。
- 可选 files 是相对文件路径到小写 SHA-256 十六进制摘要的映射，用于下载并校验额外资源或已列出的脚本和样式。摘要针对文件的原始字节。清单不超过 128 KiB，脚本和样式各最多 32 个，普通插件总计最多 64 个文件、8 MiB。不自动打包依赖，不执行安装命令。
- GitHub 导入支持公开仓库根链接（默认分支）及 `https://github.com/owner/repo/tree/ref/path`，ref 为分支、标签或提交号，不含斜杠。建议使用固定提交。只下载清单及声明的文件。已安装的同名插件不会被覆盖。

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

## 维护官方目录

每个上架插件位于 plugins/插件ID/。index.json 为数组，每项包含 apiVersion、id、name、version、author、description、matches 和 plugin.json 原始文件的 sha256。官方插件应在 files 中列出每个发布文件的摘要。修改时先更新文件与清单，最后更新索引。插件自报作者或来源不授予官方身份。

[旧版网页兼容](classic) 使用宿主预先注册的播放器接口，专用清单摘要固定在主程序内。更新时同步 src/main/official.ts。该接口不向普通网页脚本开放。Ruffle 0.8.0 采用 [MIT 许可](classic/LICENSE_MIT)，详见 [第三方声明](classic/NOTICE.md) 与 [上游源码](https://github.com/ruffle-rs/ruffle/tree/v0.8.0)。
