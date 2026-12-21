/**
 * 转写的核心流程：把音视频数据喂给 ffmpeg，只取出声音（16 kHz 单声道），一边取一边切成小段交给识别引擎。
 * 视频数据从头到尾只在内存里流过，不会在硬盘上留下文件。
 *
 * 例外：有的文件从管道里读不了（比如索引在文件末尾的 MP4，ffmpeg 需要来回跳着读）。
 * 这时退一步，先把数据存成临时文件再读，读完立刻删除。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createWriteStream, promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type { Readable } from 'node:stream'
import type { TranscribeSegment } from '../../shared/types'
import { describeError } from '../http'
import { log } from '../log'
import type { Recognizer } from './recognizer'
import { SAMPLE_RATE, SpeechSegmenter, type SpeechChunk } from './segmenter'
import { aborted, type ByteSource } from './sources'

export interface TranscribeProgress {
  /** 已经读了多少个单位（流按分片算，文件按字节算）；总量未知时 total 为 null */
  done: number
  total: number | null
  /** 已经识别出的音频秒数 */
  seconds: number
  segments: number
}

export interface TranscribeResult {
  segments: TranscribeSegment[]
  /** 音频总秒数 */
  seconds: number
  /** 是否退到了「先存临时文件再读」这条路 */
  usedTempFile: boolean
}

export interface TranscribeOptions {
  signal: AbortSignal
  onProgress: (progress: TranscribeProgress) => void
  onSegment?: (segment: TranscribeSegment) => void
  /** 管道方式读不了时用来存临时文件的路径；不传就不做这种退让 */
  tempFile?: string
}

/** 解码这一步失败了（不是数据来源的问题）。 */
class DecodeError extends Error {}

const COMMON_ARGS = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-nostats']
const OUTPUT_ARGS = [
  '-map',
  '0:a:0',
  '-vn',
  '-ac',
  '1',
  '-ar',
  String(SAMPLE_RATE),
  '-sample_fmt',
  's16',
  '-f',
  's16le',
  'pipe:1'
]

export async function transcribe(
  source: ByteSource,
  recognizer: Recognizer,
  ffmpeg: string,
  opts: TranscribeOptions
): Promise<TranscribeResult> {
  const session = new TranscribeSession(
    recognizer,
    () => opts.onProgress(progressOf(source, session)),
    source.range?.start ?? 0,
    source.range?.end,
    opts.onSegment
  )
  try {
    await pump(source, session, ffmpeg, source.seekFile ?? null, opts.signal)
    // ffmpeg 可能一声不响地正常结束：索引在末尾的 MP4 从管道里读不出声音，退出码却还是 0。
    // 一点声音都没解出来，就按解码失败处理。
    if (!session.pcmBytes) throw new DecodeError('没有解出声音')
  } catch (err) {
    if (source.range && err instanceof DecodeError)
      throw Error('无法读取所选区间，请核对时间和音轨。若该网站不支持定位，可下载后从本地转写。')
    if (err instanceof DecodeError && /matches no streams/i.test(err.message))
      throw new Error('这个视频里没有音轨，没法转写')
    // 只有「解码这一步失败，并且一个声音都还没解出来」才值得换一种读法再试。
    if (!(err instanceof DecodeError) || opts.signal.aborted || session.pcmBytes > 0 || !opts.tempFile) throw err
    log.info('transcribe', `从管道里读不了，改为先存临时文件再读：${describeError(err)}`)
    await fs.mkdir(dirname(opts.tempFile), { recursive: true })
    await spill(source, opts.tempFile, opts.signal)
    try {
      await pump(source, session, ffmpeg, opts.tempFile, opts.signal)
    } finally {
      await fs.rm(opts.tempFile, { force: true }).catch(() => undefined)
    }
    return { segments: session.segments, seconds: session.seconds, usedTempFile: true }
  }
  return { segments: session.segments, seconds: session.seconds, usedTempFile: false }
}

function progressOf(source: ByteSource, session: TranscribeSession): TranscribeProgress {
  return {
    done: source.consumed,
    total: source.total,
    seconds: session.seconds,
    segments: session.segments.length
  }
}

/** 把来源的数据存成临时文件。 */
async function spill(source: ByteSource, file: string, signal: AbortSignal): Promise<void> {
  const out = createWriteStream(file)
  const failure = new Promise<never>((_resolve, reject) => out.once('error', reject))
  // 竞速之外的时刻也可能报错，挂一个空的 catch 避免变成没人处理的拒绝。
  failure.catch(() => undefined)
  try {
    for await (const chunk of source.open(signal)) {
      if (out.write(chunk)) continue
      await Promise.race([failure, new Promise<void>((resolve) => out.once('drain', resolve))])
    }
    await Promise.race([failure, new Promise<void>((resolve) => out.end(resolve))])
  } catch (err) {
    out.destroy()
    throw err
  }
}

/**
 * 运行一次 ffmpeg：数据从标准输入进去（或者从文件读），声音从标准输出出来，边出边识别。
 * inputFile 不为空时让 ffmpeg 直接读文件（它可以来回跳着读）。
 */
function pump(
  source: ByteSource,
  session: TranscribeSession,
  ffmpeg: string,
  inputFile: string | null,
  signal: AbortSignal
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(aborted())
    const start = source.range?.start ?? 0
    const skip = Math.max(0, start - (source.startAt ?? 0))
    const seek = skip > 0 ? ['-ss', String(skip)] : []
    const limit = source.range?.end != null ? ['-t', String(source.range.end - start)] : []
    const inputArgs = inputFile
      ? ['-i', inputFile]
      : [...(source.format ? ['-f', source.format] : []), '-i', 'pipe:0']
    // 三个标准流都指定成管道，所以下面可以放心地用 child.stdin / stdout / stderr。
    const child: ChildProcessWithoutNullStreams = spawn(
      ffmpeg,
      [
        ...COMMON_ARGS,
        ...(inputFile ? seek : []),
        ...inputArgs,
        ...(inputFile ? [] : seek),
        ...limit,
        ...OUTPUT_ARGS
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    )
    let stderr = ''
    let failure: Error | null = null
    let settled = false
    const finish = (err: Error | null): void => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve()
    }
    // 先记下最早的原因，再让 ffmpeg 收工；结果由 close 统一交代。
    const fail = (err: Error): void => {
      failure ??= err
      child.kill()
    }
    const onAbort = (): void => fail(aborted())
    signal.addEventListener('abort', onAbort, { once: true })
    const inputAbort = new AbortController()
    child.once('exit', () => inputAbort.abort())
    const draining = drain(child.stdout, session).catch(fail)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => {
      stderr = (stderr + text).slice(-2000)
    })
    // ffmpeg 提前退出后往它的标准输入里写会报错，这不说明什么，由 close 统一处理。
    child.stdin.on('error', () => undefined)
    child.on('error', (err) => finish(new DecodeError(`无法启动 ffmpeg：${err.message}`)))
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      void (async () => {
        try {
          await draining
          if (failure) throw failure
          if (signal.aborted) throw aborted()
          if (code !== 0) throw new DecodeError(stderr.trim() || `ffmpeg 退出码 ${code}`)
          await session.flush()
          finish(null)
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)))
        }
      })()
    })
    void feed(source, child, inputFile != null, AbortSignal.any([signal, inputAbort.signal])).catch((err) => {
      if (!inputAbort.signal.aborted) fail(err)
    })
  })
}

/** 把来源的数据依次写进 ffmpeg 的标准输入；ffmpeg 读不过来时等它腾出空间。 */
async function feed(
  source: ByteSource,
  child: ChildProcessWithoutNullStreams,
  fromFile: boolean,
  signal: AbortSignal
): Promise<void> {
  if (fromFile) {
    child.stdin.end()
    return
  }
  for await (const chunk of source.open(signal)) {
    if (child.stdin.destroyed) return
    if (child.stdin.write(chunk)) continue
    await new Promise<void>((resolve) => {
      const done = () => {
        child.stdin.off('drain', done).off('error', done).off('close', done)
        resolve()
      }
      child.stdin.once('drain', done).once('error', done).once('close', done)
    })
  }
  child.stdin.end()
}

/** 读 ffmpeg 解出来的声音，交给识别；识别跟不上时这里会等，ffmpeg 和数据来源也就跟着慢下来。 */
async function drain(stdout: Readable, session: TranscribeSession): Promise<void> {
  for await (const chunk of stdout) await session.push(chunk as Buffer)
}

/** 一路读进来的声音在这里切片、识别，并攒下结果。 */
class TranscribeSession {
  readonly segments: TranscribeSegment[] = []
  /** 到目前为止收到的声音有多少字节（16 位单声道，每秒 32000 字节） */
  pcmBytes = 0
  private readonly segmenter = new SpeechSegmenter()
  private lastReport = 0

  constructor(
    private readonly recognizer: Recognizer,
    private readonly report: () => void,
    private readonly offset: number,
    private readonly end?: number,
    private readonly onSegment?: (segment: TranscribeSegment) => void
  ) {}

  get seconds(): number {
    return this.pcmBytes / (2 * SAMPLE_RATE)
  }

  async push(pcm: Buffer): Promise<void> {
    if (this.end != null) {
      const left = 2 * Math.round((this.end - this.offset) * SAMPLE_RATE) - this.pcmBytes
      if (left <= 0) return
      if (left < pcm.length) pcm = pcm.subarray(0, left)
    }
    this.pcmBytes += pcm.length
    for (const chunk of this.segmenter.push(pcm)) await this.decode(chunk)
    this.throttledReport()
  }

  /** 声音读完了，把还攒着的最后一截也识别掉。 */
  async flush(): Promise<void> {
    for (const chunk of this.segmenter.flush()) await this.decode(chunk)
    this.report()
  }

  private async decode(chunk: SpeechChunk): Promise<void> {
    const text = await this.recognizer.recognize(chunk.samples)
    if (text) {
      const start = this.offset + chunk.start
      const end = Math.min(this.end ?? Infinity, start + chunk.samples.length / SAMPLE_RATE)
      if (end > start) {
        const segment = { start, end, text }
        this.segments.push(segment)
        this.onSegment?.(segment)
      }
    }
    this.throttledReport()
  }

  private throttledReport(): void {
    const now = Date.now()
    if (now - this.lastReport < 250) return
    this.lastReport = now
    this.report()
  }
}
