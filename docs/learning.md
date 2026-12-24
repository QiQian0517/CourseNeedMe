# 长期记忆、工作流（SKILL）和快速响应 · 使用说明

## 任务开始和定期查阅

开启 AI 服务后先查 `app_status`。长期记忆和工作流（SKILL）各有独立的「首次强制」开关，默认开启。两项同时到期时，可以按任意顺序完成下列操作。

- `memoryPolicy.readRemaining` 为 0 时，用 `memory` 的 `find` 或 `get` 查阅记忆。
- `memoryPolicy.writeRemaining` 为 0 时，用 `memory` 的 `save` 新建或更新。先查重，仅记录已验证的事实、偏好或经验，避免隐私和临时凭据。没有合适内容时可在拓展设置中关闭强制要求。
- `skillPolicy.readRemaining` 为 0 时，用 `skill` 的 `find` 或 `get` 查阅技能。空结果也算完成。按需调用、新增或更新技能。

默认每 200 步检查记忆读取和写入，每 500 步检查技能查阅。主动完成一项只重置对应计数。自动化和快速响应的内部步骤不计入。收到 `MEMORY_REQUIRED` 或 `SKILL_REQUIRED` 后，按提示补齐再重试。开启长期记忆即可写入，关闭强制检查仍可主动读写。


## 模型如何选择工具

首次接入读取本机服务根地址的 instructions。HTTP 客户端用 GET /api/v1/tools?groups=1 先查分组，再用 ?group=fast 查快速响应工具，用 ?group=learn 查经验。GET /api/v1/tools/工具名 返回完整参数。原有完整目录和 ?compact=1 仍可用。

MCP 默认 /mcp 保持完整工具集。工具较多时可选 /mcp/compact，直接显示常用入口，其他操作通过 tool_directory 查找、tool_call 调用。后者包含多种操作权限，依赖客户端按工具名逐项审批时应使用完整模式。两种模式都会检查服务令牌、拓展、暂停与页面权限。

从右侧「拓展」独立开关以下插件。每个插件有自己的侧栏和 AI 工具，缺少工具时查询对应的拓展入口。原「学习」已关闭的配置首次升级后三项均关闭。旧版 HTTP 调用名保留兼容，新目录只展示以下三个业务入口。

| 拓展 | AI 工具 | 拓展入口 | 适用任务 |
| --- | --- | --- | --- |
| 长期记忆 | `memory` | `extension_memory` | 记住事实、偏好和踩坑经验 |
| 工作流（SKILL） | `skill` | `extension_skill` | 按需阅读或更新可复用的步骤 |
| 快速响应 | `fast_response` | `extension_fast_response` | 及时捕捉事件并执行本地动作 |

HTTP 和 MCP 均使用 `{"op":"操作名","args":{}}`。附加 `"schema":true` 只返回该操作的参数结构。记忆和技能均支持 find、get、save、manage。示例请求如下。

```json
{"op":"find","args":{"query":"课程报告"}}
```

快速响应可直接使用临时定义，即使关闭另外两项也可执行。prepare 根据 region 和 color 生成方案，help 可取模板，validate 预检后再 run。status、result、cancel 使用 runId。按技能 ID 运行需开启工作流插件，且技能须包含可执行定义。纯说明请交给 AI 阅读。下文旧式 workflow_validate 等名称对应 fast_response 的 validate 等操作，示例中的参数放在 args 内。

- 时间提示统计同一标签上一次截图返回到下一次操作发起的间隔。它不检测目标是否真的过期，也不会自动执行动作。

## 视觉试定位

用 workflow_validate 传入 mode=locate 和 definition，查看 visual 数组。每个颜色条件返回本次采样的匹配像素数、占比、阈值判断与视口中心。变化条件只建立首帧参考，matched 为 null。试定位不触发按键或点击，也不能证明多帧稳定性。

视觉监听不再按颜色条件条数截断。相同区域和采样参数的匿名条件共用一份图像和像素数据，仍分别判断阈值与触发次数。命名缓存保留各自的回看历史。处理量大时执行器让出主线程，检查暂停、取消与超时。可用结果中的 stats.regions 和 dropped 检查采样与积压情况。

## 在右侧管理

长期记忆和工作流都可在关闭 AI 服务时编辑，写入授权在各自拓展设置中单独管理。支持分类、版本、回收站和恢复。快速响应侧栏可查看模板、预检、停止任务及查阅运行记录。

记忆参考 [Claude Code 的记忆目录](https://code.claude.com/docs/en/memory)，详细笔记位于 `learning/memories/<id>.md`，`MEMORY.md` 为自动生成的简短索引，最多 200 行、25000 字节。完整内容仍可搜索，按需读取，避免把整个目录发给模型。

技能遵循 [Agent Skills 格式](https://agentskills.io/specification)。每个已发布技能保存在 `learning/skills/<name>/SKILL.md`。可导入或导出单个 SKILL.md，也可将技能目录放入 skills 下。程序只读取说明文档，不执行附带脚本。可选快速响应定义和版本记录保存在应用内，迁移时使用含响应的 JSON 导出。

```markdown
---
name: course-report
description: 用户需要把课程笔记整理成报告时使用
---
先列出主要问题，再按主题归纳证据并检查引用。
```

## 记忆与工作流如何更新

先查重，再按 ID 读取。memory 和 skill 的 find 各自只返回对应类型。skill 的 save 将完整 SKILL.md 放在 markdown 字段，definition 可省略，传 null 可移除已有响应。网站、技能和笔记均不授予权限。

例如用 memory 的 save 保存以下 args。例如用 memory_save 保存一条无需执行器的纯笔记。

```json
{"title":"旋转结束后再取证","category":"三维/视角","type":"pitfall","tags":["旋转","惯性"],"when":"需要稳定后的最终视角","avoid":"要找运动中的瞬间","body":"停止拖动后等待两帧稳定。需要抓运动中的瞬间时提前监听并保留前帧。"}
```

发现更可靠、耗时更少或回传更小的路径时，先核实适用条件，再读取最新版本，用相同 ID 更新。未核实的建议请新建独立草稿。不要把一次任务中的账号、令牌、个人资料、临时元素编号或截图 ID 写入记忆。

```json
{"id":"先前返回的 UUID","expectedRevision":1,"body":"先等过渡结束，再对视口中的目标区域检测连续两帧稳定。","note":"复测发现只等待两帧时惯性偶尔仍在继续，补充过渡条件。"}
```

- memory_get 与 workflow_get 支持 part=summary / history / guide / full；流程另有 definition。指定 section 按 Markdown 小标题读取，长文按照 next 和 offset 分页。传 revision 可看固定旧版。
- 修改技能时同样传 id、expectedRevision 和 note。memoryIds 引用独立笔记。冲突返回 REVISION_CONFLICT，需要重读、比较、合并，不能盲目覆盖。
- memory_manage 与 workflow_manage 支持 move、tag、favorite、archive、restore、trash、rollback、stale、publish。单条用 id 和 expectedRevision，多条用 ids 和 revisions。rollback 的 revision 为想恢复的版本。
- scope 仅填写站点域名或 global，适用场景写到 when，查找时传 tab 会使用页面域名。留空为全局。明确偏好需用户核实，AI 不可直接改写用户已确认的偏好。范围属于匹配条件，不作为安全凭证。

## 怎样抓住短暂事件

用 workflow_help 取语法摘要和模板，传 template=builtin-1 至 builtin-5 读取定义。按实际网页修改选择器与区域。完整示例见[开发计划中的可执行样例](workflow-plan.md#71-跑通第一条链的示例)。

1. 调 workflow_validate，传 tab、definition 或已保存 id、inputs。mode=locate 只读检查目标，不执行脚本或点击。先解决缺失拓展、范围不符和过期定义。
2. 调 workflow_run。一个会话一次只允许一个主动流程。requestId 可防重复提交，重复请求应带完全一致的参数。跨服务重启后旧请求 ID 无效。
3. 流程内的动作在监听安装与预热后自动开始。需要外部操作时，用只读监听流程，等 workflow_status 返回 armed 才执行触发动作。已过去且未采集的画面无法补录。
4. workflow_status 传 runId 和 waitMs 可等待至多 10 秒。不传 afterSeq 时等待终态或超时；传 afterSeq 则等待新增记录并按 nextSeq 取后续页。compact=true 减少状态和结果开销。
5. workflow_result 先获取 outputs、事件计数和证据摘要。artifact=sheet 获取编号总览，frame 加 index 从 1 起取图，media 获取经认证的临时音视频，trace 查看步骤。按 eventId 取单个事件。历史画面只能用于分析，点击前重新核对当前页面。
6. workflow_cancel 或用户接管会清理正在运行的任务。用户暂停期间仅查询状态，按主提示词每 2 秒轮询 app_status。恢复后重新确认标签页与快照，不能自动重放未确认提交。

### 定义约定

- schemaVersion 为 1。inputs 支持类型、必填、枚举、上下界、数组项目与嵌套对象等约束。参数引用写为 {"ref":"inputs.key"}。只允许访问自身属性。
- 逻辑节点有 let、set、if/elif/else、while、forEach、break、continue、return、fail。比较支持 eq、ne、lt、gt、lte、gte、contains、in、exists、truthy、match、all、any、not。正则只允许有界子集。
- timer 可设定截止点、测量 elapsedFrom 或 cancel。周期事件使用 source=timer 和 intervalMs。awaitTimer 等待计时器，mark 保存时间，sleep 让出输入队列。
- watch 来源有 dom.mutation、dom.event、dom.resize、dom.visibility、tool、network、media、color、change、timer、all、any、sequence、absence。target.selector 指定普通元素或已打开的 Shadow DOM。frame 是当前可验证子框架序号。跨文档后需重新定位。
- 工具事件支持 begin、success、failure，默认只接收外部工具，不传工具正文。监听自身步骤须显式指定 includeSelf 和 actionId。since 用步骤 ID 加 .begin 或 .end。组合来源只可引用先前定义的监听器。
- wait 等一项，race 取最先到达者，all 等各项。只读取证回调支持 extract、freeze、emit、set、mark 和释放已按键鼠的 release。call 通过受控浏览器工具发出操作。invoke 引用固定 revision 的纯步骤子流程，不允许递归。finally 只允许内部键鼠释放。
- extract 可指定 source、path、fields、column、filter、sort、group、unique、aggregate 和 limit。compute 使用隔离 QuickJS WASM，脚本用 return 返回 JSON。无 DOM、Node、文件、网络或直接操作能力。默认计算预算 50 ms、堆 16 MiB、输出 64 KiB，另有外部终止计时器。
- 默认单次 60 秒、500 步、50 个写操作、16 张证据图。最长 300 秒，循环默认最多 100 轮。只保留最近 6 次运行的临时结果，关页、导航、关闭拓展或停止服务会失效。

### 回看与精度

颜色以 sRGB 通道最大偏差判断，threshold 是符合条件的像素占比，范围 0–1。change 默认与初始基线相比，baseline=previous 可与上帧相比。consecutive、stableMs、cooldownMs、debounceMs、exitThreshold 可抑制误触。图像触发尝试使用页面呈现订阅，定时采集兜底。fps 不是保证值。区域可选像素、百分比、DOM 或画布。检测坐标和网页坐标分开，直接操作前复核 viewportCenter。

图片回看采用限额内存缓存，freeze 记录命中前后帧。warmup=true 时先预热 preMs。命中视觉条件时优先保留比较用帧。DOM 触发只提供时间相近帧，matched 为空代表无合适证据，不能把事后画面视为命中帧。

媒体回看显式指定一个 media=video 或 audio 缓冲区。使用从任务预热开始的有界临时录制，在首个对应 freeze 后按 preMs 和 postMs 解码、裁剪并重新封装为 MP4 或 M4A。不是无限时长的后台录屏。默认临时录制上限 50 MiB，超过时失败。音频取整个当前标签页，关闭服务或清理任务时释放文件。未开启视频理解时仍可使用 DOM 和图片回看。

## 插件内置记忆与 SKILL

插件文件夹可以携带 `learning` 整合包（Markdown 记忆和 SKILL.md），由宿主注册为普通记忆与技能条目，支持多个插件各自提供整合包：

- 原版文件保存在插件文件夹中，不会被记忆 / SKILL 编辑或重置改写；宿主用稳定 ID 为每条内置资料建立可编辑、带版本历史的条目，并标记来源插件。
- 关闭插件时记录继续保留在本地，只是不装载：不参与查找、读取、AI 提示和索引；重新启用后恢复。删除插件后记录仍保留在本地数据库，重新安装并启用同一插件即可恢复；被永久清理的条目会在重新同步或重置时从原版补回。
- 插件详情页设置区域提供「重置记忆」和「重置SKILL」按钮，用插件文件夹中的原版覆盖该插件对应的条目，恢复被修改、归档、移入回收站或永久删除的内容；不会改动其他记忆或技能。
- 清单字段、文件格式与大小限制见 [插件协议中的记忆与 SKILL 整合包](../plugins/README.md#记忆与-skill-整合包)。

## 数据与验证

Dev 使用当前用户数据目录下的 learning 文件夹。memories 为 Markdown，revisions 为版本快照，workflows.sqlite 为索引和运行记录，preferences.json 为自动学习设置。该文件夹与正式版隔离，不跨设备同步。备份时先关闭程序再复制完整目录。

执行 `npm run test:learning` 可在独立测试配置中运行类型检查、构建和本地验收。测试仅访问 127.0.0.1 上的页面，不使用个人登录或实际记忆库。数据和限制见[验收记录](learning-verification.md)。
