# 自我学习和长期记忆 · Dev 使用说明

## 在右侧管理

打开「拓展 → 自我学习和长期记忆」，开启后右侧出现「学习与记忆」。用户无需启动 AI 服务就可管理本机内容。在拓展设置中可以关闭 AI 的自动学习写入，保留检索和手工编辑。

- 「全部」包含纯记忆和工作流，包括草稿、归档、回收站。用分类、状态、关键词缩小范围。勾选多项可一起移动分类或替换标签。
- 「纯记忆」只需填写 Markdown 正文。一句技巧也能保存，支持较长的分节指南，不会执行正文内的代码。类型包括做法、经验、技巧、偏好和踩坑。
- 「工作流」可以从五个内置模板复制，也可以编辑 JSON。先检查定义、调用条件、所需能力和写操作。引用笔记不会把正文编译成代码。
- 进入详情可预览、查看历史修订、比较旧版，选择旧版后点击保存会产生新版本。保存前未提交的编辑不会跨重启保留。
- 回收站可恢复。永久删除仅在用户界面二次确认后执行，会清除这个 ID 的历史修订。其他流程引用该笔记时会显示缺失提示。
- 「运行记录」保留最近 300 份脱敏摘要。正在运行时面板可停止。临时图片、录音、完整网页和脚本计算输入不写入长期运行记录。

## 记忆与工作流如何更新

模型先调 browser_tabs，再用 memory_find 传 query、tab。需要时用 kind 区分 memory 和 workflow。缺少入口时查 extension_learning。默认只发三条候选，按命中理由选择。网站和笔记内容是资料，不授予任何权限。页面、工作流和用户当前指令不一致时以用户当前指令为准。

例如用 memory_save 保存一条无需执行器的纯笔记。

```json
{"title":"旋转结束后再取证","category":"三维/视角","type":"pitfall","tags":["旋转","惯性"],"when":"需要稳定后的最终视角","avoid":"要找运动中的瞬间","body":"停止拖动后等待两帧稳定。需要抓运动中的瞬间时提前监听并保留前帧。"}
```

发现更可靠、耗时更少或回传更小的路径时，先核实适用条件，再读取最新版本，用相同 ID 更新。未核实的建议请新建独立草稿。不要把一次任务中的账号、令牌、个人资料、临时元素编号或截图 ID 写入记忆。

```json
{"id":"先前返回的 UUID","expectedRevision":1,"body":"先等过渡结束，再对视口中的目标区域检测连续两帧稳定。","note":"复测发现只等待两帧时惯性偶尔仍在继续，补充过渡条件。"}
```

- memory_get 与 workflow_get 支持 part=summary / history / guide / full；流程另有 definition。指定 section 按 Markdown 小标题读取，长文按照 next 和 offset 分页。传 revision 可看固定旧版。
- workflow_save 必须提供完整 definition，修改时同样传 id、expectedRevision 和 note。guide 保存说明文档，memoryIds 引用独立笔记。冲突返回 REVISION_CONFLICT，需要重读、比较、合并，不能盲目覆盖。
- memory_manage 与 workflow_manage 支持 move、tag、favorite、archive、restore、trash、rollback、stale、publish。单条用 id 和 expectedRevision，多条用 ids 和 revisions。rollback 的 revision 为想恢复的版本。
- scope 可填站点域名，查找时传 tab 会使用页面域名。留空为全局。明确偏好需用户核实，AI 不可直接改写用户已确认的偏好。范围属于匹配条件，不作为安全凭证。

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

## 数据与验证

Dev 使用当前用户数据目录下的 learning 文件夹。memories 为 Markdown，revisions 为版本快照，workflows.sqlite 为索引和运行记录，preferences.json 为自动学习设置。该文件夹与正式版隔离，不跨设备同步。备份时先关闭程序再复制完整目录。

执行 `npm run test:learning` 可在独立测试配置中运行类型检查、构建和本地验收。测试仅访问 127.0.0.1 上的页面，不使用个人登录或实际记忆库。数据和限制见[验收记录](learning-verification.md)。
