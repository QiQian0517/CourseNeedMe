export type Obj = Record<string, any>
export const blocked = (k: string) => ['prototype', 'constructor', '__proto__'].includes(k)
export function clean(x: any, depth = 0): void {
  if (depth > 32 || (typeof x === 'number' && !Number.isFinite(x))) throw Error('无效的嵌套或数值')
  if (x && typeof x === 'object')
    for (const [k, v] of Object.entries(x)) {
      if (blocked(k)) throw Error('非法属性名')
      clean(v, depth + 1)
    }
}
export function valueAt(root: any, path: string) {
  let val = root
  for (const p of path.split('.')) {
    if (blocked(p) || val == null || !Object.hasOwn(Object(val), p)) return undefined
    val = val[p]
  }
  return val
}
export function resolve(v: any, vars: Obj): any {
  if (Array.isArray(v)) return v.map((x) => resolve(x, vars))
  if (!v || typeof v !== 'object') return v
  if (typeof v.ref === 'string' && Object.keys(v).length === 1) return valueAt(vars, v.ref)
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, vars)]))
}
export function boundedPattern(s: string) {
  if (s.length > 128 || /[(){}+*|]|\\[1-9]|\?.*\?/.test(s)) throw Error('正则超出安全子集')
  return new RegExp(s, 'iu')
}
export const conditions = [
  'all',
  'any',
  'not',
  'exists',
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'in',
  'match',
  'truthy',
]
export function test(v: any, vars: Obj): boolean {
  if (typeof v === 'boolean') return v
  const key = Object.keys(v)[0],
    arg = v[key]
  if (key === 'all') return arg.every((x: any) => test(x, vars))
  if (key === 'any') return arg.some((x: any) => test(x, vars))
  if (key === 'not') return !test(arg, vars)
  const x = resolve(arg, vars)
  if (key === 'exists') return x !== undefined
  if (key === 'truthy') return !!x
  const [a, b] = x
  if (a === undefined || b === undefined) return false
  switch (key) {
    case 'eq':
      return a === b
    case 'ne':
      return a !== b
    case 'gt':
      return a > b
    case 'gte':
      return a >= b
    case 'lt':
      return a < b
    case 'lte':
      return a <= b
    case 'contains':
      return (typeof a === 'string' || Array.isArray(a)) && a.includes(b)
    case 'in':
      return Array.isArray(b) && b.includes(a)
    case 'match':
      return boundedPattern(String(b)).test(String(a).slice(0, 4096))
    default:
      throw Error('未知条件')
  }
}
export function extract(step: Obj, vars: Obj) {
  let val = typeof step.source === 'string' ? valueAt(vars, step.source) : resolve(step.source, vars)
  if (step.path) val = valueAt(val, step.path)
  if (val == null && Object.hasOwn(step, 'fallback')) val = step.fallback
  if (step.required && val === undefined) throw Error('缺少必需字段')
  if (val === undefined) return val
  if (step.pattern) val = String(val).slice(0, 4096).match(boundedPattern(step.pattern))?.[0]
  if (step.number) val = Number(String(val).match(/[-+]?\d+(?:\.\d+)?/)?.[0])
  if (Array.isArray(val)) {
    let list: any[] = val.slice(0, 10000)
    if (step.filter) list = list.filter((item) => test(step.filter, { ...vars, item }))
    if (step.sort)
      list.sort((a, b) =>
        String(valueAt(a, step.sort)).localeCompare(String(valueAt(b, step.sort)), undefined, { numeric: true }),
      )
    if (step.desc) list.reverse()
    if (step.column) list = list.map((item) => valueAt(item, step.column))
    if (step.unique) list = [...new Set(list)]
    if (step.group)
      return list.reduce((out, item) => {
        const k = String(valueAt(item, step.group))
        if (!blocked(k)) (out[k] ??= []).push(item)
        return out
      }, Object.create(null))
    if (step.aggregate) {
      if (step.aggregate === 'count') return list.length
      if (step.aggregate === 'first') return list[0]
      if (step.aggregate === 'last') return list.at(-1)
      if (!list.length || !list.every(Number.isFinite)) throw Error('聚合要求有效数值')
      const sum = list.reduce((a, b) => a + b, 0)
      switch (step.aggregate) {
        case 'sum':
          return sum
        case 'mean':
          return sum / list.length
        case 'max':
          return Math.max(...list)
        case 'min':
          return Math.min(...list)
        case 'delta':
          return list.at(-1) - list[0]
        case 'rate':
          return (list.at(-1) - list[0]) / list[0]
        default:
          throw Error('未知聚合方法')
      }
    }
    val = list.slice(0, step.limit ?? 1000)
  }
  if (step.fields) {
    const pick = (v: any) => Object.fromEntries(step.fields.map((k: string) => [k, valueAt(v, k)]))
    val = Array.isArray(val) ? val.map(pick) : pick(val)
  }
  if (step.limit && typeof val === 'string') val = val.slice(0, step.limit)
  if (step.required && val === undefined) throw Error('缺少必需字段')
  return val
}
export function checkType(value: any, s: Obj, depth = 0) {
  if (!s || depth > 15) throw Error('输入定义过深')
  if (s.type) {
    const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value
    if (s.type === 'integer' ? !Number.isInteger(value) : s.type !== type) throw Error('参数类型错误')
  }
  if (s.enum && !s.enum.includes(value)) throw Error('参数不在选项中')
  if (typeof value === 'number' && (value < s.minimum || value > s.maximum)) throw Error('数值越界')
  if (
    typeof value === 'string' &&
    (value.length < s.minLength || value.length > s.maxLength || (s.pattern && !boundedPattern(s.pattern).test(value)))
  )
    throw Error('字符串不符合要求')
  if (Array.isArray(value)) {
    if (value.length < s.minItems || value.length > s.maxItems) throw Error('数组长度越界')
    if (s.items) for (const x of value) checkType(x, s.items, depth + 1)
  } else if (value && typeof value === 'object') {
    for (const key of s.required ?? []) if (!Object.hasOwn(value, key)) throw Error('缺少必填参数')
    for (const [k, v] of Object.entries(value)) {
      if (s.properties?.[k]) checkType(v, s.properties[k], depth + 1)
      else if (s.additionalProperties === false) throw Error('多余参数')
    }
  }
}
export function period(start: number, interval: number, now: number) {
  const count = Math.max(1, Math.floor((now - start) / interval) + 1)
  return start + count * interval
}
