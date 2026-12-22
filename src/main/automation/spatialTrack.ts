import type { NativeImage } from 'electron'
type Box = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }
type Frame = { data: Buffer; width: number; height: number; clip: Box }
export function trackingFrame(image: NativeImage, viewport: Box, clip: Box): Frame {
  const size = image.getSize(),
    sx = size.width / viewport.width,
    sy = size.height / viewport.height
  const x = Math.ceil(clip.x * sx),
    y = Math.ceil(clip.y * sy)
  const w = Math.floor((clip.x + clip.width) * sx) - x,
    h = Math.floor((clip.y + clip.height) * sy) - y
  const scale = Math.min(1, 320 / Math.max(w, h)),
    width = Math.round(w * scale),
    height = Math.round(h * scale)
  if (width < 40 || height < 40) throw Error('OCCLUDED')
  const data = image
    .crop({ x, y, width: w, height: h })
    .resize({ width, height, quality: 'good' })
    .toBitmap({ scaleFactor: 1 })
  if (data.length !== width * height * 4) throw Error('UNSUPPORTED')
  return { data, width, height, clip }
}
// Search for the same local color pattern in the visible canvas, with an ambiguity check.
// Neither the template nor the captured frame leaves this request.
export function visualAnchor(frame: Frame, point: Point) {
  const { width, height, clip, data } = frame
  const x = Math.round(((point.x - clip.x) * width) / clip.width),
    y = Math.round(((point.y - clip.y) * height) / clip.height)
  const radius = Math.min(14, Math.floor(Math.min(width, height) / 9))
  if (x < radius || y < radius || x + radius >= width || y + radius >= height) throw Error('OCCLUDED')
  const offsets: number[] = [],
    values: number[] = [],
    sums = [0, 0, 0]
  for (let dy = -radius; dy <= radius; dy += 2)
    for (let dx = -radius; dx <= radius; dx += 2) {
      const k = (dy * width + dx) * 4
      for (let channel = 0; channel < 3; channel++) {
        offsets.push(k + channel)
        const v = data[(y * width + x) * 4 + k + channel]
        sums[channel] += v
        values.push(v)
      }
    }
  const n = values.length
  const variance = values.reduce((s, v, i) => s + (v - (sums[i % 3] * 3) / n) ** 2, 0) / n
  if (variance < 100) throw Error('AMBIGUOUS_TARGET')
  const match = (current: Frame) => {
    if (current.width !== width || current.height !== height) throw Error('STALE_SCENE')
    const scores = new Float64Array(width * height)
    let best = Infinity,
      bx = 0,
      by = 0,
      second = Infinity
    // Cap individual outliers so parallax at silhouette edges cannot outweigh
    // a coherent match. Still require separation from the runner-up.
    const scale = Math.min(variance, 4800) * n
    const cutoff = scale * 0.65
    for (let j = radius; j < height - radius; j++)
      for (let i = radius; i < width - radius; i++) {
        const k = j * width + i
        let score = 0
        for (let t = 0; t < n; t++) {
          const delta = current.data[4 * k + offsets[t]] - values[t]
          score += Math.min(6400, delta * delta)
          if (score > cutoff) break
        }
        scores[k] = score
        if (score < best) {
          best = score
          bx = i
          by = j
        }
      }
    for (let j = radius; j < height - radius; j++)
      for (let i = radius; i < width - radius; i++)
        if ((j - by) ** 2 + (i - bx) ** 2 > 36) second = Math.min(second, scores[j * width + i])
    if (best > scale * 0.4 || second < best * 1.35 + scale * 0.025) return null
    let agreement = 0
    for (let t = 0; t < n; t += 3) {
      const at = 4 * (by * width + bx) + offsets[t]
      if (Math.max(...[0, 1, 2].map((c) => Math.abs(current.data[at + c] - values[t + c]))) < 42) agreement++
    }
    if (agreement < 0.55 * (n / 3)) return null
    return {
      x: point.x + ((bx - x) * clip.width) / width,
      y: point.y + ((by - y) * clip.height) / height,
      errorRatio: Math.round((1000 * best) / (variance * n)) / 1000,
    }
  }
  if (!match(frame)) throw Error('AMBIGUOUS_TARGET')
  return match
}
