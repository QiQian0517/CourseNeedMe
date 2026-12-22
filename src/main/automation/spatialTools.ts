import { z } from 'zod'

const n = z.number().min(-1e9).max(1e9)
const vec = z.tuple([n, n, n])
const key = z.string().min(1).max(120)
const tab = { tab: z.number().int().positive() }
const canvas = { ...tab, canvasId: key }
const scene = { ...canvas, sceneId: key }
const write = { ...scene, expectedRevision: key }
const ids = z.array(key).min(1).max(64)
const page = {
  offset: z.number().int().min(0).max(10000000).default(0),
  limit: z.number().int().min(1).max(100).default(10),
}
const query = {
  ...scene,
  ...page,
  expectedRevision: key.optional(),
  visible: z.boolean().optional(),
  bounds: z.object({ min: vec, max: vec }).strict().optional(),
  groupBy: z.enum(['kind', 'parent', 'visible', 'label']).optional(),
  countOnly: z.boolean().default(false),
  query: z.string().max(100).optional(),
  where: z.record(z.string().max(48), z.union([z.string().max(128), z.number(), z.boolean()])).optional(),
  kind: key.optional(),
  parent: key.optional(),
  fields: z
    .array(
      z.enum(['label', 'position', 'radius', 'properties', 'kind', 'parent', 'visible', 'instance', 'anchor']),
    )
    .max(15)
    .optional(),
}
const xy = { x: n, y: n, unit: z.enum(['percent', 'px', 'css']).default('percent') }
const visualFilter = {
  region: z.tuple([n.nonnegative(), n.nonnegative(), n.positive(), n.positive()]).optional(),
  color: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .optional(),
  tolerance: z.number().int().min(0).max(255).default(36),
  spacing: z.number().min(1).max(100).default(10),
}
const method = z.enum(['estimate', 'pixels', 'rays']).default('estimate')
const plan = {
  method,
  ids,
  margin: z.number().min(0).max(0.45).default(0.1),
  samples: z.number().int().min(8).max(128).default(64),
  minVisible: z.number().min(0).max(1).default(0.95),
}
const cam = {
  position: vec,
  target: vec,
  up: vec,
  verticalFovDeg: z.number().min(1).max(175).optional(),
  zoom: z.number().positive().max(1e5).optional(),
  radius: z.number().positive().max(1e6).optional(),
}
const apply = { ...write, verifyIds: ids.optional() }
export const spatialRead = (name: string, a: Record<string, any>) =>
  !a.reveal &&
  ([
    'canvas_list',
    'canvas_inspect',
    'canvas_snapshot',
    'canvas_regions',
    'scene_inspect',
    'scene_tree',
    'scene_get',
    'scene_query',
    'scene_neighbors',
    'scene_geometry',
    'scene_export',
    'scene_project',
    'scene_visibility',
    'camera_get',
    'camera_plan',
    'scene_compute',
    'scene_pick',
    'scene_raycast',
  ].includes(name) ||
    (name === 'scene_measure' && a.source === 'local'))
export function spatialTools<T>(tool: (description: string, shape: z.ZodRawShape) => T) {
  return {
    canvas_list: tool(
      '发现主文档、可访问的嵌套 iframe（最多 8 层） 和开放影子树的画布及 SVG。先取 canvasId，再 inspect。',
      tab,
    ),
    canvas_inspect: tool('读取画布边界、适配器、sceneId 与 revision。无适配器时仅视觉操作。', canvas),
    canvas_regions: tool(
      '无场景树时在本机找可见画布前景或指定 #RRGGBB 色块的内部点。region=[左,上,宽,高] 和 spacing 用百分比。返回候选，交 canvas_probe 悬停核对。',
      {
        ...canvas,
        ...visualFilter,
        limit: z.number().int().min(1).max(24).default(6),
      },
    ),
    canvas_snapshot: tool('仅截画布可见区域，captureOnly=true 仅缓存供 image_sheet 拼图。grid 显示视口坐标。reveal 可先滚动到画布。', {
      ...canvas,
      reveal: z.boolean().default(false),
      captureOnly:z.boolean().optional(),
      grid:z.union([z.boolean(),z.number().int().min(2).max(10)]).optional(),
      cursor: z.boolean().default(false),
      scale: z.number().min(0.1).max(3).default(1),
    }),
    canvas_orbit: tool(
      '已知旋转按键时小步拖动并找回目标。label 为悬停新增的完整一行。x,y、handle、每步 dx,dy 均为画布百分比。只确认画面变化及同名标签，不能证明三维角度。',
      {
        ...canvas,
        x: n.min(0).max(100),
        y: n.min(0).max(100),
        label: z.string().trim().min(1).max(300),
        handle: z.tuple([n.min(0).max(100), n.min(0).max(100)]),
        dx: n.min(-10).max(10),
        dy: n.min(-10).max(10).default(0),
        button: z.enum(['left', 'middle', 'right']).default('left'),
        steps: z.number().int().min(1).max(3).default(1),
        probes: z.number().int().min(1).max(12).default(6),
        waitMs: z.number().int().min(100).max(800).default(400),
        settleMs: z.number().int().min(100).max(1200).default(500),
      },
    ),
    canvas_reframe: tool(
      '无相机接口时按画面反馈平移。传画布百分比 x,y 的独特纹理点，移至 toX,toY（默认中央）。handle=[x,y] 指定独立拖动位置，避免目标被鼠标高亮。仅用于已确认平移按键的画布。失败可能已移动，先重新定位。',
      {
        ...canvas,
        x: n.min(0).max(100),
        y: n.min(0).max(100),
        toX: n.min(0).max(100).default(50),
        toY: n.min(0).max(100).default(50),
        handle: z.tuple([n.min(0).max(100), n.min(0).max(100)]).optional(),
        button: z.enum(['left', 'middle', 'right']).default('right'),
        toleranceCss: n.min(3).max(40).default(6),
        maxSteps: z.number().int().min(1).max(3).default(2),
        settleMs: z.number().int().min(100).max(1200).default(450),
      },
    ),
    canvas_gesture: tool(
      '画布局部坐标，percent 百分比、px 缓冲像素、css 显示像素。旋转默认左拖、平移右拖、缩放滚轮，效果取决于站点。',
      {
        ...canvas,
        ...xy,
        feedback: z.boolean().default(true),
        action: z.enum(['hover', 'click', 'doubleClick', 'drag', 'rotate', 'pan', 'zoom', 'wheel']),
        button: z.enum(['left', 'middle', 'right']).optional(),
        toX: n.optional(),
        toY: n.optional(),
        deltaY: z.number().int().min(-4000).max(4000).optional(),
        durationMs: z.number().int().min(0).max(3000).default(330),
        reveal: z.boolean().default(false),
      },
    ),
    canvas_trace: tool(
      '短时绘制采样。details=true 返回有限批次、矩形角点及可推断的模型原点百分比。geometry=true 试算 WebGL2 顶点投影区域，传 canvas_regions 核对。原点不等于可点击对象。',
      {
        ...canvas,
        geometry: z.boolean().default(false),
        details: z.boolean().default(false),
        screenOnly: z.boolean().default(true),
        limit: z.number().int().min(1).max(32).default(8),
        durationMs: z.number().int().min(50).max(500).default(200),
      },
    ),
    canvas_find: tool(
      '无场景树时主动悬停前景点，按 query 子串筛选页面新增文本。返回画布百分比和候选标签，不点击。region=[左,上,宽,高]。无匹配不代表不存在。',
      {
        ...canvas,
        ...visualFilter,
        query: z.string().trim().min(1).max(100).optional(),
        samples: z.number().int().min(1).max(24).default(8),
        limit: z.number().int().min(1).max(12).default(5),
        waitMs: z.number().int().min(50).max(600).default(350),
      },
    ),
    canvas_probe: tool('批量悬停画布局部坐标，返回变化文本与提示。', {
      ...canvas,
      unit: xy.unit,
      points: z
        .array(z.tuple([n, n]))
        .min(1)
        .max(64),
      waitMs: z.number().int().min(20).max(600).default(150),
    }),
    scene_inspect: tool('读取当前场景版本与能力。写操作把 revision 传给 expectedRevision。', scene),
    scene_query: tool(
      '先按 query 子串、kind、parent、where 属性、visible 显示状态、bounds 世界坐标筛选。默认10条简表，groupBy 分组统计，countOnly 只计数，fields 指定列。翻页传 next 作 offset 并带 expectedRevision。',
      query,
    ),
    scene_tree: tool('按 parent 分页获取场景节点与父级。', query),
    scene_get: tool('按 ID 批量读取对象，不移动相机。', { ...scene, ids }),
    scene_neighbors: tool('查询指定对象附近的对象并按距离排序。', { ...query, id: key, radius: n.nonnegative() }),
    scene_geometry: tool('按 ID 返回世界坐标与锚点。vertices=true 分页读取单个静态网格的世界坐标顶点。', {
      ...scene,
      ids,
      ...page,
      vertices: z.boolean().default(false),
      precision: z.number().int().min(0).max(9).default(5),
      expectedRevision: key.optional(),
    }),
    scene_export: tool('分页导出场景数据，不写文件。', query),
    scene_project: tool('将世界坐标投影到画布，投影本身不证明可点击。', { ...scene, ids }),
    scene_pick: tool('获取画布坐标对应的射线命中。', { ...scene, ...xy }),
    scene_raycast: tool('输入世界坐标射线，返回候选相交对象。', { ...scene, origin: vec, direction: vec }),
    scene_visibility: tool('默认估算。rays 用实际三角网格多点射线采样几何遮挡，pixels 用离屏遮罩。', {
      ...scene,
      ids,
      method,
    }),
    scene_select: tool('原生选择，默认保持镜头，不回退到模拟点击。', {
      ...write,
      ids: ids.optional(),
      operation: z.enum(['replace', 'add', 'remove', 'clear']).default('replace'),
      mode: z.enum(['direct', 'auto']).default('direct'),
      autoFocus: z.literal(false).default(false),
    }),
    scene_measure: tool('两个点测距离或三个点测夹角。viewer 要求网页原生测量，必须附 expectedRevision。', {
      ...scene,
      ids: z.array(key).min(2).max(3),
      source: z.enum(['local', 'viewer']).default('local'),
      expectedRevision: key.optional(),
    }),
    scene_compute: tool(
      '只读几何计算。script 为隔离 JS 函数体，可用 points、items、unit，须 return JSON 可序列化值。',
      {
        ...scene,
        ids,
        operation: z.enum(['centroid', 'bounds', 'normal', 'distances', 'script']),
        script: z.string().min(1).max(12000).optional(),
      },
    ),
    scene_display: tool('临时调整支持的查看器显示，返回恢复句柄。', {
      ...write,
      ids,
      action: z.enum(['hide', 'isolate', 'opacity', 'highlight']),
      opacity: z.number().min(0).max(1).default(0.2),
    }),
    scene_restore: tool('根据 restoreId 恢复显示或相机，冲突时停止。', { ...write, restoreId: key }),
    camera_get: tool('读取相机世界坐标、方向、视角和版本。', scene),
    camera_plan: tool('不移动相机，根据目标和场景包围体采样计算建议姿态与遮挡风险。', { ...scene, ...plan }),
    camera_set: tool('写入自定义世界坐标相机，不改变投影类型。', { ...apply, ...cam }),
    camera_focus: tool(
      '计算并应用候选视角。method=rays 或 pixels 时预检最多三种姿态，未满足 minVisible 不移动。',
      {
        ...apply,
        ...plan,
      },
    ),
    camera_fit: tool('保持观察方向，将目标适配视口。', { ...apply, ids, margin: plan.margin }),
    camera_orbit: tool('绕当前目标旋转，单位为度。', { ...apply, yaw: n, pitch: n }),
  }
}
