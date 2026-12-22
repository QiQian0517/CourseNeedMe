# Dev 视频理解 · 按需截取音视频

## 选择成本最低的证据

1. 优先语音识别。先用 `video_list`、`transcript_list` 检查已有转写和字幕，避免重复识别。用 `transcript_get` 的查询和上下文定位，缺失时按需 `transcript_start` 或 `transcript_retry`。
2. 需要确认画面时，只对相关时段调用 `video_frames`，通过 `task_result` 查看带编号的拼图。
3. 只对存疑的关键画面调用 `video_frame`，提高单帧宽度。
4. 只有仍需连续动作、语气或原声，且下游模型能读相应媒体时，才截取短片段。仅需声音用 `audio_clip`。任何一步取得充分证据即可结束。

## 创建片段

先调用 `browser_tabs`。在当前普通网页的 `video_list.media` 中选择非 DRM 条目的 id。这里使用 video_id，播放器 index 仅供播放和截帧。请求必须经当前本机 AI 服务认证。不开启转写也能截片段。

`video_clip` · 以 8 帧/秒导出 12 秒带声 MP4。

```json
{"tab":4,"video_id":"媒体ID","start":60,"end":72,"width":640,"height":360,"fps":8,"bitrate":600,"audioBitrate":64,"audio":true,"maxBytes":2097152}
```

`audio_clip` · 只导出同一段的声音。

```json
{"tab":4,"video_id":"媒体ID","start":60,"end":72,"format":"mp3","bitrate":96}
```

| 参数 | 规则 |
| --- | --- |
| start、end | 秒，start 默认 0，end 必填。每次 0.25–600 秒，至少保留一帧 |
| width、height | 偶数。宽 96–3840、高 96–2160。只传一边等比缩放，两边都传时等比补边，均省略时高度最多 720 |
| fps | 1–60 的整数，默认 15 |
| bitrate | kbps。视频目标 80–20000，默认 1600。独立音频目标 32–320，默认 128。MP3 向下选支持的档位 |
| audio、audioBitrate | 视频默认保留音轨，默认 96 kbps，可选 32–320。没有音轨时显式用 audio=false |
| format | 视频 MP4（MPEG-4 Part 2，声音 AAC）。音频 MP3 单声道、M4A/AAC 或 WAV。WAV 固定 16 kHz 单声道 16 位，省略 bitrate |
| maxBytes | 输出上限 16 KiB–200 MiB，默认 50 MiB。先估算码率，必要时降低目标码率重试，仍超限则失败 |

优先缩短时段，再根据任务降低分辨率与帧率。码率主要影响传输体积和细节。在同样的解码帧数和尺寸下，降低码率不保证减少模型 token。计费取决于实际模型的采样和输入处理。

## 读取与清理

- 创建调用返回 id。每隔约 2 秒以 `{"tab":4,"id":"任务ID"}` 调用 `clip_status`。state 依次为 reading、encoding、ready，另有 failed 和 cancelled。progress 为估算百分比。
- ready 时优先读取 path。仅限本机的 url 需要相同的 Bearer 请求头，不把令牌拼进链接，不把它交给第三方。响应只返回元数据，不把整段媒体编码进对话。下游客户端需自行支持该文件格式。
- 使用 `clip_cancel` 取消正在处理的任务。用 `clip_clear` 清理单项，省略 id 时清理当前标签的全部片段。每次会话最多同时运行 2 项，最多保留 8 项，创建 15 分钟后过期。
- 暂停中止正在处理的片段。导航、关标签、关闭拓展或终止服务会清理相应临时片段。片段路径不要当作持久下载路径使用。
- 支持精确范围的常规 MP4 优先按索引读数据，音频优先提取 AAC 包。带时间信息的 HLS 和静态 DASH 优先只取相交分片。strategy 标注实际读取路径；无法精确读取时可能回退到完整源文件或完整轨道，回退暂存上限为 512 MiB。maxBytes 仅限制导出结果。直播、受保护内容、缺失分片和部分编码不保证可用。

## 专项验证

`npm run build` 后执行 `npm run test:clips`。独立账号目录和本机合成视频，验证索引在头尾、无 Range、HLS、DASH 音画分轨、非整秒裁剪、尺寸与帧率、体积限制、音画变化时间、令牌、撤权与清理。四个发行目标的 FFmpeg 在打包流程中另外检查编码能力。
