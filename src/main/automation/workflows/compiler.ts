import { clean, conditions, boundedPattern, checkType, type Obj } from './logic'
import { actions, tools, parseTool } from '../tools'
import { ownerOfTool } from '../../../shared/extensions'
export const reads = new Set([
  'page_text',
  'page_find',
  'page_links',
  'page_images',
  'page_tables',
  'page_locate',
  'page_snapshot',
  'page_select',
  'page_assert',
  'page_ready',
  'page_diff',
  'page_hit_test',
  'browser_screenshot',
  'browser_screenshot_region',
  'canvas_snapshot',
  'canvas_list',
  'canvas_inspect',
  'canvas_regions',
  'scene_query',
  'video_list',
  'transcript_list',
  'task_status',
])
const key = /^[a-zA-Z_][\w-]{0,63}$/
const steps =
  'release let set if while forEach break continue call wait race all timer awaitTimer sleep mark extract compute freeze capture emit invoke return fail'.split(
    ' ',
  )
export const sources =
  'dom.event dom.mutation dom.resize dom.visibility tool color change timer network media sequence all any absence'.split(
    ' ',
  )
const id = (v: any) => {
  if (typeof v !== 'string' || !key.test(v) || ['__proto__', 'constructor', 'prototype'].includes(v))
    throw Error('无效的节点名称')
}
export function bound(x: any, min: number, max: number) {
  if (!Number.isFinite(x) || x < min || x > max) throw Error('资源或时间参数越界')
  return x
}
function predicate(v: any) {
  if (typeof v === 'boolean') return
  const names = Object.keys(v ?? {}),
    k = names[0]
  if (names.length !== 1 || !conditions.includes(k)) throw Error('无效的判断条件')
  if (k === 'not') predicate(v[k])
  else if (['all', 'any'].includes(k)) v[k].forEach(predicate)
  else if (!['exists', 'truthy'].includes(k) && (!Array.isArray(v[k]) || v[k].length !== 2))
    throw Error('比较操作需要两个值')
  if (k === 'match' && typeof v[k][1] === 'string') boundedPattern(v[k][1])
}
function validateArea(r: Obj) {
  if (!r) return
  const max = r.unit === 'percent' ? 100 : 100000
  if (r.unit && !['percent', 'px'].includes(r.unit)) throw Error('区域单位无效')
  bound(r.x, 0, max)
  bound(r.y, 0, max)
  bound(r.width, 0.001, max - r.x)
  bound(r.height, 0.001, max - r.y)
}
export function compile(
  d: Obj,
  inputs: Obj | undefined,
  visible: (n: string) => boolean,
  get: (id: string, rev: number) => Obj,
  chain: string[] = [],
) {
  clean(d)
  clean(inputs)
  if (d?.schemaVersion !== 1 || !Array.isArray(d.steps) || !d.steps.length || chain.length > 3)
    throw Error('流程版本或深度无效')
  if (inputs && d.inputs) checkType(inputs, d.inputs)
  if (d.steps.some((s: Obj) => !s) || (d.finally && !Array.isArray(d.finally))) throw Error('无效流程步骤')
  if (d.finally?.some((s: Obj) => s.op !== 'release')) throw Error('清理步骤仅可释放输入')
  if (d.outputs && !Array.isArray(d.outputs)) throw Error('无效输出')
  const budget = d.limits ?? {}
  bound(budget.timeoutMs ?? 60000, 10, 300000)
  bound(budget.maxActions ?? 50, 0, 250)
  bound(budget.maxSteps ?? 500, 1, 5000)
  bound(budget.maxBytes ?? 262144, 128, 1048576)
  bound(budget.maxImages ?? 16, 0, 64)
  const required = new Set<string>(),
    missing = new Set<string>(),
    watches = new Set<string>(),
    buffers = new Set<string>(),
    ids = new Set<string>()
  const vars = new Set(['inputs', 'event', 'error', 'item', 'index', 'run'])
  const requireTool = (name: string) => {
    if (name === 'dom.observe' || name === 'visual.buffer') return
    if (!Object.hasOwn(tools, name)) throw Error('未知依赖工具')
    required.add(name)
    if (!visible(name)) missing.add(ownerOfTool(name)?.id ?? name)
  }
  for (const name of d.requires ?? []) requireTool(name)
  if ((d.buffers?.length ?? 0) > 4 || (d.watch?.length ?? 0) > 32) throw Error('监听器数量超限')
  let bytes = 0,
    media = 0
  for (const b of d.buffers ?? []) {
    id(b.id)
    if (buffers.has(b.id)) throw Error('缓存名称重复')
    buffers.add(b.id)
    validateArea(b.region)
    bound(b.preMs ?? 500, 0, 30000)
    bound(b.fps ?? 10, 1, 60)
    bytes += bound(b.maxBytes ?? 33554432, 65536, 134217728)
    if (b.media) {
      if (!['audio', 'video'].includes(b.media) || ++media > 1) throw Error('无效的媒体缓存')
      requireTool(b.media === 'audio' ? 'screen_audio' : 'screen_record')
    }
    if (b.canvasId) requireTool('canvas_snapshot')
    if (b.width !== undefined) bound(b.width, 1, 3840)
    if (b.media && b.preMs === 0 && b.warmup) throw Error('回看需要预热时间')
  }
  if (bytes > 134217728) throw Error('缓存合计超限')
  let count = 0,
    writes = false
  function walk(nodes: any, loop = false, handler = false) {
    if (!Array.isArray(nodes)) throw Error('步骤必须是数组')
    for (const s of nodes) {
      if (!s || !steps.includes(s.op) || ++count > 500) throw Error('未知操作或定义过长')
      if (handler && !['release', 'extract', 'freeze', 'emit', 'set', 'mark'].includes(s.op))
        throw Error('监听回调只允许快速取证操作')
      if (s.id) {
        id(s.id)
        if (ids.has(s.id)) throw Error('步骤名称重复')
        ids.add(s.id)
      }
      if (s.as) {
        id(s.as)
        vars.add(s.as)
      }
      if (s.when !== undefined) predicate(s.when)
      if (s.intervalMs !== undefined) bound(s.intervalMs, 1, 300000)
      if (
        (s.op === 'wait' && s.watches) ||
        (['all', 'race'].includes(s.op) && (!Array.isArray(s.watches) || !s.watches.length))
      )
        throw Error('等待条件无效')
      if (s.op === 'timer' && !s.cancel && !s.elapsedFrom) bound(s.ms, 0, 300000)
      if (s.op === 'capture' && s.canvasId) requireTool('canvas_snapshot')
      if (s.op === 'capture' && s.width !== undefined) bound(s.width, 1, 3840)
      if (s.deadlineMs !== undefined) bound(s.deadlineMs, 1, 300000)
      if (s.timeoutMs != null) bound(s.timeoutMs, 1, 300000)
      if (s.fields && (!Array.isArray(s.fields) || s.fields.some((k: any) => typeof k !== 'string')))
        throw Error('无效字段')
      switch (s.op) {
        case 'let':
        case 'set':
          id(s.key)
          vars.add(s.key)
          break
        case 'mark':
        case 'timer':
          id(s.key ?? s.as)
          vars.add(s.key ?? s.as)
          break
        case 'if':
          predicate(s.test)
          walk(s.then, loop)
          for (const e of s.elif ?? []) {
            predicate(e.test)
            walk(e.then, loop)
          }
          walk(s.else ?? [], loop)
          break
        case 'while':
        case 'forEach':
          if (s.op === 'while') predicate(s.test)
          bound(s.maxIterations ?? 100, 1, 1000)
          walk(s.body, true)
          break
        case 'continue':
        case 'break':
          if (!loop) throw Error('循环外不允许跳转')
          break
        case 'call': {
          if (
            !reads.has(s.tool) &&
            !actions.has(s.tool) &&
            !['canvas_gesture', 'canvas_reframe', 'canvas_orbit'].includes(s.tool)
          )
            throw Error('未允许的流程工具')
          if (s.args?.password || s.args?.tab !== undefined || s.args?.observe || s.args?.expect)
            throw Error('禁止越权参数')
          requireTool(s.tool)
          if (!reads.has(s.tool)) writes = true
          if (!JSON.stringify(s.args ?? {}).includes('"ref":')) parseTool(s.tool, { ...s.args, tab: 1 })
          else {
            const shape = tools[s.tool].schema.shape
            const args = { ...s.args, tab: 1 }
            if (args.id !== undefined && ['browser_click', 'browser_type', 'browser_key'].includes(s.tool)) {
              args.element = args.id
              delete args.id
            }
            for (const k of Object.keys(args)) if (!Object.hasOwn(shape, k)) throw Error('未知工具参数')
            for (const [k, schema] of Object.entries(shape)) {
              if (JSON.stringify(args[k] ?? null).includes('"ref":')) continue
              if (!(schema as any).safeParse(args[k]).success) throw Error('工具参数不正确或缺失')
            }
          }
          break
        }
        case 'wait':
        case 'race':
        case 'all':
          for (const k of s.watches ?? [s.watch]) if (!watches.has(k)) throw Error('未声明监听器')
          break
        case 'freeze':
          if (!buffers.has(s.buffer)) throw Error('未声明缓存')
          bound(s.postMs ?? 0, 0, 30000)
          break
        case 'capture':
          validateArea(s.region)
          break
        case 'sleep':
          if (typeof s.ms !== 'object') bound(s.ms, 0, 300000)
          break
        case 'extract':
          if (s.pattern) boundedPattern(s.pattern)
          if (s.filter) predicate(s.filter)
          break
        case 'compute':
          if (typeof s.code !== 'string' || s.code.length > 8192) throw Error('计算代码无效')
          break
        case 'invoke': {
          if (!Number.isSafeInteger(s.revision) || !s.workflow || chain.includes(s.workflow))
            throw Error('必须固定子流程版本且不能递归')
          const dep = get(s.workflow, s.revision)
          if (dep.watch?.length || dep.buffers?.length) throw Error('子流程仅支持纯步骤定义')
          const child = compile(dep, undefined, visible, get, [...chain, s.workflow])
          for (const t of child.required) requireTool(t)
          writes ||= child.writes
        }
      }
    }
  }
  for (const w of d.watch ?? []) {
    id(w.id)
    if (watches.has(w.id) || !sources.includes(w.source)) throw Error('监听器类型错误或重名')
    if (w.buffer && !buffers.has(w.buffer)) throw Error('无效的回看缓存')
    if (w.canvasId) requireTool('canvas_snapshot')
    if (w.source.startsWith('dom.') || w.source === 'media') {
      if (typeof w.target?.selector !== 'string' || w.target.selector.length > 400) throw Error('需要目标选择器')
      if (
        w.source === 'dom.event' &&
        ![
          'click',
          'pointerup',
          'focus',
          'change',
          'transitionend',
          'animationend',
          'scroll',
          'play',
          'pause',
          'ended',
        ].includes(w.event)
      )
        throw Error('事件类型不支持')
    }
    if (w.frame !== undefined) bound(w.frame, 0, 47)
    if (w.target && typeof w.target.selector !== 'string') throw Error('目标需要选择器')
    if (w.source === 'color' && !/^#[0-9a-f]{6}$/i.test(w.color)) throw Error('请指定十六进制颜色')
    if (w.source === 'color' || w.source === 'change') {
      bound(w.threshold ?? 0.05, 0, 1)
      bound(w.exitThreshold ?? 0.04, 0, 1)
      bound(w.tolerance ?? 16, 0, 255)
      bound(w.consecutive ?? 1, 1, 120)
      bound(w.fps ?? 12, 1, 60)
      if ((w.ignore?.length ?? 0) > 10) throw Error('忽略区域过多')
      for (const mask of w.ignore ?? []) validateArea(mask)
    }
    if (w.source === 'timer') bound(w.delayMs ?? w.intervalMs, 1, 300000)
    if (w.intervalMs !== undefined) bound(w.intervalMs, 5, 300000)
    if (w.test) predicate(w.test)
    validateArea(w.region)
    for (const k of w.watches ?? []) if (!watches.has(k)) throw Error('组合事件只能引用之前的监听')
    watches.add(w.id)
    walk(w.onMatch ?? [], false, true)
  }
  if ((d.watch ?? []).filter((w: Obj) => ['color', 'change'].includes(w.source)).length > 4) throw Error('视觉条件过多')
  walk(d.steps)
  walk(d.onError ?? [])
  for (const s of d.steps) if (s.since && !ids.has(s.since.split('.')[0])) throw Error('无效的等待起点')
  for (const w of d.watch ?? []) if (w.since && !/\.(begin|end)$/.test(w.since)) throw Error('请注明步骤开始或结束')
  for (const s of d.steps)
    if (s.op === 'wait' && s.since) {
      const w = d.watch?.find((w: Obj) => w.id === s.watch)
      if (w?.since && w.since !== s.since) throw Error('监听起点不一致')
    }
  for (const w of d.watch ?? []) if (w.since && !ids.has(w.since.split('.')[0])) throw Error('监听起点不存在')
  const checkRefs = (v: any): void => {
    if (!v || typeof v !== 'object') return
    if (typeof v.ref === 'string' && !vars.has(v.ref.split('.')[0])) throw Error('变量未声明')
    for (const item of Object.values(v)) checkRefs(item)
  }
  checkRefs(d)
  return {
    valid: !missing.size,
    missing: [...missing],
    required: [...required],
    writes,
    count,
    bufferBytes: bytes,
    timeoutMs: budget.timeoutMs ?? 60000,
  }
}
