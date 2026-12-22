type P = { x: number; y: number }
const length = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)

// Approximate in CSS space so non-square percent viewports don't distort sampling.
export function samplePath(points: P[], curve: string, closed: boolean) {
  const base = points[0]
  const samples: P[] = [base]
  const add = (p: P) => {
    if (!Number.isFinite(p.x + p.y)) throw Error('路径坐标无效')
    if (length(samples[samples.length - 1], p) > 1e-6) samples.push(p)
    if (samples.length > 4096) throw Error('路径过长，请分段')
  }
  const line = (a: P, b: P) => {
    const n = Math.ceil(length(a, b) / 8)
    for (let i = 1; i <= n; i++) add({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n })
  }
  const bezier = (ps: P[]) => {
    const n = Math.max(8, Math.ceil(ps.slice(1).reduce((sum, p, i) => sum + length(ps[i], p), 0) / 7))
    for (let i = 1; i <= n; i++) {
      const t = i / n,
        q = ps.slice()
      for (let k = q.length - 1; k > 0; k--)
        for (let j = 0; j < k; j++)
          q[j] = { x: q[j].x * (1 - t) + q[j + 1].x * t, y: q[j].y * (1 - t) + q[j + 1].y * t }
      add(q[0])
    }
  }
  if (curve === 'arc') {
    const [a, b, c] = points
    const u = b.x - a.x,
      v = b.y - a.y,
      s = c.x - a.x,
      t = c.y - a.y,
      d = 2 * (u * t - v * s)
    if (Math.abs(d) < 1e-6) throw Error('圆弧需要三个不共线的坐标')
    const x = a.x + ((u * u + v * v) * t - (s * s + t * t) * v) / d,
      y = a.y + ((s * s + t * t) * u - (u * u + v * v) * s) / d
    const r = length(a, { x, y })
    for (const [p, q] of [
      [a, b],
      [b, c],
    ]) {
      const start = Math.atan2(p.y - y, p.x - x)
      let angle = Math.atan2(q.y - y, q.x - x) - start
      if (d * angle < 0) angle += Math.sign(d) * Math.PI * 2
      const n = Math.max(4, Math.ceil(Math.abs(r * angle) / 6))
      for (let i = 1; i <= n; i++)
        add({ x: x + r * Math.cos(start + (angle * i) / n), y: y + r * Math.sin(start + (angle * i) / n) })
    }
  } else if (curve === 'smooth') {
    const n = points.length
    const at = (i: number) => points[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))]
    const tangent = (a: P, b: P, c: P) => ({ x: a.x + (b.x - c.x) / 6, y: a.y + (b.y - c.y) / 6 })
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = at(i),
        b = at(i + 1)
      bezier([a, tangent(a, b, at(i - 1)), tangent(b, a, at(i + 2)), b])
    }
  } else if (curve === 'polyline') {
    for (let i = 1; i < points.length; i++) line(points[i - 1], points[i])
  } else {
    const step = curve === 'quadratic' ? 2 : 3
    for (let i = 0; i < points.length - 1; i += step) bezier(points.slice(i, i + step + 1))
  }
  if (closed) line(samples[samples.length - 1], base)
  const result: P[] = []
  for (const p of samples) {
    const q = { x: Math.round(p.x), y: Math.round(p.y) }
    if (!result.length || length(result[result.length - 1], q)) result.push(q)
  }
  if (result.length < 2 || result.length > 600) throw Error('路径需要 2–600 个有效采样点，请调整长度')
  return result
}
