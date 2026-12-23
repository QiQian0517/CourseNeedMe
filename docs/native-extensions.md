# 原生拓展接入协议 v1

原生拓展随应用编译和安装，只能关闭。独立分发的官方和第三方插件见[公开插件协议](../plugins/README.md)。开发版在 CourseNeedMe-dev 目录保存配置，冒烟测试使用独立临时目录。

## 注册

1. 在 `src/shared/extensions.ts` 的 `extensions` 中添加清单。使用稳定且唯一的小写英文 id，填写 name、description、apiVersion、panels、toolPrefixes、ipcPrefixes 和 settings。面板按声明顺序展示。工具与 IPC 前缀必须独占，禁止与其他拓展重叠。不要占用浏览器核心工具或全局设置。
2. 在 `src/renderer/src/extensions.ts` 为每个面板 id 注册 Vue 组件，按需为拓展 id 注册设置组件。纯 AI 拓展可声明空 panels 和独立 icon，不必注册设置组件。设置组件发出 `back` 返回列表。活动栏和侧栏从同一份面板清单派生。若有角标，在 ActivityBar 的 counts 中提供数量。
3. 在 `src/main/extensions.ts` 的 lifecycle 注册切换处理。状态由主进程保存，`extensions.set(id, enabled)` 只接受已注册 id 和布尔值。重复切换到相同状态不会重复执行。启动时从 SettingsStore.enabled 读取状态。初始化、快捷键、菜单、页面监听和异步回调也要检查开关。关闭时停止任务与监听，保留用户数据，重新开启时恢复已有标签页的监听。
4. 在 shared/types、main/ipc 中声明与实现 IPC。使用已经注册的前缀。通用 settings.update 不可直接更改 disabledExtensions。文件对话框等异步操作返回后应再次核对权限。
5. 在 main/automation/tools.ts 声明工具参数，在 service.ts 实现操作。使用清单中的前缀。REST 与 MCP 根据同一份清单过滤列表，调用时再检查开关。敏感操作仍需单独检查权限。

## AI 调用

每个拓展始终暴露一个 `extension_<id>` 入口。使用同一个本机令牌调用 REST 或 MCP，按普通工具传入 JSON 参数。

| 参数 | 行为 |
| --- | --- |
| `{}` 或 `{"action":"status"}` | 返回 id、name、enabled、canEnable 和 hint。暂停时可读 |
| `{"action":"enable"}` | 需要拓展授权和非暂停状态。成功后重新发现工具 |

视频理解的入口是 `extension_video`。关闭时，客户端下载过的旧工具列表可能仍显示视频工具，调用会被拒绝。请提示用户到右侧「拓展」开启。AI 没有关闭、卸载或自行授权的接口。撤销授权会阻止后续自行开启和模型下载，不会关闭已经开启的拓展。

## 验证

按改动范围选择测试。几何算法单独运行 `npm run test:spatial:math`。空间拓展改动在构建后运行 `npm run test:spatial`，在线 PDB 验收单独运行 `npm run test:pdb`。原生选择与测量使用 `npm run test:spatial:structure`，跨重启验证使用 `npm run test:spatial:restart`。这些命令无需视频、语音样本或模型。仅在相应功能变动或需要完整回归时运行混合测试。为新拓展补充关闭、旧工具拒绝、授权开启、重新发现和重启保存测试。

## 工具栏与图标

在拓展清单中使用 `icon` 注册 Font Awesome 图标类名。可选的 `logo.family` 接受 `fa-solid` 或 `fa-brands`。省略颜色时沿用工具栏主题，可通过 `color`、`activeColor`、`activeBackground` 和 `radius` 定制。工具栏入口通过 `toolbar.position` 选择 `before-history` 或 `after-history`，提供无障碍标签及普通、选中、禁用三种提示。可选的 `toolbar.icon` 覆盖拓展图标。在 `src/renderer/src/toolbarExtensions.ts` 中按拓展 ID 注册状态与点击操作。

## 旧版网页兼容的宿主接口

旧版网页兼容已改为官方插件，从「拓展 → 搜索」安装后才允许启用。运行库和独立播放器页面不再打进主程序。

默认关闭。在普通网页点击浏览记录左侧的 IE 图标，即可启用拓展并保存当前网站的兼容设置。网站按协议、主机和端口区分。再次点击将移除网站并刷新相关标签页。关闭总开关会刷新已启用的页面并关闭独立播放器，保留网站列表。无痕页不使用此功能。

网页使用 Ruffle 0.8.0 加载 Flash，提供基本的 attachEvent、detachEvent 兼容和播放器宽度限制。此图标仅表示兼容模式，不包含 IE 内核、ActiveX 或 Adobe Flash Player。严格的脚本策略、跨域限制、缺失的外部资源和不支持的 ActionScript 均可能影响播放。4399 游戏页对特定游戏 CDN 的公开 SWF 仅在服务器的旧版跨域策略与已核验版本一致时采用兼容处理。网站登录要求仍然生效。

在「拓展 → 旧版网页兼容 → 设置」打开本地播放器，选择不超过 128 MiB 的 SWF 文件。独立窗口不访问外网。仅使用来源可信、获授权的内容。

开发验证使用 `npm run build` 和 `npm run test:classic`，测试素材由脚本生成。
