import type { NativeImage, WebContents } from 'electron'
import { crop } from '../screen'
import { renderSheet } from '../sheets'
import type { Obj } from './logic'
export type Picture = { image: NativeImage; timeMs: number; region: Obj; size: number; id: number }
export function measure(data: Buffer, width: number, height: number, w: Obj, base?: Buffer) {
  const rgb = w.color ? [1, 3, 5].map((i) => parseInt(w.color.slice(i, i + 2), 16)) : null
  const valid = base?.length === data.length
  if (!rgb && !valid) return { baseline: true, ratio: 0 }
  let n = 0,
    hit = 0,
    sum = 0,
    x1 = width,
    y1 = height,
    x2 = -1,
    y2 = -1,
    sx = 0,
    sy = 0
  const tolerance = w.tolerance ?? 16
  const ignores = (w.ignore ?? []).map((r: Obj) => crop(r, { width, height }))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (ignores.length && ignores.some((r: Obj) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)) continue
      const k = (y * width + x) * 4
      const diff = Math.max(
        Math.abs(data[k] - (rgb ? rgb[2] : base![k])),
        Math.abs(data[k + 1] - (rgb ? rgb[1] : base![k + 1])),
        Math.abs(data[k + 2] - (rgb ? rgb[0] : base![k + 2])),
      )
      sum += diff
      n++
      if (rgb ? diff <= tolerance : diff > tolerance) {
        hit++
        sx += x
        sy += y
        x1 = Math.min(x1, x)
        y1 = Math.min(y1, y)
        x2 = Math.max(x2, x)
        y2 = Math.max(y2, y)
      }
    }
  return {
    ratio: n ? hit / n : null,
    mean: n ? sum / n : null,
    pixels: hit,
    total: n,
    center: hit ? { x: sx / hit, y: sy / hit } : null,
    box: hit ? { x: x1, y: y1, width: x2 - x1 + 1, height: y2 - y1 + 1 } : null,
  }
}
export function part(image: NativeImage, viewport: Obj, region: Obj | undefined, limit: number) {
  const r = crop(region ?? { x: 0, y: 0, width: viewport.width, height: viewport.height }, {
    width: viewport.width,
    height: viewport.height,
  })
  const size = image.getSize(),
    sx = size.width / viewport.width,
    sy = size.height / viewport.height
  const x = Math.floor(r.x * sx),
    y = Math.floor(r.y * sy)
  let part = image.crop({
    x,
    y,
    width: Math.min(size.width - x, Math.max(1, Math.round(r.width * sx))),
    height: Math.min(size.height - y, Math.max(1, Math.round(r.height * sy))),
  })
  const { width, height } = part.getSize()
  if (Math.max(width, height) > limit) part = part.resize(width >= height ? { width: limit } : { height: limit })
  return { image: part, region: r }
}
export class Evidence {
  private seq = 0
  rings = new Map<string, Picture[]>()
  kept: Picture[] = []
  freezes: Obj[] = []
  dropped = 0
  highWater = 0
  constructor(private cap: number) {}
  add(b: Obj, image: NativeImage, region: Obj, timeMs: number) {
    const ring = this.rings.get(b.id) ?? []
    this.rings.set(b.id, ring)
    const size = image.getSize().width * image.getSize().height * 4
    const frame = { image, timeMs, size, region, id: ++this.seq }
    const budget = b.maxBytes ?? 33554432
    if (size > budget) throw Error('BUFFER_OVERFLOW')
    ring.push(frame)
    let total = ring.reduce((n, f) => n + f.size, 0)
    while (ring.length > 1 && (total > budget || ring[0].timeMs < timeMs - (b.preMs ?? 500))) {
      if (total > budget) {
        if (b.exact) throw Error('BUFFER_OVERFLOW')
        this.dropped++
      }
      total -= ring.shift()!.size
    }
    this.highWater = Math.max(this.highWater, total)
    for (const e of this.freezes) if (e.buffer === b.id && timeMs <= e.until && timeMs >= e.timeMs) this.keep(frame, e)
    return frame
  }
  private keep(f: Picture, e: Obj) {
    if (e.frames.includes(f.id)) return
    if (!this.kept.includes(f)) {
      if (this.kept.length >= this.cap || this.kept.reduce((n, i) => n + i.size, 0) + f.size > 64 * 1024 * 1024) {
        e.partial = true
        return
      }
      this.kept.push(f)
    }
    e.frames.push(f.id)
  }
  freeze(buffer: string, timeMs: number, post: number, hit?: number, tolerance = 80) {
    if (this.freezes.length >= 64) throw Error('BUDGET_EXCEEDED')
    const e: Obj = { buffer, timeMs, until: timeMs + post, frames: [], tolerance, hit }
    this.freezes.push(e)
    const ring = this.rings.get(buffer) ?? []
    const target = ring.find((f) => f.id === hit)
    if (target) this.keep(target, e)
    for (const frame of [...ring].reverse()) if (frame.timeMs <= e.until) this.keep(frame, e)
    return e
  }
  finish() {
    this.kept.sort((a, b) => a.timeMs - b.timeMs)
    for (const e of this.freezes) {
      const frames = this.kept.filter((f) => e.frames.includes(f.id))
      const closest = (sign: number) =>
        frames.filter((f) => sign * (f.timeMs - e.timeMs) >= 0).sort((a, b) => sign * (a.timeMs - b.timeMs))[0]
      const before = closest(-1),
        after = closest(1)
      const nearest =
        frames.find((f) => f.id === e.hit) ??
        [before, after].filter(Boolean).sort((a, b) => Math.abs(a.timeMs - e.timeMs) - Math.abs(b.timeMs - e.timeMs))[0]
      e.frames = frames.map((f) => this.kept.indexOf(f) + 1)
      e.beforeMs = before ? before.timeMs - e.timeMs : null
      e.afterMs = after ? after.timeMs - e.timeMs : null
      e.actualPreMs = frames.length ? Math.max(0, e.timeMs - frames[0].timeMs) : 0
      e.matched = nearest && Math.abs(nearest.timeMs - e.timeMs) <= e.tolerance ? this.kept.indexOf(nearest) + 1 : null
      if (!e.matched) e.code = 'NO_MATCHING_FRAME'
    }
    this.rings.clear()
  }
  async result(a: Obj, shell: WebContents) {
    const offset = a.artifact === 'frame' ? (a.index ?? 1) - 1 : (a.offset ?? 0)
    const selected = this.kept.slice(offset, offset + (a.artifact === 'frame' ? 1 : Math.min(16, a.limit ?? 16)))
    if (!selected.length) throw Error('没有对应画面')
    const items = selected.map((f, i) => ({ index: offset + i + 1, timeMs: f.timeMs, region: f.region, frameId: f.id }))
    if (a.artifact === 'frame') return { items, jpeg: selected[0].image.toJPEG(93).toString('base64') }
    const images = selected.map((f) =>
      (f.image.getSize().width > 300 ? f.image.resize({ width: 300 }) : f.image).toJPEG(87).toString('base64'),
    )
    const out = await shell.executeJavaScriptInIsolatedWorld(4272, [
      {
        code:
          '(' +
          renderSheet.toString() +
          ')(...' +
          JSON.stringify([images, Math.ceil(Math.sqrt(items.length)), 280, offset, items.map((i) => i.timeMs / 1000)]) +
          ')',
      },
    ])
    return { ...out, items }
  }
}
