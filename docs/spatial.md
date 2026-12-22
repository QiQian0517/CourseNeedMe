# 图形与空间理解 · Dev 使用说明

原生拓展 `spatial` 在右边「拓展」卡片管理。只提供 AI 工具，没有业务侧栏。关闭时只公开 `extension_spatial`。已授予开启拓展权限的客户端可提交 `{"action":"enable"}`，然后刷新 REST 或 MCP 目录。

## 按能力选择路径

1. `browser_tabs` 获取活动普通标签 ID。调用 `canvas_list`，按尺寸、位置和标签选取画布。枚举当前主文档、开放影子树和可访问的嵌套 HTTP(S) iframe。每次枚举最多检查 16 个子框架，最多 8 层，返回最多 100 个画布和 SVG。frameDepth 表示嵌套层数。子页点击会逐层校验命中，拒绝不可靠变换和登录表单，SVG 只列出宽高均不小于 64 CSS 像素的入口。
2. `canvas_inspect` 传入 tab、canvasId。读取 adapter、capabilities、sceneId 和 revision。不要把 visual 当成有场景树的引擎。
3. 若可查询，`scene_query` 按 query、kind、parent 或 where 精确属性过滤，默认 10 个结果，最大 100。可指定 fields。场景操作携带 tab、canvasId 和 sceneId。写操作另外传最近的 expectedRevision，不使用页面重载前的句柄。
4. `scene_get`、`scene_tree`、`scene_neighbors`、`scene_geometry`、`scene_export` 提供批量数据。geometry 默认提供世界锚点与包围体。单个静态网格传 vertices=true、precision、offset 和 limit 可分块读取世界空间顶点。export 返回分页 JSON。单位为 scene 时不推断物理单位。
5. `scene_project`、`scene_raycast`、`scene_pick`、`scene_visibility` 处理空间关系。可用时 centerHit 代表网格中心射线命中的首个对象。默认 visibleRatio 为包围球表面采样估计，无法证明最终像素无遮挡。透明度、材质、蒙皮、特殊投影或 HTML 浮层都可能影响结果。
6. `scene_select` 只调用实际选择接口，读回结果。隐藏、镜头外或遮挡的对象也可以按 ID 提交。应用未提供选择集时返回 DIRECT_UNAVAILABLE。不会偷偷转动镜头或改用点击。mode=auto 优先走 direct。缺少选择接口但有相机时，replace 操作只返回 projection_only 候选，applied=false。须独立核对遮挡与身份，不能把候选当作已选中。
7. `scene_compute` 提供中心、边界、法线及距离。更复杂的算法由 Harness 基于查询数据计算，再通过 `camera_set` 提交。没有网页代码执行工具。`scene_measure` 支持本地点间距离、三点夹角。viewer 来源仅适用于提供 measure 的网页。
8. `camera_get`、`camera_plan` 不移动相机。确认建议后再选用 `camera_focus`、`camera_orbit`、`camera_set` 或 `camera_fit`。相机直接应用并读回。姿态匹配不代表目标已清晰显示。必要时明确请求 `scene_display` 进行隔离、隐藏、透明或高亮。按最新 revision 和 restoreId 调用 `scene_restore`，冲突则停止。恢复句柄只在当前文档和服务会话内有效，关闭拓展前先恢复。
9. 无场景接口时使用 `canvas_snapshot`、`canvas_probe` 和 `canvas_gesture`。坐标原点在画布左上角，默认百分比；px 指绘图缓冲像素，css 指显示像素。reveal=true 才会从外向内滚动画布所在的框架和滚动容器，滚动后重新计算位置。子框架导航、画布替换或悬停中位置改变时重新获取 canvas_list。canvas_find 和 canvas_probe 会对比顶层及目标子页面的文字变化，提示仍需核对。左拖旋转、右拖平移、滚轮缩放是可替换的手势约定。反馈 changed 仅代表采样画面变化，不能证明应用动作成功。feedback=false 可跳过比较。遇到遮挡请先核对画面，不穿透覆盖层。

## 无场景树时查找屏幕目标

先用 `canvas_regions` 在本机截取可见区域，以边缘的主要颜色估计背景，寻找距背景较远的点。传入 color（例如 `#f39812`）可改为查找指定颜色，tolerance 为 RGB 各通道的最大允许偏差。region 是画布百分比数组 [左, 上, 宽, 高]，返回的 x、y 始终相对完整画布。spacing 按画布短边的百分比限制相邻候选距离。返回前检查遮挡，不传输图片。

需要文字时，直接用 `canvas_find`。例如在工具参数中加入 `{"region":[15,15,70,70],"query":"val","samples":8,"limit":3}`。它主动移动 AI 鼠标，每个候选点等待 waitMs 毫秒，筛选悬停期间新增的页面文字。暂停时只可用 canvas_regions。动态网页可能夹带其他变化，重复标签可能不会再次出现。结果来自页面文本变化，不等于已确认对象身份。执行点击前可移开鼠标，再按原坐标使用 canvas_probe 核对。缩放、旋转或滚动后重新定位。

对持续绘制的普通 WebGL2 网格，可以显式传 `canvas_trace` 的 geometry=true。最多对前 8 次候选调用尝试顶点投影，单次最多 16384 个绘制索引或顶点，位置数据跨度最多 256 KiB。不输出原始缓冲。支持常见位置属性、三分量浮点坐标和已识别的投影矩阵。实例化批次、裁剪面相交、着色器变形、离屏合成等可能无法定位或出现偏差。geometry.region 是投影包围范围，可传入 canvas_regions 或 canvas_find 缩小搜索范围。只在目标明显且实际命中验证通过时再操作。

### 无公开相机接口时旋转并找回目标

先通过 canvas_find 或 canvas_probe 取得目标点和能唯一识别它的一整行文字。canvas_find 如果返回多行，会附带 labelLines。选一条有区分度的完整标签作为 label，尽量包含层级、编号等信息。选择一个不显示该标签且允许旋转拖动的位置作为 handle。仅在已确认手势含义时使用。

```json
{"x":52,"y":46,"label":"Assembly 2 | Panel 17","handle":[35,75],"dx":2,"dy":0,"steps":1,"probes":6}
```

调用 canvas_orbit 时另带 tab、canvasId。位置与每步位移使用完整画布百分比，dx、dy 不是角度。默认左拖，最多三步。每次拖动前后等待画面稳定，比较可见区域，利用不同大小的局部纹理找候选点，再逐点悬停。匹配忽略大小写和连续空格。每步最多探测 probes 个候选点，默认 6，上限 12。只返回少量坐标与状态，不发送图像。

verified 表示画面有变化且相同标签再次出现。标签重名时无法保证同一物体。LABEL_MISMATCH 或 LABEL_NOT_DISTINCT 表示无法在目标和拖动位置之间区分标签。UNSTABLE_VIEW、NO_PROGRESS、TRACK_LOST 均会停止，画面可能已经变化，应重新读取。操作不会盲目反向拖动。可使用返回的 point 继续 canvas_reframe 校正平移。

### 无公开相机接口时校正平移

确认站点的平移按键后，使用 `canvas_reframe`。传入画布百分比坐标 x、y 和期望位置 toX、toY（默认 50、50）。选择有独特纹理的区域，可指定独立的 handle 百分比坐标和 button，默认右键。拖动后等待 settleMs，再在可见画布内查找原图案。默认至多两步，最多三步。toleranceCss 以 CSS 像素为单位，默认 6。匹配只在本机进行，不返回图像。

verified 仅表示图案的位置误差在阈值内。操作不会读取封闭相机的世界坐标。低纹理或重复纹理可能返回 AMBIGUOUS_TARGET。TRACK_LOST 或 NO_PROGRESS 表示已尝试移动但未验证成功，此时先重新定位。动画、遮挡、透视变化、高亮或仅响应 movementX 的页面都可能导致失败。需要精确对象身份时重新悬停核对。该工具不适用于未知拖动行为的编辑器。

## 引擎与协作接口

- Three.js 需要当前画布可匹配 scene、camera、renderer，适配器检查显式接入、公开全局对象、部分 A-Frame 和 React Three Fiber 场景。射线精确拾取还需要 THREE.Raycaster。直接选择需应用提供 select 和 getSelection。
- Babylon.js 通过公开引擎列表和绘图画布关联场景，测试使用 ArcRotateCamera。多个相机、父节点相机、后处理效果须单独验证。
- SVG 读取可识别图元的屏幕包围框，返回局部 CSS 像素。
- 其他渲染器可把如下对象注册到网页自己的 `window.courseNeedMeScenes` WeakMap。相同节点应使用稳定的 key 或对象引用。没有实现的操作应省略。以下是一个可查询的最小接口。

```js
window.courseNeedMeScenes ??= new WeakMap()
window.courseNeedMeScenes.set(canvas, {
  apiVersion: 1,
  canvas,
  unit: 'scene',
  objects: () => nodes.map(n => ({
    key: n.id, label: n.name, kind: 'mesh',
    position: n.worldCenter, radius: n.radius, properties: n.metadata
  }))
})
```

可选接口包括 camera()、setCamera(pose)、select(rows, operation)、getSelection() 和 measure(rows)。选择和测量接收 objects() 生成的节点，选择集返回同类节点。测量返回 value、unit 和 id。相机使用 position、target、up 三元数组，projection 为 perspective 或 orthographic，竖直视场角按度表示，正交提供 viewHeight。坐标需在同一世界空间。

## 结构查看器复验

先检查 `canvas_inspect` 返回的 adapter 与 capabilities。能力按当前画布和实例确定。坐标表、原生选择、测量、相机和遮挡验证分别判断。读取与选择可以不显示目标。展示时单独验证投影和画面。

| 适配结果 | 已验证的能力 | 限制 |
| --- | --- | --- |
| structure-loci | RCSB 4HHB 在线 Mol* 实例。查询、原生选择、距离标注、相机、恢复 | 未取得站点部署版本号。只收录原子单元。角度接口按能力探测，实站只验收距离。没有像素可见率保证 |
| atom-list | 本地第二种接口样例。按字段搜索、坐标、距离 | 需要 getCanvas 返回同一画布，selectedAtoms 提供坐标与索引。仅验证读取 |
| three / babylon | 本地 Three.js 0.188.0 与 Babylon.js 9.40.0，测试运行于 Electron 45.4.1 | 原生业务选择需查看器另行公开。深度遮罩限支持的 Three.js 场景 |
| visual | 画布截图、悬停、拖动和视觉定位 | 不推断隐藏对象、物理单位或原生测量值 |

运行 `npm run test:spatial:structure`。在 RCSB 的 4HHB 模型 1、ASM_1、共 4,779 个原子的场景内，在 A 链上，按 chain、residue、sequence、atom 查找 HEM 142 FE 和 HIS 87 NE2。两个原子均无替代构象或插入码。独立核对原始 struct_conn 的 metalc 记录。目标保留各自的装配变换，分别属于单元 4 和 0。

1. 查询、原生选择与测量阶段返回零张图，镜头位置保持不变。原子中心距 2.14331449 Å，网页原生标注 2.14 Å。
2. 单独聚焦时遵守查看器最小距离。检查两点在画面内和两处绿色选中轮廓。人工核对 `tests/artifacts/pdb-focus.jpg` 中的测量文字。未隐藏其他对象。
3. 按逆序用各步的 restoreId 恢复相机、移除本次标注、恢复选择。每次写入使用最新 expectedRevision。遇到 CONFLICT 时重新读取状态，避免覆盖后续更改。
4. 本轮结构测试 26 次调用，1 张图，响应合计 58,564 字节。独立画布测试 14 次调用，2 张图，204,512 字节。两组任务不同，不能据此推算节省比例。相同中心点任务的本地对照见 `tests/artifacts/spatial-cost.json`，textTokens 用 o200k_base 计算，图像按面积折算为 32×32 像素块，仅用于量级比较。

## 独立测试

- 仅算法运行 `npm run test:spatial:math`，无需 Electron 或构建。
- 修改应用后先运行 `npm run typecheck` 和 `npm run build`。本地测试运行 `npm run test:spatial`，包含数学、Three.js、Babylon.js、SVG、无桥接画布、自定义接口、REST、MCP 和开关检查。
- 在线实测单独运行 `npm run test:pdb`。访问 RCSB 4HHB。用通用手势旋转和缩放。测试脚本请求查看器重绘，采样时至少要捕获绘制批次或中间状态，另用通用 canvas_find 在可见区域悬停并核对页面返回的结构编号、链及残基标签。canvas_reframe 平移后须确认原生相机目标已改变，且在新坐标重新悬停能获得同一残基标签。canvas_orbit 旋转后独立核对相机方向变化和目标完整标签。此路径只使用画布操作，测试脚本独立读取相机作为对照。前后图在 tests/artifacts/pdb-before.jpg 和 pdb-after.jpg。
- `npm run test:spatial:restart` 在临时配置检查四种拓展开关组合与两次重启。上述命令均不启动视频测试，也无需转写模型。更改画布定位或相机时，无需重复运行混合回归。

## 大场景与上下文预算

1. 先查 `canvas_inspect`。有查询能力时，可从 `scene_query` 的 `{"groupBy":"kind","limit":8}` 开始。也可按 label、visible、parent 聚合。统计最多保留先遇到的 2048 个分组，other 是未返回的对象数。
2. 用 `{"query":"joint","kind":"mesh","visible":true,"bounds":{"min":[-5,-5,-5],"max":[5,5,5]},"countOnly":true}` 测试筛选范围。label 匹配忽略大小写，where 要求属性全部相等，bounds 按世界锚点判定。visible 代表对象启用显示，不能说明处于视野内。
3. 去掉 countOnly，加 `"fields":[]` 只取 ID，或加 `"fields":["label","position"]`。用返回的 next 作为下一页 offset，同时携带 expectedRevision。场景失效后重新 inspect 和查询。对少数目标用 scene_get、scene_neighbors 或 scene_measure。上面示例省略必填的 tab、canvasId 和 sceneId。
4. 大型 Three.js InstancedMesh（单批超过 1 万个）和协作式索引使用按需读取。无筛选分页只解析当前页。首次条件查询可能扫描全量，最近一次相同条件可复用匹配索引。最多 1000 万个索引条目，近邻排序最多 10 万个匹配，超限请缩小范围。普通逐对象适配仍有 12 万条保护上限。大场景禁止用残缺的遮挡列表自动规划全局相机。

在 scene-v1 中可使用 count、version()、objectAt(i) 代替 objects()。i 从 0 开始，parent 返回父对象行号。数据或顺序改变时必须更新版本，选择操作还需 indexOf(obj)。可选异步 queryPage 接收 query、kind、parent、visible、where、bounds、offset、limit、countOnly、version，返回匹配总数 total 和本页行号数组 indices。countOnly 时数组为空。允许站点把查询交给自己的 Worker 或数据库索引。返回数据以站点为来源，应用校验行号、版本和返回行的筛选条件。

## 验证和计算

- scene_visibility、camera_plan、camera_focus 支持 method=rays。对支持的 Three.js、Babylon.js 不透明网格，以每个目标包围球覆盖的 11×11 网格投射射线。samples 为穿过目标的样本数，visible 为目标排在首位的次数。blockers 按遮挡样本数返回前五个对象 ID。verified 表示有足够的几何样本，可见程度看 visibleRatio。几何采样无法判断透明混合、着色器丢弃、HTML 覆盖和最终屏幕效果。相机预检不达标时不移动，移动后按读回的实际姿态复查。
- scene_visibility、camera_plan、camera_focus 传 method=pixels 时，用离屏深度遮罩比较目标单独绘制与加入遮挡物后的像素，附 DOM 命中采样。支持静态 Three.js 不透明目标和常规透明遮挡物，最多 6 个目标。alpha_depth_mask 的 visibleRatio 按线性透过率累计，visible 统计仍有目标贡献的像素，partialPixels 是部分透过的像素数。透明目标、折射、定制着色器或非常规混合不在支持范围。结果是采样分辨率下的几何证据，特殊材质、后处理、跨框架浮层和最终人眼效果不在保证内。规划最多预检三种姿态。无达标姿态时 applied=false，保持相机。需要隔离时显式调 scene_display 并保留 restoreId。
- scene_compute 的 operation=script 在独立 Worker 的 QuickJS 中运行 JS 函数体，输入是所选对象数据副本。示例 `return points.map(p => Math.hypot(...p))`。不提供页面、Node 或网络 API。运行时堆上限 16 MiB，执行预算约 300 毫秒，宿主硬超时 2.5 秒，返回 JSON 最多 65536 字符。
- 实验性 canvas_trace 仅显式调用时短暂包装页面绘制方法，50–500 毫秒后恢复。默认只统计目标画布的 Canvas 2D、WebGL 和 WebGL2 调用或 WebGPU 纹理获取。开启 details 可取最多 limit 条去重结果，默认 8 条，最多 32 条。screenOnly 默认开启。无调用不代表画布为空。封闭 Worker、嵌套跨域框架和无公开实例的 WebGL 页面无法保证恢复对象身份。

| coverage | 证据 | 使用限制 |
| --- | --- | --- |
| render_batches_only | batches 中的 2D 矩形角点或 WebGL 绘制批次。常见变换矩阵可推算 originPercent | 原点可能位于网格外。先用 canvas_probe 或局部图核对 |
| intermediate_state_only | states 中的中间状态。tentativeOriginPercent 来自矩阵更新阶段。offscreenNdc 为离屏标准化设备坐标 | 更新时多个矩阵可能来自不同帧，不能直接点击或当作对象位置 |
| counts_only | 仅统计，或期间没有变化 | 静态场景可能没有重绘。禁止据此推测对象不存在 |

program 只在一次采样内有效。不会输出着色器、纹理、文字或原始矩阵。GPU 上下文丢失或恢复后，重新 canvas_inspect 和 scene_query，旧的场景和对象句柄失效。
