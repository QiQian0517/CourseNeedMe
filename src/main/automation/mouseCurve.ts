export type MouseCurve = {
  distance: number
  duration: number
  points: [number, number, number][]
}

type Point = { x: number; y: number }

export function pickMouseCurve(curves: readonly MouseCurve[], random: () => number = Math.random) {
  if (!curves.length) return undefined
  const index = Math.min(curves.length - 1, Math.max(0, Math.floor(random() * curves.length)))
  return curves[index]
}

// Space-time similarity keeps every raw sample and derivatives up to 4th order consistent.
// An explicit targetDuration stretches time uniformly while preserving all spatial samples.
export function mapMouseCurve(curve: MouseCurve, from: Point, to: Point, targetDuration?: number) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const scale = Math.hypot(dx, dy) / curve.distance
  const duration = targetDuration !== undefined && targetDuration > 0
    ? targetDuration : curve.duration * scale
  const clock = duration / curve.duration
  const points = curve.points.map(([t, nx, ny]) => ({
    at: t * clock,
    x: from.x + nx * dx - ny * dy,
    y: from.y + nx * dy + ny * dx,
  }))
  points[0] = { ...points[0], x: from.x, y: from.y, at: 0 }
  const last = points.length - 1
  points[last] = { ...points[last], x: to.x, y: to.y, at: duration }
  return { points, duration, scale }
}

// Draw a route with a recorded curve's cadence and a bounded lateral drift.
// Endpoints stay exact; humanize=false on mouse_path keeps the raw route untouched.
export function humanizeMousePath(route: readonly Point[], curve: MouseCurve, duration: number) {
  const lengths = [0]
  for (let i = 1; i < route.length; i++)
    lengths.push(lengths[i - 1] + Math.hypot(route[i].x - route[i - 1].x, route[i].y - route[i - 1].y))
  const total = lengths[lengths.length - 1]
  if (route.length < 3 || duration <= 0 || total <= 0)
    return route.map((p, i) => ({ ...p, at: duration > 0 ? duration * lengths[i] / total : 0 }))
  const progress: { t: number; p: number; side: number }[] = []
  let furthest = 0
  let maxSide = 0
  for (const [t, nx, ny] of curve.points) {
    furthest = Math.max(furthest, Math.min(1, Math.max(0, nx)))
    maxSide = Math.max(maxSide, Math.abs(ny))
    progress.push({ t: Math.min(1, Math.max(0, t / curve.duration)), p: furthest, side: ny })
  }
  progress[0].p = 0
  progress[0].side = 0
  progress[progress.length - 1].p = 1
  progress[progress.length - 1].side = 0
  const at = (u: number) => {
    let i = 1
    while (i < progress.length - 1 && progress[i].p < u) i++
    const a = progress[i - 1], b = progress[i]
    const span = b.p - a.p
    const k = span > 1e-9 ? Math.max(0, Math.min(1, (u - a.p) / span)) : 0
    return { t: a.t + (b.t - a.t) * k, side: a.side + (b.side - a.side) * k }
  }
  const amplitude = Math.min(2, total * 0.01)
  return route.map((point, i) => {
    if (i === 0 || i === route.length - 1) return { ...point, at: i === 0 ? 0 : duration }
    const sample = at(lengths[i] / total)
    let x = point.x, y = point.y
    if (maxSide > 1e-9) {
      const prev = route[i - 1], next = route[i + 1]
      const tx = next.x - prev.x, ty = next.y - prev.y
      const len = Math.hypot(tx, ty)
      if (len > 1e-9) {
        const drift = sample.side / maxSide * amplitude
        x -= ty / len * drift
        y += tx / len * drift
      }
    }
    return { x, y, at: duration * sample.t }
  })
}
