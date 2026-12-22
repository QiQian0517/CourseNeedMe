# 连续绘图 · Dev

使用 `browser_tabs` 确认当前普通标签。先在网页中选中画笔，确认画布区域和颜色，再调用 `mouse_path`。每次调用只绘制一笔。绘制新笔画时会先抬笔移动到起点。

```json
{
  "tab": 4,
  "points": [[100,220],[160,70],[240,350],[300,180]],
  "curve": "cubic",
  "durationMs": 1000,
  "mode": "draw",
  "verify": true
}
```

| curve | 点列 |
| --- | --- |
| polyline（默认）| 顺序连接，保留拐角 |
| smooth | Catmull–Rom 样条，穿过给定点。闭合时首尾切线平滑 |
| quadratic | 起点后每两点为控制点和终点，可连续多段 |
| cubic | 起点后每三点为两个控制点和终点，可连续多段 |
| arc | 三个不共线的点，依次为起点、经过点、终点 |

- 坐标默认相对网页视口，单位为 CSS 像素。百分比使用 `unit: "percent"`。附带 imageId 时按截图像素映射所有输入点。曲线在映射后的页面坐标中计算。不要跨拼图分区连线。
- `mode: "move"` 只移动指针。`closed: true` 闭合路径。除 smooth 外用直线回到起点。圆弧不能用相同首尾点画整圆，可用多段三次曲线。
- 最多 128 个输入点和 600 个有效采样点。durationMs 为目标用时，默认 800 毫秒，最多 10 秒。实际用时受逐点安全检查与网页响应影响，浏览器可能合并移动事件。
- `mouse_drag` 和 `mouse_path` 可传 `verify: true`，比较路径外接框向外扩展 16 CSS 像素范围内的画面。无明显变化时返回 `ok: false` 和 `NO_VISUAL_CHANGE` 并停止序列。changedRegion 是视口坐标中的变化区域。悬停或动画也可能造成像素变化，不能由此确认选中了指定图层。
- `record: true` 返回轨迹编号供 mouse_replay 悬停回放。暂停和打断时松开，不自动重绘。返回错误后先检查是否存在部分笔迹。
- 数字框用 browser_type，传字符串，例如 `"512"`。校验格式、上下限和步长。page_locate 支持 query 作为 label 别名，browser_click、browser_type、browser_key 支持 id 作为 element 别名。推荐使用工具目录中的标准字段。

运行 `npm run build` 后执行 `npm run test:drawing`。测试使用独立临时配置、本机画布和 SVG 覆盖层，不访问用户设计。
