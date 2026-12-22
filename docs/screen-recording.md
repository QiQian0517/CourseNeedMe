# Dev · 普通标签页录制

视频理解拓展开启后可用。先查 browser_tabs，选择当前普通标签页。以下示例以 tab 4 为例。整个视口指左侧网页可见内容，不含浏览器工具栏、右侧面板、桌面或其他应用。无需语音模型。

## 先看动态拼图

用 screen_frames 启动异步任务。省略 region 时截整个视口。下面每半秒采集一次左上四分之一区域，持续 5 秒。

```json
{"tab":4,"duration":5,"interval":0.5,"region":{"x":0,"y":0,"width":50,"height":50,"unit":"percent"}}
```

得到 id 后可在同页继续操作。record_status 传 tab、id 查进度，state 为 ready 后调用 record_result。默认返回带时间戳的编号总览，offset 从 0 开始，limit 默认 16，每页最多 16 张。只看第 3 帧时传以下参数。

```json
{"tab":4,"id":"任务ID","index":3}
```

interval 最小 0.1 秒，每次任务最多 100 帧。采样从 0 秒开始，结束点不包含在内。时间和数量以实际采集为准。拼图和历史帧不用于直接点按。

## 录制画面和声音

确需连续动作时用 screen_record。以下截取网页 CSS 像素区域，输出 640 × 360 的带声 WebM，指定目标帧率和码率（kbps）。

```json
{"tab":4,"duration":8,"region":{"x":100,"y":80,"width":800,"height":450},"width":640,"height":360,"fps":12,"bitrate":900,"audioBitrate":96,"audio":true,"maxBytes":10485760}
```

- audio 默认为 true，传 false 只录画面。使用 VP8 视频和 Opus 音频。fps 为 1–60，默认 15。实际帧率取决于页面渲染和采集速度。
- screen_frames 与 screen_record 都可将 region 换为 page_locate 返回的 snapshot 和 element（控件 id），或 canvas_list 返回的 canvasId（需开启图形与空间理解）。三组选项互斥。按当前可见矩形跟踪，不会自动滚动或移除遮挡。目标移除或完全离开视口会中断。
- width 和 height 可选偶数，最高 3840 × 2160。视频保持比例并补黑边，截帧按画面比例缩小。推荐先用较小尺寸。
- 只需要原声用 screen_audio。音频始终取自整个当前标签页，无法按视觉区域分离。不会采集麦克风或整机混音。

```json
{"tab":4,"duration":10,"audioBitrate":96}
```

## 生命周期

duration 为 0.5–300 秒，默认 10 秒。maxBytes 默认 50 MiB，上限 100 MiB，超限失败并清理。每次仅一个活动任务，最多保留 6 个任务，创建 15 分钟后过期。

record_stop 传 tab 和 id 提前结束并异步封装。录音和录像的 record_result 返回本机 path、mime 和需要本次 Bearer 认证的 url，优先使用本地路径，不外传令牌。用完调用 record_clear，省略 id 会清理该标签的所有录制。

切换标签或暂停会中断正在采集的任务。登录保护页禁止采集。整页跳转、关闭标签页、关闭视频理解或停止服务会清理相关临时结果。暂停后按服务提示等待恢复。
