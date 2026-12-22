import { setTimeout as delay } from 'node:timers/promises'
import { visualAnchor, type trackingFrame } from './spatialTrack'
type Point = { x: number; y: number }
type Frame = ReturnType<typeof trackingFrame>
type IO = {
  at: (x: number, y: number) => Point
  percent: (p: Point) => Point
  check: (p: Point) => Promise<void>
  move: (p: Point) => Promise<void>
  drag: (from: Point, to: Point) => Promise<void>
  read: () => Promise<Frame>
  text: (p: Point) => Promise<string>
}
// Rotation changes silhouettes. Shortlist small, locally similar patches at
// two scales, then let the viewer's hover label decide, never color alone.
function localCandidates(before: Frame, after: Frame, p: Point, drag: number) {
  const { width: w, height: h, clip } = before
  const sx = w / clip.width,
    sy = h / clip.height
  const x = Math.round((p.x - clip.x) * sx),
    y = Math.round((p.y - clip.y) * sy)
  const radius = Math.max(12, Math.min(50, Math.ceil(4 * drag * Math.max(sx, sy))))
  const choices: Point[] = []
  for (const size of [7, 12]) {
    if (x < size || y < size || x + size >= w || y + size >= h) continue
    const ranked: { score: number; i: number; j: number }[] = []
    const offsets: number[] = []
    for (let dy = -size; dy <= size; dy += 2)
      for (let dx = -size; dx <= size; dx += 2) offsets.push((dy * w + dx) * 4)
    const base = (y * w + x) * 4
    for (let j = Math.max(size, y - radius); j <= Math.min(h - size - 1, y + radius); j++) {
      for (let i = Math.max(size, x - radius); i <= Math.min(w - size - 1, x + radius); i++) {
        let loss = 0
        const k = (j * w + i) * 4
        for (const off of offsets)
          for (let c = 0; c < 3; c++) {
            const diff = before.data[base + off + c] - after.data[k + off + c]
            loss += Math.min(diff * diff, 6400)
          }
        ranked.push({
          score: loss / (3 * offsets.length) + (100 * ((i - x) ** 2 + (j - y) ** 2)) / (radius * radius),
          i,
          j,
        })
      }
    }
    ranked.sort((a, b) => a.score - b.score)
    let count = 0
    for (const { i, j, score } of ranked) {
      if (score > 3200 || count >= 2) break
      const candidate = { x: p.x + (i - x) / sx, y: p.y + (j - y) / sy }
      if (choices.some((q) => Math.hypot((q.x - candidate.x) * sx, (q.y - candidate.y) * sy) < 4)) continue
      choices.push(candidate)
      count++
    }
  }
  return choices
}
function change(a: Frame, b: Frame) {
  if (a.width !== b.width || a.height !== b.height) throw Error('STALE_SCENE')
  let count = 0
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.max(
        Math.abs(a.data[i] - b.data[i]),
        Math.abs(a.data[i + 1] - b.data[i + 1]),
        Math.abs(a.data[i + 2] - b.data[i + 2]),
      ) > 32
    )
      count++
  }
  return count
}
async function stableFrame(io: IO) {
  let last = await io.read()
  for (let i = 0; i < 5; i++) {
    await delay(95)
    const next = await io.read()
    if (change(last, next) < Math.max(8, last.width * last.height * 0.001)) return next
    last = next
  }
  return null
}
// An orbit gesture is viewer-defined. Only confirm the observed label and pixel change.
export async function spatialOrbit(a: any, io: IO) {
  const anchor = io.at(a.x, a.y),
    handle = io.at(...(a.handle as [number, number]))
  const end = io.at(a.handle[0] + a.dx, a.handle[1] + a.dy)
  if (Math.hypot(handle.x - end.x, handle.y - end.y) < 3) throw Error('INVALID_ARGUMENT')
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
  const label = normalize(a.label)
  const has = (text: string) => text.split(/\r?\n/).some((line) => normalize(line) === label)
  const history: { point: Point; probes: number; changedPixels: number }[] = []
  const stop = (reason: string, steps: number) => ({ verified: false, reason, steps, history })
  await io.check(anchor)
  await io.check(handle)
  await io.check(end)
  await io.move(handle)
  if (has(await io.text(handle))) return stop('LABEL_NOT_DISTINCT', 0)
  await io.move(anchor)
  if (!has(await io.text(anchor))) return stop('LABEL_MISMATCH', 0)
  let point = anchor
  for (let step = 1; step <= a.steps; step++) {
    await io.move(handle)
    if (has(await io.text(handle))) return stop('LABEL_NOT_DISTINCT', step - 1)
    const before = await stableFrame(io)
    if (!before) return stop('UNSTABLE_VIEW', step - 1)
    let tracker
    try {
      tracker = visualAnchor(before, point)
    } catch (e) {
      if (!(e instanceof Error && e.message === 'AMBIGUOUS_TARGET')) throw e
    }
    await io.drag(handle, end)
    await io.move(handle)
    const after = await stableFrame(io)
    if (!after) return stop('UNSTABLE_VIEW', step)
    const changedPixels = change(before, after)
    if (changedPixels < Math.max(16, before.width * before.height * 0.001)) return stop('NO_PROGRESS', step)
    if (has(await io.text(handle))) return stop('LABEL_NOT_DISTINCT', step)
    const projected = tracker?.(after)
    const candidates: Point[] = []
    const add = (x: number, y: number) => {
      const p = { x: Math.round(x), y: Math.round(y) }
      const c = before.clip
      if (p.x < c.x || p.y < c.y || p.x >= c.x + c.width || p.y >= c.y + c.height) return
      if (!candidates.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 3)) candidates.push(p)
    }
    if (projected) add(projected.x, projected.y)
    const dx = end.x - handle.x,
      dy = end.y - handle.y
    const nearby = localCandidates(before, after, point, Math.hypot(dx, dy))
    if (nearby.length) add(nearby[0].x, nearby[0].y)
    add(point.x, point.y)
    for (const q of nearby.slice(1)) add(q.x, q.y)
    if (nearby.length) {
      const q = nearby[0],
        r = Math.max(4, Math.min(12, Math.hypot(dx, dy) / 2))
      for (const [x, y] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ])
        add(q.x + x * r, q.y + y * r)
    }
    for (const factor of [0.5, -0.5, 1, -1, 1.5, -1.5]) {
      add(point.x + dx * factor, point.y + dy * factor)
      add(point.x - dy * factor, point.y + dx * factor)
    }
    let found = false
    const visited: Point[] = []
    for (const [i, p] of candidates.slice(0, a.probes).entries()) {
      visited.push(io.percent(p))
      await io.move(p)
      if (!has(await io.text(p))) continue
      await delay(125)
      if (!has(await io.text(p))) continue
      point = p
      history.push({ point: io.percent(p), probes: i + 1, changedPixels })
      found = true
      break
    }
    if (!found) return { ...stop('TRACK_LOST', step), visited }
  }
  return {
    verified: true,
    method: 'hover_label_and_visual_change',
    unit: 'percent',
    point: io.percent(point),
    steps: history.length,
    history,
  }
}
