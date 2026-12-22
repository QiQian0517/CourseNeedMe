import type { NativeImage } from 'electron'
type Box = { x: number; y: number; width: number; height: number }
// Bounded visual candidates. Never infer scene identity from color.
export function spatialRegions(image: NativeImage, viewport: Box, s: { rect: Box; clip: Box }, a: any) {
  const size = image.getSize(),
    r = s.rect,
    b = s.clip
  const [x, y, w, h] = a.region ?? [0, 0, 100, 100]
  if (x + w > 100 || y + h > 100) throw Error('INVALID_ARGUMENT')
  const left = Math.max(b.x, r.x + (r.width * x) / 100, 0),
    top = Math.max(b.y, r.y + (r.height * y) / 100, 0)
  const right = Math.min(b.x + b.width, r.x + (r.width * (x + w)) / 100, viewport.width),
    bottom = Math.min(b.y + b.height, r.y + (r.height * (y + h)) / 100, viewport.height)
  const sx = size.width / viewport.width,
    sy = size.height / viewport.height
  const ox = Math.ceil(left * sx),
    oy = Math.ceil(top * sy)
  const cw = Math.floor(right * sx) - ox,
    ch = Math.floor(bottom * sy) - oy
  if (cw < 3 || ch < 3) throw Error('OCCLUDED')
  const scale = Math.min(1, 384 / Math.max(cw, ch)),
    width = Math.max(1, Math.round(cw * scale)),
    height = Math.max(1, Math.round(ch * scale))
  const buf = image
    .crop({ x: ox, y: oy, width: cw, height: ch })
    .resize({ width, height, quality: 'good' })
    .toBitmap({ scaleFactor: 1 })
  if (buf.length !== width * height * 4) throw Error('UNSUPPORTED')
  const rgb = (i: number) => [buf[4 * i + 2], buf[4 * i + 1], buf[4 * i]]
  const hex = (v: number[]) => '#' + v.map((n) => n.toString(16).padStart(2, '0')).join('')
  const border = new Map<number, { color: number[]; n: number }>()
  let peak = 0,
    background = [0, 0, 0]
  const n = width * height
  for (let i = 0; i < n; i++) {
    if (i >= width && i < n - width && i % width !== 0 && i % width !== width - 1) continue
    const c = rgb(i),
      key = (c[0] >> 4) * 256 + (c[1] >> 4) * 16 + (c[2] >> 4)
    const v = border.get(key) ?? { color: c, n: 0 }
    border.set(key, v)
    if (++v.n > peak) {
      peak = v.n
      background = v.color
    }
  }
  const base: number[] = a.color
    ? a.color
        .slice(1)
        .match(/../g)
        .map((p: string) => parseInt(p, 16))
    : background
  const d = new Uint16Array(n)
  for (let i = 0; i < n; i++) {
    const delta = Math.max(
      Math.abs(buf[i * 4 + 2] - base[0]),
      Math.abs(buf[i * 4 + 1] - base[1]),
      Math.abs(buf[i * 4] - base[2]),
    )
    if (a.color ? delta <= a.tolerance : delta > a.tolerance)
      d[i] = 1 + Math.min(i % width ? d[i - 1] : 0, i >= width ? d[i - width] : 0)
  }
  const buckets: number[][] = []
  for (let i = n - 1; i >= 0; i--) {
    if (!d[i]) continue
    d[i] = Math.min(d[i], 1 + Math.min(i % width === width - 1 ? 0 : d[i + 1], i >= n - width ? 0 : d[i + width]))
    if (d[i] >= 2) (buckets[d[i]] ??= []).push(i)
  }
  const pct = (v: number) => Math.round(v * 1000) / 1000
  const picks: { x: number; y: number; color: string; clearanceCss: number }[] = []
  const gap = (Math.min(r.width, r.height) * a.spacing) / 100
  for (let score = buckets.length - 1; score >= 2 && picks.length < a.limit; score--) {
    for (const i of buckets[score] ?? []) {
      const px = (ox + (((i % width) + 0.5) * cw) / width) / sx - r.x,
        py = (oy + ((Math.floor(i / width) + 0.5) * ch) / height) / sy - r.y
      if (
        picks.some(
          (p) =>
            Math.hypot((p.x * r.width) / 100 - px, (p.y * r.height) / 100 - py) < Math.max(gap, p.clearanceCss),
        )
      )
        continue
      picks.push({
        x: pct((px * 100) / r.width),
        y: pct((py * 100) / r.height),
        color: hex(rgb(i)),
        clearanceCss: pct(((score - 1) * Math.min(cw / width / sx, ch / height / sy)) / Math.SQRT2),
      })
      if (picks.length >= a.limit) break
    }
  }
  return { unit: 'percent', source: 'visual_candidates', background: hex(background), picks }
}
