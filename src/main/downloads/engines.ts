import { createDecipheriv } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import type { ClientRequest, DownloadItem, IncomingMessage } from 'electron'
import {
  contentTypeOf,
  describeError,
  describeHttpStatus,
  headerValue,
  HttpError,
  isRefused,
  readAll,
  toHttpError,
  type HttpService,
  type OpenedResponse
} from '../http'
import type { SegmentRef, StreamPlan, StreamTrack } from '../stream/plan'
import { runFfmpeg, type FfmpegHandle } from './ffmpeg'

export type StopReason = 'pause' | 'cancel'

/** 引擎在暂停 / 取消时抛出，管理器据此区分「用户主动停止」和「出错」。 */
export class EngineStopped extends Error {
  constructor(readonly reason: StopReason) {
    super(`download ${reason === 'pause' ? 'paused' : 'cancelled'}`)
    this.name = 'EngineStopped'
  }
}

export interface ProgressUpdate {
  phase?: 'downloading' | 'processing'
  received?: number
  total?: number | null
  percent?: number | null
  detail?: string | null
  /** 解析出播放列表后才能确定的最终扩展名 */
  ext?: string
  warning?: string
}

export interface StagedFile {
  path: string
  ext: string
  role?: 'video' | 'audio'
}

export interface EngineHost {
  http: HttpService
  referer: string
  segmentConcurrency: number
  ffmpeg: string | null
  remuxToMp4: boolean
  isStopped: () => StopReason | null
  onBytes: (count: number) => void
  onProgress: (update: ProgressUpdate) => void
  /** 把下载完成的中间文件搬到下载目录，登记为任务产物。 */
  finalize: (staged: StagedFile[]) => void | Promise<void>
}

export interface Engine {
  run(): Promise<void>
  pause(): void
  cancel(): void
}

/** 分片流任务在暂停 / 续传之间需要保留的进度。 */
export interface StreamState {
  plan: StreamPlan | null
  workDir: string
  partsDir: string
  /** 已完成的分片，键为 "轨道序号:分片序号" */
  done: Set<string>
  sizes: Map<string, number>
  receivedTotal: number
  segmentTotal: number
}

/* --------------------------------- 工具函数 --------------------------------- */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Electron 的类型定义里 IncomingMessage 没有 destroy，运行时它是 Node 可读流，可以直接销毁。 */
function discardBody(body: IncomingMessage): void {
  ;(body as unknown as Readable).destroy?.()
}

/**
 * 拿不到播放列表时，把「被服务器拒绝」翻译成用户能照做的提示。
 * 很多站点的播放地址带时效签名：列表里的那个是页面播放时抓到的，过一会儿就失效，重新播放会换一个新的。
 */
function explainPlaylistFailure(err: unknown): unknown {
  const failure = toHttpError(err)
  if (failure.code !== 'ERR_HTTP_STATUS' || !isRefused(failure)) return err
  return new HttpError(
    `服务器拒绝提供播放列表（HTTP ${failure.status}）。播放地址通常有时效，过期后就会失效：` +
      '请在页面上重新播放一次，再点「继续」；如果列表里出现了同一视频的新条目，直接下载新条目',
    failure.code,
    failure.status,
    failure.retriable
  )
}

function checkStop(host: EngineHost): void {
  const stopped = host.isStopped()
  if (stopped) throw new EngineStopped(stopped)
}

async function sleepInterruptible(ms: number, isStopped: EngineHost['isStopped']): Promise<void> {
  const until = Date.now() + ms
  for (;;) {
    const stopped = isStopped()
    if (stopped) throw new EngineStopped(stopped)
    const left = until - Date.now()
    if (left <= 0) return
    await sleep(Math.min(200, left))
  }
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await fs.stat(path)).size
  } catch {
    return 0
  }
}

const TS_PACKET_SIZE = 188
/** 服务器不支持 Range 时，整个取回内存再切的文件大小上限。 */
const WHOLE_FILE_LIMIT = 256 * 1024 * 1024

/**
 * AES-128-CBC 解密并去掉 PKCS#7 填充。分片长度不是 16 的倍数时规范要求补齐，解密后必须去掉，
 * 否则拼接出的文件在分片交界处会对不上。分片恰好对齐时规范不补，末尾可能碰巧长得像填充；
 * TS 分片再用「去掉后是否正好对齐 188 字节的包」确认一次。
 */
export function decryptAes128(data: Buffer, key: Buffer, iv: Buffer | null | undefined, isTs: boolean): Buffer {
  if (!iv || iv.length !== 16 || key.length !== 16) throw new HttpError('分片密钥无效', 'ERR_KEY')
  const decipher = createDecipheriv('aes-128-cbc', key, iv)
  decipher.setAutoPadding(false)
  const out = Buffer.concat([decipher.update(data), decipher.final()])
  if (out.length === 0) return out
  const padding = out[out.length - 1]
  const looksPadded =
    padding >= 1 && padding <= 16 && out.subarray(out.length - padding).every((byte) => byte === padding)
  if (!looksPadded) return out
  if (isTs && (out.length - padding) % TS_PACKET_SIZE !== 0) return out
  return out.subarray(0, out.length - padding)
}

/* --------------------------------- 文件引擎 --------------------------------- */

/** 直接下载一个完整文件，支持基于 Range 的暂停续传。 */
export class FileEngine implements Engine {
  private request: ClientRequest | null = null

  constructor(
    private readonly host: EngineHost,
    private readonly url: string,
    private readonly partPath: string,
    private readonly ext: string
  ) {}

  pause(): void {
    this.request?.abort()
  }

  cancel(): void {
    this.request?.abort()
  }

  async run(): Promise<void> {
    await fs.mkdir(dirname(this.partPath), { recursive: true })
    let attempt = 0
    for (;;) {
      checkStop(this.host)
      try {
        await this.attempt()
        checkStop(this.host)
        this.host.onProgress({ percent: 100, detail: null })
        await this.host.finalize([{ path: this.partPath, ext: this.ext }])
        return
      } catch (err) {
        const stopped = this.host.isStopped()
        if (stopped) throw new EngineStopped(stopped)
        const httpError = toHttpError(err)
        attempt++
        if (!httpError.retriable || attempt > 5) throw httpError
        this.host.onProgress({ detail: `网络中断，正在重试（${attempt}/5）…` })
        await sleepInterruptible(Math.min(6000, 600 * attempt), this.host.isStopped)
      }
    }
  }

  private async attempt(): Promise<void> {
    const { host, url, partPath } = this
    let start = await fileSize(partPath)
    const res = await host.http.open(url, {
      referer: host.referer,
      headers: start > 0 ? { Range: `bytes=${start}-` } : undefined
    })
    if (res.status < 200 || res.status >= 300) {
      discardBody(res.body)
      throw new HttpError(describeHttpStatus(res.status), 'ERR_HTTP_STATUS', res.status)
    }
    // 过期或需要登录的直链常常返回一个 200 的错误页，这里提前识别出来。
    const contentType = contentTypeOf(res.headers)
    if (contentType.startsWith('text/') || contentType === 'application/json' || contentType.endsWith('+json')) {
      discardBody(res.body)
      throw new HttpError('链接返回的是网页而不是视频，可能已失效或需要登录后才能下载', 'ERR_NOT_MEDIA')
    }

    let total: number | null = null
    if (res.status === 206) {
      const range = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(headerValue(res.headers, 'content-range') ?? '')
      if (range) {
        const serverStart = Number(range[1])
        if (serverStart !== start) {
          await fs.truncate(partPath, serverStart)
          start = serverStart
        }
        if (range[3] !== '*') total = Number(range[3])
      }
    } else {
      start = 0
      const length = Number(headerValue(res.headers, 'content-length'))
      total = Number.isFinite(length) && length > 0 ? length : null
    }

    this.request = res.request
    try {
      await this.pipe(res, partPath, start, total)
    } finally {
      this.request = null
    }

    const size = await fileSize(partPath)
    if (size === 0) throw new HttpError('服务器返回了空文件，链接可能已失效', 'ERR_EMPTY')
    if (total != null && size < total) {
      throw new HttpError('连接中断，文件未下载完整', 'ERR_INCOMPLETE', undefined, true)
    }
    if (total != null) host.onProgress({ received: size, total, percent: 100 })
  }

  private pipe(res: OpenedResponse, partPath: string, start: number, total: number | null): Promise<void> {
    const { host } = this
    const body = res.body as unknown as Readable
    return new Promise<void>((resolve, reject) => {
      const ws = createWriteStream(partPath, { flags: start > 0 ? 'a' : 'w' })
      let received = start
      let ended = false
      let settled = false
      let failure: Error | null = null
      const settle = (err: Error | null): void => {
        if (settled) return
        settled = true
        clearTimeout(idle)
        if (err) reject(err)
        else resolve()
      }
      const idle = setTimeout(() => {
        failure = new HttpError('读取数据超时', 'ERR_TIMEDOUT', undefined, true)
        res.request.abort()
      }, 60000)

      body.on('data', (chunk: Buffer) => {
        if (failure) return
        received += chunk.length
        host.onBytes(chunk.length)
        host.onProgress({ received, total })
        idle.refresh()
        if (!ws.write(chunk)) {
          body.pause()
          ws.once('drain', () => body.resume())
        }
        const stopped = host.isStopped()
        if (stopped) {
          failure = new EngineStopped(stopped)
          res.request.abort()
        }
      })
      body.on('end', () => {
        ended = true
        ws.end(() => settle(failure))
      })
      body.on('error', (err) => {
        if (!failure) failure = toHttpError(err)
      })
      body.on('close', () => {
        if (ended) return
        if (!failure) failure = new HttpError('连接中断', 'ERR_INCOMPLETE', undefined, true)
        ws.end(() => settle(failure))
      })
      ws.on('error', (err) => {
        failure ??= toHttpError(err)
        ended = true
        settle(failure)
      })
    })
  }
}

/* --------------------------------- 分片流引擎 -------------------------------- */

/** 下载 HLS / DASH 的所有分片并按顺序拼接；有 ffmpeg 时再合并音轨或转封装。 */
export class StreamEngine implements Engine {
  private readonly inFlight = new Set<ClientRequest>()
  private readonly keys = new Map<string, Buffer>()
  private readonly wholeFiles = new Map<string, Promise<Buffer>>()
  private ffmpegHandle: FfmpegHandle | null = null
  private inflightBytes = 0

  constructor(
    private readonly host: EngineHost,
    private readonly state: StreamState,
    private readonly buildPlan: () => Promise<StreamPlan>
  ) {}

  pause(): void {
    this.abortInFlight()
    this.ffmpegHandle?.kill()
  }

  cancel(): void {
    this.abortInFlight()
    this.ffmpegHandle?.kill()
  }

  private abortInFlight(): void {
    for (const request of this.inFlight) request.abort()
  }

  async run(): Promise<void> {
    const { host, state } = this
    if (!state.plan) {
      host.onProgress({ detail: '正在解析播放列表…' })
      const plan = await this.buildPlan().catch((err: unknown) => {
        throw explainPlaylistFailure(err)
      })
      checkStop(host)
      state.plan = plan
      state.segmentTotal = plan.tracks.reduce((n, t) => n + t.segments.length, 0)
      await fs.mkdir(state.partsDir, { recursive: true })
      if (plan.tracks.length === 1) host.onProgress({ ext: plan.tracks[0].ext })
    }
    const plan = state.plan

    for (let i = 0; i < plan.tracks.length; i++) {
      await this.downloadTrack(plan.tracks[i], i)
      checkStop(host)
    }

    host.onProgress({ phase: 'processing', detail: '正在合并分片…' })
    const outDir = join(state.workDir, 'out')
    await fs.mkdir(outDir, { recursive: true })
    const staged: (StagedFile & { track: StreamTrack })[] = []
    for (let i = 0; i < plan.tracks.length; i++) {
      checkStop(host)
      const track = plan.tracks[i]
      const out = join(outDir, `track-${i}.${track.ext}`)
      await this.concatTrack(track, i, out)
      staged.push({ path: out, ext: track.ext, role: track.role, track })
    }

    let outputs: StagedFile[] = staged
    if (host.ffmpeg) {
      const video = staged.find((s) => s.role === 'video')
      const mux = staged.length > 1
      const remux = !mux && !!video && video.ext === 'ts' && host.remuxToMp4
      if (mux || remux) {
        host.onProgress({ detail: mux ? '正在合并音视频…' : '正在转封装为 MP4…' })
        // VP9 / AV1 + Opus 放进 mkv 最稳妥，H.264 / HEVC + AAC 用 mp4。
        const outExt = staged.every((s) => s.ext === 'webm') ? 'mkv' : 'mp4'
        const out = join(outDir, `output.${outExt}`)
        const inputs = staged.flatMap((s) => ['-i', s.path])
        const faststart = outExt === 'mp4' ? ['-movflags', '+faststart'] : []
        try {
          await runFfmpeg(host.ffmpeg, [...inputs, '-c', 'copy', ...faststart, out], (handle) => {
            this.ffmpegHandle = handle
          })
          checkStop(host)
          outputs = [{ path: out, ext: outExt }]
        } catch (err) {
          checkStop(host)
          // 转封装失败（例如编码不兼容容器）时退回到原始文件，而不是让整个任务失败。
          outputs = staged
          host.onProgress({ warning: `ffmpeg 处理失败，已保留原始格式的文件：${describeError(err)}` })
        } finally {
          this.ffmpegHandle = null
        }
      }
    }

    checkStop(host)
    // 中间文件由 finalize 负责清理。
    await host.finalize(outputs.map(({ path, ext, role }) => ({ path, ext, role })))
  }

  private reportProgress(): void {
    const { state, host } = this
    const done = state.done.size
    // 用已完成分片的平均大小估算正在下载的那几个完成了多少。
    const avg = done > 0 ? state.receivedTotal / done : 0
    const inflight = avg > 0 ? this.inflightBytes / avg : 0
    const percent = state.segmentTotal > 0 ? Math.min(99.5, ((done + inflight) / state.segmentTotal) * 100) : null
    host.onProgress({
      received: state.receivedTotal,
      total: null,
      percent,
      detail: `分片 ${done}/${state.segmentTotal}`
    })
  }

  private async downloadTrack(track: StreamTrack, trackIndex: number): Promise<void> {
    const dir = join(this.state.partsDir, `t${trackIndex}`)
    await fs.mkdir(dir, { recursive: true })
    const total = track.segments.length
    let next = 0
    let failure: unknown = null
    const worker = async (): Promise<void> => {
      try {
        for (;;) {
          if (failure) return
          checkStop(this.host)
          const index = next++
          if (index >= total) return
          await this.fetchSegment(track.segments[index], index, total, trackIndex, track.ext === 'ts', dir)
        }
      } catch (err) {
        failure ??= err
        this.abortInFlight()
      }
    }
    const count = Math.max(1, Math.min(this.host.segmentConcurrency, total))
    await Promise.all(Array.from({ length: count }, worker))
    if (failure) throw failure
  }

  private async fetchSegment(
    segment: SegmentRef,
    index: number,
    total: number,
    trackIndex: number,
    isTs: boolean,
    dir: string
  ): Promise<void> {
    const { host, state } = this
    const key = `${trackIndex}:${index}`
    // 暂停后继续：已落盘的分片直接跳过。
    if (state.done.has(key)) return

    const file = join(dir, String(index).padStart(6, '0'))
    let lastError: unknown = null
    for (let attempt = 1; attempt <= 4; attempt++) {
      checkStop(host)
      let mine = 0
      try {
        const res = await host.http.open(segment.url, {
          referer: host.referer,
          headers: segment.range ? { Range: segment.range } : undefined
        })
        if (res.status < 200 || res.status >= 300) {
          discardBody(res.body)
          throw new HttpError(describeHttpStatus(res.status), 'ERR_HTTP_STATUS', res.status, res.status >= 500)
        }
        let buffer: Buffer
        try {
          if (segment.range && res.status !== 206) {
            discardBody(res.body)
            // 整份文件可能由多个分片共用，已接收的字节不记在这一个分片名下，只计入速度。
            buffer = await this.sliceFromWhole(segment, (count) => host.onBytes(count))
          } else {
            this.inFlight.add(res.request)
            buffer = await readAll(res, {
              idleTimeoutMs: 60000,
              maxBytes: 1024 * 1024 * 1024,
              shouldStop: host.isStopped,
              onData: (count) => {
                mine += count
                this.inflightBytes += count
                host.onBytes(count)
              }
            })
          }
        } finally {
          this.inFlight.delete(res.request)
          this.inflightBytes -= mine
        }
        if (segment.keyUrl) {
          const key = await this.loadKey(segment.keyUrl)
          buffer = decryptAes128(buffer, key, segment.keyIv, isTs)
        }
        if (buffer.length === 0) throw new HttpError('分片内容为空', 'ERR_EMPTY', undefined, true)
        await fs.writeFile(file, buffer)
        state.done.add(key)
        state.sizes.set(key, buffer.length)
        state.receivedTotal += buffer.length
        this.reportProgress()
        return
      } catch (err) {
        const stopped = host.isStopped()
        if (stopped) throw new EngineStopped(stopped)
        lastError = err
        // 被服务器拒绝的地址重试也是一样的结果，等页面换了新地址再继续。
        if (attempt === 4 || isRefused(err)) break
        await sleepInterruptible(400 * attempt, host.isStopped)
      }
    }
    throw new HttpError(
      `第 ${index + 1}/${total} 个分片下载失败：${describeError(lastError)}`,
      'ERR_SEGMENT_FAILED',
      toHttpError(lastError).status
    )
  }

  /**
   * 播放列表用字节范围切分同一个文件，但服务器不理会 Range、回了整个文件：
   * 把整个文件取回来自己切。同一个文件只下载一次，后面的分片直接从内存里切。
   */
  private async sliceFromWhole(segment: SegmentRef, onBytes: (count: number) => void): Promise<Buffer> {
    let whole = this.wholeFiles.get(segment.url)
    if (!whole) {
      whole = this.host.http
        .get(segment.url, {
          referer: this.host.referer,
          maxBytes: WHOLE_FILE_LIMIT,
          onData: onBytes,
          shouldStop: this.host.isStopped
        })
        .then(({ buffer }) => buffer)
      this.wholeFiles.set(segment.url, whole)
      void whole.catch(() => this.wholeFiles.delete(segment.url))
    }
    let file: Buffer
    try {
      file = await whole
    } catch (err) {
      const stopped = this.host.isStopped()
      if (stopped) throw new EngineStopped(stopped)
      throw new HttpError(
        `服务器不支持按字节范围请求分片，无法下载（${describeError(err)}）`,
        'ERR_RANGE_UNSUPPORTED',
        undefined,
        toHttpError(err).retriable
      )
    }
    const [start, end] = segment.range!.replace(/^bytes=/i, '').split('-').map(Number)
    if (!Number.isFinite(start) || start >= file.length) throw new HttpError('分片的字节范围超出了文件', 'ERR_RANGE')
    return file.subarray(start, Math.min(file.length, end + 1))
  }

  private async loadKey(url: string): Promise<Buffer> {
    const cached = this.keys.get(url)
    if (cached) return cached
    const { buffer } = await this.host.http.get(url, { referer: this.host.referer, maxBytes: 1024 })
    if (buffer.length !== 16) throw new HttpError('HLS 密钥长度无效', 'ERR_KEY')
    this.keys.set(url, buffer)
    return buffer
  }

  /** 把初始化段和分片按顺序拼成一个文件。 */
  private async concatTrack(track: StreamTrack, trackIndex: number, out: string): Promise<void> {
    const { host, state } = this
    const dir = join(state.partsDir, `t${trackIndex}`)
    const ws = createWriteStream(out)
    // 写入流的 error 只挂一个监听器，各步写入都与它竞速，避免逐次累加监听器。
    const streamFailure = new Promise<never>((_resolve, reject) => {
      ws.once('error', reject)
    })
    // 竞速之外的时刻也可能报错，挂一个空的 catch 避免变成未处理的拒绝。
    streamFailure.catch(() => undefined)
    const write = (chunk: Buffer): Promise<void> =>
      Promise.race([
        streamFailure,
        new Promise<void>((resolve) => {
          if (ws.write(chunk)) resolve()
          else ws.once('drain', resolve)
        })
      ])
    const writeFile = (path: string): Promise<void> =>
      Promise.race([
        streamFailure,
        new Promise<void>((resolve, reject) => {
          const rs = createReadStream(path)
          rs.once('error', reject)
          // 等 close 而不是 end：end 时句柄尚未关闭，Windows 上随后的目录删除会报 EPERM。
          rs.once('close', resolve)
          rs.pipe(ws, { end: false })
        })
      ])

    try {
      for (const init of track.init) {
        const { buffer } = await host.http.get(init.url, {
          referer: host.referer,
          headers: init.range ? { Range: init.range } : undefined,
          maxBytes: 256 * 1024 * 1024
        })
        await write(buffer)
      }
      for (let i = 0; i < track.segments.length; i++) {
        checkStop(host)
        await writeFile(join(dir, String(i).padStart(6, '0')))
        if (i % 20 === 0) {
          host.onProgress({ detail: `正在合并 ${i + 1}/${track.segments.length}` })
        }
      }
      await Promise.race([streamFailure, new Promise<void>((resolve) => ws.end(resolve))])
    } catch (err) {
      ws.destroy()
      throw err
    }
  }
}

/**
 * 尽力删除中间文件目录，删不掉不算错误：Windows 上句柄释放有延迟，杀毒软件也可能短暂占用，
 * 所以交给 fs.rm 重试；实在删不掉的残留由下次启动时的 DownloadManager.sweep 清理。
 */
export async function removeDir(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined)
}

/* --------------------------------- 下载项引擎 -------------------------------- */

/** 包装网页自身触发的下载（Electron 的 DownloadItem），让它出现在同一个任务列表里。 */
export class BrowserItemEngine implements Engine {
  /** run() 的收尾函数。暂停时浏览器不发出任何事件，只能由 pause() 直接调用它。 */
  private settle: ((err?: Error) => void) | null = null

  constructor(
    private readonly item: DownloadItem,
    private readonly host: EngineHost
  ) {}

  pause(): void {
    if (!this.item.canResume()) {
      // 没有可续传的半截文件，只能取消；done 事件会带着停止原因结束任务。
      this.item.cancel()
      return
    }
    this.item.pause()
    this.settle?.(new EngineStopped('pause'))
  }

  cancel(): void {
    try {
      this.item.cancel()
    } catch {
      // 下载项已随会话失效，无需处理。
    }
  }

  run(): Promise<void> {
    const { item, host } = this
    return new Promise<void>((resolve, reject) => {
      // 任务「继续」时会新建一个引擎接手同一个下载项，这里让它从中断处恢复。
      if (item.isPaused() || item.getState() === 'interrupted') {
        if (!item.canResume()) {
          reject(new Error('该下载无法从中断处继续'))
          return
        }
        item.resume()
      }
      let settled = false
      const finish = (err?: Error): void => {
        if (settled) return
        settled = true
        this.settle = null
        item.removeListener('updated', onUpdated)
        item.removeListener('done', onDone)
        if (err) reject(err)
        else resolve()
      }
      this.settle = finish
      const onUpdated = (_event: Electron.Event, state: DownloadItemState): void => {
        if (settled) return
        if (state === 'progressing') {
          const total = item.getTotalBytes()
          host.onProgress({ received: item.getReceivedBytes(), total: total > 0 ? total : null })
          return
        }
        if (state !== 'interrupted') return
        // 被浏览器中断（网络断开、目标文件写不进去等）之后不会再有 done 事件。
        // Electron 不提供中断原因；能续传的停在错误状态等用户继续，不能的就直接报错，否则任务永远显示「下载中」。
        finish(
          item.canResume()
            ? new Error('下载被中断，可以从断点继续')
            : new Error('下载中断，且无法从断点继续（常见原因是目标文件无法写入）')
        )
      }
      const onDone = (_event: Electron.Event, state: DownloadItemState): void => {
        if (settled) return
        if (state === 'completed') {
          const total = item.getTotalBytes()
          host.onProgress({ received: item.getReceivedBytes(), total: total > 0 ? total : null, percent: 100 })
          finish()
          return
        }
        const stopped = host.isStopped()
        if (stopped || state === 'cancelled') {
          finish(new EngineStopped(stopped ?? 'cancel'))
        } else {
          finish(new Error('下载中断，且无法从断点继续'))
        }
      }
      item.on('updated', onUpdated)
      item.on('done', onDone)
    })
  }
}

type DownloadItemState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'
