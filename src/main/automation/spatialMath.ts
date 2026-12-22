// Pure, serializable geometry kernel. No renderer, DOM, or Node dependencies.
export function spatialMath() {
  type V = number[]
  type Ball = { id: string; position: V; radius: number; visible?: boolean }
  type Cam = {
    position: V
    target: V
    up: V
    verticalFovDeg: number
    projection: string
    leftHanded?: boolean
    viewHeight?: number
    minDistance?: number
    zoom?: number
  }
  const add = (a: V, b: V) => a.map((x, i) => x + b[i])
  const sub = (a: V, b: V) => a.map((x, i) => x - b[i])
  const scale = (a: V, s: number) => a.map((x) => x * s)
  const dot = (a: V, b: V) => a.reduce((s, x, i) => s + x * b[i], 0)
  const len = (a: V) => Math.hypot(...a)
  const norm = (a: V) => {
    const r = len(a)
    if (!(r > 1e-9)) throw Error('INVALID_ARGUMENT')
    return scale(a, 1 / r)
  }
  const cross = (a: V, b: V) => a.map((_, i) => a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3])
  const distance = (a: V, b: V) => len(sub(a, b))
  const rad = Math.PI / 180
  function axes(c: Cam) {
    const forward = norm(sub(c.target, c.position)),
      right = norm(cross(forward, c.up))
    return { forward, right: c.leftHanded ? scale(right, -1) : right, up: cross(right, forward) }
  }
  const half = (c: Cam, z: number) =>
    c.projection === 'orthographic'
      ? (c.viewHeight ?? 0) / 2
      : (z * Math.tan((c.verticalFovDeg * rad) / 2)) / (c.zoom ?? 1)
  function project(c: Cam, p: V, aspect: number) {
    const { forward, right, up } = axes(c),
      d = sub(p, c.position),
      z = dot(d, forward),
      h = half(c, z)
    if (z <= 0 || h <= 0) return { inFrustum: false, x: null, y: null, depth: z }
    const x = 50 + (50 * dot(d, right)) / (aspect * h),
      y = 50 - (50 * dot(d, up)) / h
    return { x, y, depth: z, inFrustum: x >= 0 && x <= 100 && y >= 0 && y <= 100 }
  }
  function ray(c: Cam, x: number, y: number, aspect: number) {
    const { forward, right, up } = axes(c)
    const off = scale(add(scale(right, (x / 50 - 1) * aspect), scale(up, 1 - y / 50)), half(c, 1))
    return c.projection === 'orthographic'
      ? { origin: add(c.position, off), direction: forward }
      : { origin: c.position, direction: norm(add(forward, off)) }
  }
  function intersection(origin: V, d: V, b: Ball) {
    const x = b.position[0] - origin[0],
      y = b.position[1] - origin[1],
      z = b.position[2] - origin[2]
    const t = x * d[0] + y * d[1] + z * d[2],
      h = b.radius * b.radius - (x * x + y * y + z * z - t * t)
    return h < 0 || t + Math.sqrt(h) < 0 ? Infinity : Math.max(0, t - Math.sqrt(h))
  }
  function visibility(c: Cam, targets: Ball[], balls: Ball[], aspect: number, steps = 9) {
    const { right, up, forward } = axes(c)
    if (targets.length * balls.length * steps > 12000000) throw Error('BUDGET_EXCEEDED')
    return targets.map((t) => {
      const point = project(c, t.position, aspect),
        blockers = new Set<string>()
      let seen = 0
      if (t.visible !== false)
        for (let i = 0; i < steps; i++) {
          const angle = i * 2.4,
            r = t.radius * 0.82 * Math.sqrt(i / steps)
          const p = add(t.position, add(scale(right, r * Math.cos(angle)), scale(up, r * Math.sin(angle))))
          if (!project(c, p, aspect).inFrustum) continue
          const origin = c.projection === 'orthographic' ? sub(p, scale(forward, point.depth)) : c.position
          const dir = norm(sub(p, origin)),
            end = distance(p, origin) - Math.sqrt(Math.max(0, t.radius * t.radius - r * r))
          const block = balls.find(
            (b) => b.id !== t.id && b.visible !== false && intersection(origin, dir, b) < end - 1e-5,
          )
          if (block) blockers.add(block.id)
          else seen++
        }
      return {
        id: t.id,
        ...point,
        visibleRatio: seen / steps,
        blockers: [...blockers],
        verified: false,
        method: 'bounding-spheres',
      }
    })
  }
  function plan(c: Cam, targets: Ball[], balls: Ball[], aspect: number, a: any) {
    const center = scale(
      targets.reduce((s, t) => add(s, t.position), [0, 0, 0]),
      1 / targets.length,
    )
    const radius = Math.max(0.01, ...targets.map((t) => distance(t.position, center) + t.radius))
    const f = Math.min(1, aspect) * (1 - 2 * a.margin)
    const dist = Math.max(c.minDistance??0, radius / Math.sin(Math.atan((f * Math.tan((c.verticalFovDeg * rad) / 2)) / (c.zoom ?? 1))))
    const dirs = [norm(sub(c.position, c.target))]
    const count = a.samples ?? 0
    if ((count + 1) * targets.length * balls.length * 5 > 30000000) throw Error('BUDGET_EXCEEDED')
    for (let i = 0; i < count; i++) {
      const y = 1 - (2 * (i + 0.5)) / count,
        r = Math.sqrt(1 - y * y)
      dirs.push([r * Math.cos(i * 2.399963), y, r * Math.sin(i * 2.399963)])
    }
    const candidates = dirs
      .map((d) => {
        const up = Math.abs(dot(d, norm(c.up))) < 0.98 ? c.up : Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
        const camera = { ...c, position: add(center, scale(d, dist)), target: center, up, radius: radius / f }
        if (c.projection === 'orthographic') {
          camera.zoom = ((c.zoom ?? 1) * (c.viewHeight ?? 1) * f) / (2 * radius)
          camera.viewHeight = (2 * radius) / f
        }
        camera.up = axes(camera).up
        const v = visibility(camera, targets, balls, aspect, 5)
        let gap = 100
        for (let i = 0; i < v.length; i++)
          for (let j = 0; j < i; j++)
            gap = Math.min(gap, Math.hypot((v[i].x! - v[j].x!) * aspect, v[i].y! - v[j].y!))
        const worst = Math.min(...v.map((p) => p.visibleRatio))
        return { camera, worst, gap, motion: 1 - dot(d, dirs[0]) }
      })
      .sort((a, b) => b.worst - a.worst || b.gap - a.gap || a.motion - b.motion)
    const best = candidates[0],
      estimates = visibility(best.camera, targets, balls, aspect)
    return {
      alternatives:candidates.slice(1,3).map(x=>x.camera),
      camera: best.camera,
      sampled: dirs.length,
      estimates,
      verified: false,
      meetsEstimate: estimates.every((x) => x.visibleRatio >= (a.minVisible ?? 0.95)),
    }
  }
  function orbit(c: Cam, yaw: number, pitch: number) {
    const { forward, right, up } = axes(c),
      y = yaw * rad,
      p = pitch * rad
    const d = add(scale(forward, Math.cos(y)), scale(right, Math.sin(y)))
    return {
      ...c,
      position: sub(
        c.target,
        scale(add(scale(d, Math.cos(p)), scale(up, Math.sin(p))), distance(c.target, c.position)),
      ),
      up: sub(scale(up, Math.cos(p)), scale(d, Math.sin(p))),
    }
  }
  return {
    add,
    sub,
    scale,
    dot,
    len,
    norm,
    cross,
    distance,
    project,
    ray,
    intersection,
    visibility,
    plan,
    orbit,
    axes,
  }
}
