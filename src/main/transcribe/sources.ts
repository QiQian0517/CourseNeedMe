/**
 * 转写要读的音视频数据从哪里来。无论来源是什么，都归结成同一个接口：按顺序交出一段段字节，
 * 由 ffmpeg 从中解码出声音。数据只在内存里流过，不会在硬盘上留下视频文件。
 *
 * 流（HLS / DASH）复用下载器的清单解析：多码率的流挑码率最低的一档（声音都一样，下载量最小）；
 * 音视频分开的流只读音轨。
 */
import { createReadStream, promises as fs } from 'node:fs'
import type { Readable } from 'node:stream'
import { mp4Range } from './mp4Range'
import type { SpeechRange, VideoKind } from '../../shared/types'
import { decryptAes128 } from '../downloads/engines'
import { HttpError, HttpService, readAll, type Headers } from '../http'
import type { SegmentRef, StreamPlan, StreamTrack } from '../stream/plan'
import { fetchManifest, planDash } from '../stream/dash'
import { buildHlsPlan, probeHls } from '../stream/hls'

/** 给 ffmpeg 的输入格式提示；null 表示让它自己判断。 */
export type DecoderFormat = 'mpegts' | 'mp4' | 'aac' | null

/** 一个转写来源：网页上的视频，或本地文件。 */
export interface SourceInput {
  clipTrack?: 'audio'|'video'
  clipPlan?: StreamPlan
  range?: SpeechRange
  /** 视频在清单里的类型；local 表示本地文件 */
  kind: VideoKind | 'local'
  /** 视频地址，或本地文件的路径 */
  url: string
  pageUrl: string
  /** 已经知道的时长（秒） */
  duration: number | null
}

export type Interval = Required<SpeechRange>
export interface ByteSource {
  batches?: (
    signal: AbortSignal,
    covered: Interval[]
  ) => AsyncIterable<{ source: ByteSource; span: Interval } | { error: unknown; span: Interval }>
  bounds?: Interval
  range?: SpeechRange
  startAt?: number
  seekFile?: string
  format: DecoderFormat
  /** 音频总时长（秒）；不知道时为 null */
  duration: number | null
  /** 一共有多少个单位要读（流按分片算，文件按字节算）；不知道时为 null，读起来之后可能才有 */
  total: number | null
  /** 到目前为止读了多少个单位 */
  consumed: number
  /** 从头开始依次交出数据。可以调用多次：重试，或者管道方式读不了、要先存成临时文件时。 */
  open(signal: AbortSignal): AsyncIterable<Buffer>
}

export function aborted(): Error {
  return new TranscribeAbortError()
}

/** 用户主动取消。与出错的区别在于它不算失败。 */
export class TranscribeAbortError extends Error {
  constructor() {
    super('已取消')
    this.name = 'TranscribeAbortError'
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function discard(body: unknown): void {
  ;(body as Readable).destroy?.()
}

/**
 * 下载计划里的扩展名只是「存成文件时用什么后缀」，不一定是数据的实际封装：
 * 音轨标着 m4a，内容其实是 fMP4 的分片，要按 MP4 读，不能按裸 AAC 读。
 */
export function formatOf(track: StreamTrack): DecoderFormat {
  if (track.ext === 'ts') return 'mpegts'
  if (track.ext === 'mp4' || track.ext === 'm4a') return 'mp4'
  return null
}

export async function createSource(
  input: SourceInput,
  http: HttpService,
  signal: AbortSignal = new AbortController().signal
): Promise<ByteSource> {
  if (input.kind === 'local') {
    const source = fileSource(input.url, input.duration)
    if (input.range) {
      source.range = input.range
      source.seekFile = input.url
    }
    return source
  }
  if (input.kind === 'file' || input.kind === 'segment') {
    if (input.range && input.kind === 'file') {
      try {
        const selected = await mp4Range(input, http, signal)
        if (selected) return selected
      } catch {
        if (signal.aborted) throw aborted()
      }
    }
    const source = httpSource(input, http)
    source.range = input.range
    return source
  }
  return streamSource(input, http)
}

function fileSource(path: string, duration: number | null): ByteSource {
  let total: number | null = null
  let consumed = 0
  const source: ByteSource = {
    format: null,
    duration,
    get total() {
      return total
    },
    get consumed() {
      return consumed
    },
    async *open(signal) {
      const stat = await fs.stat(path)
      total = stat.size
      for await (const piece of createReadStream(path) as unknown as Readable) {
        if (signal.aborted) throw aborted()
        yield piece as Buffer
        consumed += piece.length
      }
    }
  }
  return source
}

function httpSource(input: SourceInput, http: HttpService): ByteSource {
  let total: number | null = null
  let consumed = 0
  return {
    format: null,
    duration: input.duration,
    get total() {
      return total
    },
    get consumed() {
      return consumed
    },
    async *open(signal) {
      const res = await http.open(input.url, { referer: input.pageUrl || null, timeoutMs: 30000 })
      if (res.status < 200 || res.status >= 300) {
        discard(res.body)
        throw new HttpError(`服务器返回 HTTP ${res.status}`, 'ERR_HTTP_STATUS', res.status)
      }
      const length = Number(contentLength(res.headers))
      if (length > 0) total = length
      const cancel = () => res.request.abort()
      res.body.on('error', () => {})
      signal.addEventListener('abort', cancel, { once: true })
      try {
        if (signal.aborted) {
          cancel()
          throw aborted()
        }
        for await (const piece of withIdleTimeout(res.body as unknown as Readable, cancel)) {
          if (signal.aborted) throw aborted()
          yield piece as Buffer
          consumed += piece.length
        }
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
  }
}

/** 读取过程中超过 60 秒没有新数据就中止请求，免得一直挂着。 */
async function* withIdleTimeout(body: Readable, onTimeout: () => void): AsyncIterable<Buffer> {
  let timer: NodeJS.Timeout | null = null
  const touch = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(onTimeout, 60000)
  }
  try {
    touch()
    for await (const piece of body) {
      touch()
      yield piece as Buffer
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function contentLength(headers: Headers): number {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== 'content-length') continue
    const value = headers[key]
    return Number(Array.isArray(value) ? value[0] : value)
  }
  return NaN
}

export async function mediaPlan(input: SourceInput, http: HttpService): Promise<StreamPlan> {
  const referer = input.pageUrl || null
  let plan: StreamPlan
  if (input.kind === 'hls' && input.clipTrack !== 'video') {
    // 只要声音时只读取一次清单：多码率取最低档；有独立音轨优先用音轨，下载量最小。
    const probe = await probeHls(input.url, http, referer, { audioOnly: true })
    const media = probe.audio?.segments.length ? probe.audio : probe.media
    if (media.encryption === 'unsupported')
      throw new HttpError(media.drm ? '该视频受 DRM 保护，无法转写' : '不支持 SAMPLE-AES 加密的 HLS 流', 'ERR_DRM')
    plan = {
      tracks: [{
        role: 'audio',
        ext: media.fmp4 ? 'm4a' : 'ts',
        init: media.init,
        segments: media.segments
      }],
      duration: media.totalDuration
    }
  } else if (input.kind === 'hls') {
    plan = await buildHlsPlan(input.url, http, referer, null)
  } else {
    plan = planDash(await fetchManifest(input.url, http, referer), null)
  }
  // 片段导出需要复用同一个清单，避免音轨和画面分别重新选择变体。
  return plan
}

async function streamSource(input: SourceInput, http: HttpService): Promise<ByteSource> {
  const referer = input.pageUrl || null
  const plan = input.clipPlan ?? await mediaPlan(input,http)
  const track = plan.tracks.find((item) => item.role === (input.clipTrack ?? 'audio')) ?? plan.tracks[0]
  if (input.clipTrack==='video' && track?.role!=='video') throw Error('未找到视频轨')
  if (!track) throw new HttpError('这个视频里找不到可以读取的音轨', 'ERR_NO_TRACKS')
  const range = input.range
  let startAt = 0
  let segments = track.segments
  if (range && segments.every((s) => s.seconds != null && s.seconds > 0)) {
    let cursor = 0
    segments = segments.filter((s) => {
      const start = cursor
      cursor += s.seconds!
      if (cursor <= range.start) startAt = cursor
      return cursor > range.start && start < (range.end ?? Infinity)
    })
    if (!segments.length) throw Error('所选范围内没有音频分片')
  }
  const timed = segments.every((s) => Number.isFinite(s.seconds) && s.seconds! > 0)
  const bounds = {
    start: range?.start ?? 0,
    end: Math.min(
      range?.end ?? Infinity,
      segments.reduce((t, s) => t + (s.seconds ?? 0), startAt)
    )
  }
  const refs = [...track.init, ...segments]
  const reader = new SegmentReader(http, referer, track.ext === 'ts')
  let consumed = 0
  return {
    range,
    startAt,
    bounds: timed ? bounds : undefined,
    batches: timed
      ? async function* (signal, covered) {
          // 只缓存一小组连续分片。遇到缺片先处理前一组，下一组从真实时间戳开始。
          const init: Buffer[] = []
          let pos = startAt,
            base = startAt,
            bytes = 0,
            parts: Buffer[] = []
          function batch(end: number) {
            const data = parts
            const span = { start: Math.max(bounds.start, base), end: Math.min(bounds.end, end) }
            const source: ByteSource = {
              range: span,
              startAt: base,
              format: formatOf(track),
              duration: span.end - span.start,
              total: data.length,
              consumed: 0,
              async *open(abort) {
                for (const buf of [...init, ...data]) {
                  if (abort.aborted) throw aborted()
                  yield buf
                }
              }
            }
            parts = []
            bytes = 0
            return { source, span }
          }
          let failures = 0
          for (const seg of segments) {
            if (signal.aborted) throw aborted()
            const begin = pos
            pos += seg.seconds!
            const span = { start: Math.max(bounds.start, begin), end: Math.min(bounds.end, pos) }
            if (covered.some((c) => c.start <= span.start + 0.00001 && c.end >= span.end - 0.00001)) {
              if (parts.length) yield batch(begin)
              continue
            }
            if (!init.length) for (const ref of track.init) init.push(await reader.read(ref, signal))
            let buf: Buffer
            try {
              buf = await reader.read(seg, signal)
              failures = 0
            } catch (error) {
              if (signal.aborted) throw aborted()
              if (parts.length) yield batch(begin)
              yield { error, span }
              if (++failures >= 3) return
              continue
            }
            if (!parts.length) base = begin
            parts.push(buf)
            bytes += buf.length
            if (bytes >= 32 * 1024 * 1024 || pos - base >= 45) yield batch(pos)
          }
          if (parts.length) yield batch(pos)
        }
      : undefined,
    format: formatOf(track),
    duration: input.duration ?? plan.duration,
    total: refs.length,
    get consumed() {
      return consumed
    },
    async *open(signal) {
      // 多读一片排在后面：当前这片交给 ffmpeg 时，下一片已经在路上了。
      let next: Promise<Buffer> | null = refs.length ? reader.read(refs[0], signal) : null
      for (let i = 0; i < refs.length; i++) {
        if (signal.aborted) throw aborted()
        const pending = next as Promise<Buffer>
        next = i + 1 < refs.length ? reader.read(refs[i + 1], signal) : null
        // 这一片之后可能没人来取（转写被取消）：它失败了也不能变成没人处理的拒绝。
        void next?.catch(() => undefined)
        const data = await pending
        yield data
        consumed++
      }
    }
  }
}

/** 按下载器的方式读取分片：带页面的登录信息和 Referer，支持字节范围与 AES-128 解密，失败会重试。 */
class SegmentReader {
  private readonly keys = new Map<string, Promise<Buffer>>()
  /** 播放列表用字节范围切分同一个文件、服务器又不支持 Range 时，整个文件只取一次 */
  private readonly wholes = new Map<string, Promise<Buffer>>()

  constructor(
    private readonly http: HttpService,
    private readonly referer: string | null,
    private readonly isTs: boolean
  ) {}

  async read(ref: SegmentRef, signal: AbortSignal): Promise<Buffer> {
    let lastError: unknown = null
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (signal.aborted) throw aborted()
      try {
        return await this.once(ref)
      } catch (err) {
        if (signal.aborted) throw aborted()
        lastError = err
        if (attempt < 3) await sleep(500 * 2 ** (attempt - 1))
      }
    }
    throw lastError
  }

  private async once(ref: SegmentRef): Promise<Buffer> {
    let data: Buffer
    if (ref.range) {
      const res = await this.http.open(ref.url, {
        referer: this.referer,
        headers: { Range: ref.range },
        timeoutMs: 30000
      })
      if (res.status === 206) {
        data = await readAll(res, { idleTimeoutMs: 60000 })
      } else {
        discard(res.body)
        data = sliceRange(await this.whole(ref.url), ref.range)
      }
    } else {
      data = (
        await this.http.get(ref.url, {
          referer: this.referer,
          timeoutMs: 30000,
          idleTimeoutMs: 60000,
          maxBytes: 1024 * 1024 * 1024
        })
      ).buffer
    }
    if (ref.keyUrl) data = decryptAes128(data, await this.key(ref.keyUrl), ref.keyIv, this.isTs)
    return data
  }

  private key(url: string): Promise<Buffer> {
    let pending = this.keys.get(url)
    if (!pending) {
      pending = this.http
        .get(url, { referer: this.referer, maxBytes: 1024, timeoutMs: 30000 })
        .then((res) => res.buffer)
      this.keys.set(url, pending)
      // 取失败的密钥不留在缓存里，下一个分片会再试。
      void pending.catch(() => this.keys.delete(url))
    }
    return pending
  }

  private whole(url: string): Promise<Buffer> {
    let pending = this.wholes.get(url)
    if (!pending) {
      pending = this.http
        .get(url, { referer: this.referer, timeoutMs: 30000, idleTimeoutMs: 60000, maxBytes: 256 * 1024 * 1024 })
        .then((res) => res.buffer)
      this.wholes.set(url, pending)
      void pending.catch(() => this.wholes.delete(url))
    }
    return pending
  }
}

/** 从 "bytes=起-止" 里取出区间，截出对应的那一段。 */
function sliceRange(data: Buffer, range: string): Buffer {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(range)
  if (!match) return data
  const start = Number(match[1])
  const end = match[2] ? Math.min(data.length, Number(match[2]) + 1) : data.length
  return data.subarray(start, end)
}
