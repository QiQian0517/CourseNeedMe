import { nativeImage, type NativeImage } from 'electron'
import { randomUUID } from 'node:crypto'

type Shot = { time: number; image: Buffer; thumb: Buffer }
function difference(a: Buffer, b: Buffer): number {
  let sum = 0
  for (let i = 0; i < a.length; i += 4)
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
  return sum / (a.length * 0.75)
}
// 5×7 数字直接画在缩略图下方，不依赖系统字体和网页脚本。
const glyphs: Record<string, number[]> = {
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 16, 30, 1, 1, 30],
  '6': [14, 16, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 1, 14],
  ':': [0, 4, 4, 0, 4, 4, 0],
  '.': [0, 0, 0, 0, 0, 4, 4]
}
function label(buf: Buffer, width: number, x: number, y: number, text: string, color: number[]) {
  for (const char of text) {
    glyphs[char]?.forEach((row, r) => {
      for (let i = 0; i < 5; i++)
        if (row & (16 >> i)) {
          for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) {
              buf.set(color, ((y + r * 2 + dy) * width + x + i * 2 + dx) * 4)
            }
        }
    })
    x += 12
  }
}
function sheet(shots: Shot[], offset: number): Buffer {
  const cols = Math.ceil(Math.sqrt(shots.length)),
    w = Math.min(360, Math.floor(2000 / cols)),
    h = Math.round((w * 9) / 16)
  const width = w * cols,
    height = (h + 26) * Math.ceil(shots.length / cols)
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.writeUInt32LE(0xff1c2331, i)
  shots.forEach((shot, i) => {
    const img = nativeImage.createFromBuffer(shot.image)
    const size = img.getSize()
    const scale = Math.min(w / size.width, h / size.height)
    const rw = Math.max(1, Math.floor(size.width * scale)),
      rh = Math.max(1, Math.floor(size.height * scale))
    const pixels = img.resize({ width: rw, height: rh }).toBitmap()
    const x = (i % cols) * w + Math.floor((w - rw) / 2),
      y = Math.floor(i / cols) * (h + 26) + Math.floor((h - rh) / 2)
    const left = (i % cols) * w,
      top = Math.floor(i / cols) * (h + 26) + h + 6
    const t = Math.round(shot.time * 10)
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp =
      pad(Math.floor(t / 36000)) +
      ':' +
      pad(Math.floor(t / 600) % 60) +
      ':' +
      pad(Math.floor(t / 10) % 60) +
      '.' +
      (t % 10)
    label(data, width, left + 8, top, String(i + offset), [255, 213, 108, 255])
    label(data, width, left + 54, top, stamp, [255, 255, 255, 255])
    for (let r = 0; r < rh; r++) pixels.copy(data, ((y + r) * width + x) * 4, r * rw * 4, (r + 1) * rw * 4)
  })
  return nativeImage.createFromBitmap(data, { width, height }).toJPEG(85)
}
export class Frames {
  readonly id = randomUUID()
  status = 'running'
  error: string | null = null
  shots: Shot[] = []
  processed = 0
  bytes = 0
  times: number[]
  constructor(
    readonly tab: number,
    readonly page: string,
    readonly args: Record<string, any>,
    duration: number
  ) {
    const { start, count, interval, timestamps } = args,
      end = args.end ?? duration
    if (!Number.isFinite(duration) || duration <= 0 || end > duration || end < start)
      throw Error('需要已加载的点播视频')
    const n = interval ? Math.floor((end - start) / interval) + 1 : count
    if (!timestamps && n > 100) throw Error('一次最多截取 100 张图')
    this.times =
      timestamps ??
      Array.from({ length: n }, (_, i) => start + i * (interval ?? (end - start) / Math.max(1, n - 1)))
    if (this.times.some((t) => t > duration)) throw Error('时间超出范围')
  }
  info() {
    return {
      id: this.id,
      status: this.status,
      processed: this.processed,
      total: this.times.length,
      error: this.error,
      available: this.shots.length
    }
  }
  cancel() {
    if (this.status === 'running') this.status = 'cancelled'
  }
  result(offset: number, grid: boolean, limit: number) {
    const selected = this.shots.slice(offset, offset + (grid ? limit : 1))
    if (!selected.length) throw Error('图片尚未生成')
    return {
      offset,
      count: selected.length,
      times: grid ? undefined : [selected[0].time],
      jpeg: (grid ? sheet(selected, offset) : selected[0].image).toString('base64')
    }
  }
  async run(
    capture: (time: number) => Promise<{ time: number; image: NativeImage }>,
    restore: () => Promise<void>
  ) {
    try {
      for (const t of this.times) {
        if (this.status !== 'running') return
        const { time, image } = await capture(t)
        if (this.status !== 'running') return
        const thumb = image.resize({ width: 48, height: 27 }).toBitmap()
        const mode = this.args.mode
        const refs = mode === 'scene' ? this.shots.slice(-1) : mode === 'deduplicate' ? this.shots : []
        if (!refs.some((s) => difference(s.thumb, thumb) < (mode === 'scene' ? 7 : 3))) {
          const jpeg = image.toJPEG(84)
          this.bytes += jpeg.length
          if (this.bytes > 64 * 1024 * 1024) throw Error('图片缓存已满')
          this.shots.push({ time, image: jpeg, thumb })
        }
        this.processed++
      }
    } catch (err) {
      if (this.status === 'running') {
        this.status = 'error'
        this.error =
          err instanceof Error && /^[\u4e00-\u9fff，。 ]+$/.test(err.message)
            ? err.message
            : '截帧失败，请确认播放器可见且允许定位'
      }
    } finally {
      await restore().catch(() => {})
      if (this.status === 'running') this.status = 'done'
    }
  }
}
