/**
 * 本地识别模型的目录与下载。模型文件放在用户数据目录的 asr-models 下，用户在设置中按需下载，
 * 优先从官方源取，连不上就换国内镜像；中断后从已下载的位置续传，下完按字节数校验。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { net, session, type Session } from 'electron'
import { createWriteStream, promises as fs, rmSync, statSync, type WriteStream } from 'node:fs'
import type { Readable } from 'node:stream'
import { join } from 'node:path'
import type { TranscribeModelId } from '../../shared/types'
import { log, safeUrl } from '../log'

export interface ModelSpec {
  id: TranscribeModelId
  label: string
  /** 一句话说明适合什么场景 */
  hint: string
  /** 模型仓库（Hugging Face 上的 csukuangfj 名下） */
  repo: string
  /** 需要的文件及其确切的字节数，用来判断是否下载完整 */
  files: { name: string; size: number }[]
}

const WHISPER_FILES = (prefix: string, decoder: number, encoder: number): ModelSpec['files'] => [
  { name: `${prefix}-decoder.int8.onnx`, size: decoder },
  { name: `${prefix}-encoder.int8.onnx`, size: encoder },
  { name: `${prefix}-tokens.txt`, size: 816730 }
]

export const MODELS: readonly ModelSpec[] = [
  {
    id: 'sensevoice',
    label: 'SenseVoice',
    hint: '中英日韩粤都支持，速度很快，适合中文课程。推荐',
    repo: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17',
    files: [
      { name: 'model.int8.onnx', size: 239233841 },
      { name: 'tokens.txt', size: 315894 }
    ]
  },
  {
    id: 'whisper-tiny',
    label: 'Whisper tiny',
    hint: '多语言，体积小、速度快，准确率一般',
    repo: 'sherpa-onnx-whisper-tiny',
    files: WHISPER_FILES('tiny', 89855401, 12937772)
  },
  {
    id: 'whisper-base',
    label: 'Whisper base',
    hint: '多语言，比 tiny 准一些，仍然很快',
    repo: 'sherpa-onnx-whisper-base',
    files: WHISPER_FILES('base', 130672026, 29120534)
  },
  {
    id: 'whisper-small',
    label: 'Whisper small',
    hint: '多语言，英文和带口音的中文比 SenseVoice 稳，速度慢一些',
    repo: 'sherpa-onnx-whisper-small',
    files: WHISPER_FILES('small', 262226114, 112442483)
  },
  {
    id: 'whisper-medium',
    label: 'Whisper medium',
    hint: '更准，但只用处理器转写一节课要花不少时间',
    repo: 'sherpa-onnx-whisper-medium',
    files: WHISPER_FILES('medium', 571059257, 374196283)
  },
  {
    id: 'whisper-large-v3',
    label: 'Whisper large v3',
    hint: '最准也最慢，很占内存；只用处理器时不建议',
    repo: 'sherpa-onnx-whisper-large-v3',
    files: WHISPER_FILES('large-v3', 1008265203, 766671985)
  }
]

const WHISPER_TOKENS = 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'
const SHA256: Record<string, string> = {
  'tokens.txt': 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
  'model.int8.onnx': 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
  'tiny-decoder.int8.onnx': 'd2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925',
  'tiny-encoder.int8.onnx': 'd24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434',
  'base-decoder.int8.onnx': '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d',
  'base-encoder.int8.onnx': '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11',
  'small-decoder.int8.onnx': 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee',
  'small-encoder.int8.onnx': '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9',
  'medium-decoder.int8.onnx': '595d00a338a365a7bfa0ca7f296cabc639583bef770ab6130df90f49a6412747',
  'medium-encoder.int8.onnx': '1c54582b4d829de0089f6cb63bbbdb3bf7555398bacaf855fbecf1a84dfd193e',
  'large-v3-decoder.int8.onnx': 'ebc6bfd88e162a46cb3edee8a7e727e1dcbc65cabecb19e2573695e4d495e1af',
  'large-v3-encoder.int8.onnx': 'd531cf17248acc43e8c09b472a0877055e770877857a5332fc1304b36534ec85'
}

async function verifyModelFile(path: string, name: string, signal: AbortSignal): Promise<void> {
  const expected = name.endsWith('-tokens.txt') ? WHISPER_TOKENS : SHA256[name]
  if (!expected) throw new Error('未设置文件校验值')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  if (hash.digest('hex') !== expected) {
    await fs.rm(path, { force: true })
    throw new Error(`模型文件校验失败，请重试（${name}）`)
  }
}

const DEFAULT_MODEL: TranscribeModelId = 'sensevoice'
/** 模型的下载源，按先后顺序尝试：官方源在前，国内镜像在后。 */
const SOURCES = ['https://huggingface.co', 'https://hf-mirror.com']
const FIRST_BYTE_TIMEOUT_MS = 15000
const IDLE_TIMEOUT_MS = 60_000
const MAX_ATTEMPTS = 8

export function specOf(id: string): ModelSpec | undefined {
  return MODELS.find((model) => model.id === id)
}

export function totalSize(spec: ModelSpec): number {
  return spec.files.reduce((n, file) => n + file.size, 0)
}

export function defaultModel(): TranscribeModelId {
  return DEFAULT_MODEL
}

function fileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return -1
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Electron 的类型定义里 IncomingMessage 没有 destroy，运行时它是 Node 可读流。 */
function discard(body: Readable): void {
  body.destroy?.()
}

export interface ModelStoreOptions {
  /** 覆盖默认的下载源（官方源、国内镜像）；测试时指向本地服务器 */
  sources?: readonly string[]
  /** 覆盖默认的模型目录；测试时用一个很小的假模型 */
  catalog?: readonly ModelSpec[]
}

export class ModelStore {
  private readonly ses: Session
  private readonly sources: readonly string[]
  private readonly catalog: readonly ModelSpec[]
  /** 上一次下载成功的源在下载源列表里的位置，之后的文件优先从它取 */
  private preferredSource = 0

  constructor(
    readonly root: string,
    options: ModelStoreOptions = {}
  ) {
    this.ses = session.fromPartition('vd-models')
    this.sources = options.sources ?? SOURCES
    this.catalog = options.catalog ?? MODELS
  }

  dir(id: string): string {
    return join(this.root, id)
  }

  private spec(id: string): ModelSpec | undefined {
    return this.catalog.find((model) => model.id === id)
  }

  remove(id: TranscribeModelId): void {
    const spec = this.spec(id)
    if (!spec) throw new Error('未知的识别模型')
    // 只清理清单内的文件，保留同目录中的其他内容。
    for (const file of spec.files) {
      const target = join(this.dir(spec.id), file.name)
      rmSync(target, { force: true })
      rmSync(target + '.part', { force: true })
    }
  }

  /** 某个模型是否已完整下载；同时给出已有的字节数与总字节数。 */
  status(id: string): { ready: boolean; received: number; total: number } {
    const spec = this.spec(id)
    if (!spec) return { ready: false, received: 0, total: 0 }
    let received = 0
    let ready = true
    for (const file of spec.files) {
      const complete = fileSize(join(this.dir(id), file.name))
      if (complete === file.size) {
        received += file.size
        continue
      }
      ready = false
      const partial = fileSize(join(this.dir(id), `${file.name}.part`))
      if (partial > 0 && partial <= file.size) received += partial
    }
    return { ready, received, total: totalSize(spec) }
  }

  /**
   * 下载模型缺少的文件。进度回调给出「已下载字节数 / 总字节数」，包括以前下载好的部分。
   * 中途取消时保留已下载的部分，下次从这里接着下。
   */
  async download(id: string, onProgress: (received: number, total: number) => void, signal: AbortSignal, phase: (value: string) => void = () => {}): Promise<void> {
    const spec = this.spec(id)
    if (!spec) throw new Error(`未知的识别模型：${id}`)
    const dir = this.dir(id)
    await fs.mkdir(dir, { recursive: true })
    const total = totalSize(spec)
    let lastReport = 0
    const report = (): void => {
      lastReport = Date.now()
      onProgress(this.status(id).received, total)
    }
    // 避免为每个网络数据块在主进程同步读取文件状态。
    const progress = (): void => { if (Date.now() - lastReport >= 120) report() }
    report()
    for (const file of spec.files) {
      signal.throwIfAborted()
      const target = join(dir, file.name)
      if (fileSize(target) === file.size) continue
      if (fileSize(`${target}.part`) !== file.size && !(await this.fetchFile(spec.repo, file, target, progress, signal, phase))) {
        if (signal.aborted) throw new Error('模型下载已取消')
        throw new Error(`模型下载失败，请检查网络后重试（${file.name}）`)
      }
      phase('正在校验 ' + file.name)
      if (this.catalog === MODELS) await verifyModelFile(`${target}.part`, file.name, signal)
      signal.throwIfAborted()
      await fs.rename(`${target}.part`, target)
      report()
    }
  }

  /** 轮流尝试各个下载源；成功返回 true，被取消返回 false。 */
  private async fetchFile(
    repo: string,
    file: ModelSpec['files'][number],
    target: string,
    report: () => void,
    signal: AbortSignal,
    phase: (value: string) => void
  ): Promise<boolean> {
    const part = `${target}.part`
    // 这次运行里明确不可用的源（返回 404 的），后面不再试。
    const broken = new Set<number>()
    for (let attempt = 0; attempt < MAX_ATTEMPTS && !signal.aborted; attempt++) {
      let index = -1
      for (let step = 0; step < this.sources.length; step++) {
        const candidate = (this.preferredSource + attempt + step) % this.sources.length
        if (!broken.has(candidate)) {
          index = candidate
          break
        }
      }
      // 所有的源都不可用。
      if (index < 0) break
      const url = `${this.sources[index]}/csukuangfj/${repo}/resolve/main/${file.name}`
      try {
        phase(attempt ? `切换下载源 · 第 ${attempt + 1} 次尝试` : '正在连接…')
        let started = false
        await this.pull(url, part, file.size, () => {
          if (!started) phase('下载中')
          started = true
          report()
        }, signal)
        this.preferredSource = index
        return true
      } catch (err) {
        if (signal.aborted) return false
        if (/^HTTP 404\b/.test(describe(err))) broken.add(index)
        log.warn('transcribe', `下载模型文件失败，换一个来源再试：${safeUrl(url)}：${describe(err)}`)
        await new Promise((resolve) => setTimeout(resolve, 800))
      }
    }
    return false
  }

  /** 从一个地址下载（或从 .part 已有的部分续传）到临时文件；下完校验字节数。 */
  private pull(url: string, part: string, expectedSize: number, onBytes: () => void, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const offset = fileSize(part)
      const resume = offset > 0 && offset < expectedSize
      const req = net.request({
        method: 'GET',
        url,
        session: this.ses,
        credentials: 'omit',
        headers: resume ? { Range: `bytes=${offset}-` } : {}
      })
      let settled = false
      let out: WriteStream | null = null
      let idle: NodeJS.Timeout | null = null
      const settle = (err: Error | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (idle) clearInterval(idle)
        if (!out) {
          if (err) reject(err)
          else resolve()
          return
        }
        out.end(() => (err ? reject(err) : resolve()))
      }
      const timer = setTimeout(() => {
        settle(new Error('连接超时'))
        req.abort()
      }, FIRST_BYTE_TIMEOUT_MS)
      signal.addEventListener(
        'abort',
        () => {
          settle(new Error('模型下载已取消'))
          req.abort()
        },
        { once: true }
      )
      req.on('login', (_authInfo, callback) => callback())
      req.on('error', (err) => settle(new Error(describe(err))))
      req.on('response', (response) => {
        // 运行时它是 Node 的可读流，类型定义里没有 pause / resume，按可读流来用。
        const body = response as unknown as Readable
        if (settled) return discard(body)
        if (response.statusCode !== 200 && response.statusCode !== 206) {
          discard(body)
          settle(new Error(`HTTP ${response.statusCode}`))
          return
        }
        clearTimeout(timer)
        // 要求续传、服务器也照做了：接着写；否则（它回了完整文件）从头写。
        const appending = response.statusCode === 206 && resume
        let received = appending ? offset : 0
        let ended = false
        const file = createWriteStream(part, { flags: appending ? 'a' : 'w' })
        out = file
        file.on('error', (err) => {
          discard(body)
          settle(err)
        })
        const watchdog = setInterval(() => {
          discard(body)
          settle(new Error('下载中断'))
        }, IDLE_TIMEOUT_MS)
        idle = watchdog
        body.on('data', (chunk: Buffer) => {
          if (settled) return
          received += chunk.length
          if (received > expectedSize) {
            settle(new Error('模型文件超出预期大小'))
            discard(body)
            return
          }
          watchdog.refresh()
          if (!file.write(chunk)) {
            body.pause()
            file.once('drain', () => body.resume())
          }
          onBytes()
        })
        body.on('end', () => {
          ended = true
          settle(received === expectedSize ? null : new Error(`文件不完整（${received} / ${expectedSize} 字节）`))
        })
        body.on('error', (err) => settle(new Error(describe(err))))
        // 中止之后响应体只会触发 close，不会触发 end。
        body.on('close', () => {
          if (!ended) settle(new Error('下载中断'))
        })
      })
      req.end()
    })
  }
}
