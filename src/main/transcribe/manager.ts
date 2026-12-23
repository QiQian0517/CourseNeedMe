/**
 * 转写任务：排队、运行、保存结果。
 * 同一时间只转写一个（识别很吃处理器），其余的排队等待。结果保存在用户数据目录里，重启应用后还在。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { AccelerationManager } from './acceleration'
import type { Acceleration } from '../../shared/types'
import { basename, dirname, join } from 'node:path'
import type {
  TranscriptFormat,
  TranscribeAction,
  TranscribeJob,
  TranscribeJobInfo,
  TranscribeLanguage,
  SpeechRange,
  TranscribeModelId,
  TranscribeModelInfo,
  TranscribeSegment,
  TranscribeState,
  TranscribeStatus,
  VideoItem
} from '../../shared/types'
import { removeDir } from '../downloads/engines'
import { describeError, type HttpService } from '../http'
import { log } from '../log'
import { toSrt, toText } from './formats'
import { defaultModel, MODELS, ModelStore, specOf } from './models'
import { transcribe, type TranscribeProgress } from './pipeline'
import { createRecognizer, engineAvailable, type Recognizer } from './recognizer'
import {
  type Interval,
  type ByteSource,
  aborted,
  createSource,
  TranscribeAbortError,
  type SourceInput
} from './sources'

export interface TranscribeDeps {
  store: ModelStore
  http: HttpService
  /** 解码用的 ffmpeg 的路径；找不到时为 null */
  decoderPath: () => string | null
  /** 给人看的说明，例如「ffmpeg 6.1.1（应用自带）」 */
  decoderLabel: () => string | null
  /** 转写过程中临时文件的存放处 */
  workRoot: string
  /** 结果保存的位置 */
  stateFile: string
  onState: (state: TranscribeState) => void
  /** 正在转写的那条记录（带逐句内容） */
  onJob: (job: TranscribeJob) => void
}

function mergeIntervals(spans: Interval[]): Interval[] {
  const sorted = spans.slice().sort((a, b) => a.start - b.start)
  const result: Interval[] = []
  for (const span of sorted) {
    const prev = result.at(-1)
    if (prev && span.start <= prev.end + 0.00001) prev.end = Math.max(prev.end, span.end)
    else result.push({ ...span })
  }
  return result
}
function gaps(job: Job): SpeechRange[] {
  if (job.status === 'done') return []
  const end = job.bounds?.end ?? job.input?.range?.end ?? job.input?.duration ?? undefined
  let pos = job.input?.range?.start ?? 0
  const missing: SpeechRange[] = []
  for (const c of job.covered ?? []) {
    if (c.start > pos) missing.push({ start: pos, end: c.start })
    pos = Math.max(pos, c.end)
  }
  if (end == null || pos < end - 0.00001) missing.push({ start: pos, end })
  return missing
}
interface Job {
  covered?: Interval[]
  bounds?: Interval
  id: string
  title: string
  /** 来源地址，或本地文件的路径 */
  source: string
  pageUrl: string
  model: TranscribeModelId
  status: TranscribeStatus
  percent: number | null
  detail: string | null
  error: string | null
  /** 已识别出的音频时长（秒） */
  duration: number
  segments: TranscribeSegment[]
  createdAt: number
  finishedAt: number | null
  /** 重新转写时用来重建数据来源 */
  input: SourceInput | null
  /** 运行结束后把这条记录删掉（转写进行中被点了「移除」） */
  removeAfterRun: boolean
  /** 这一次有没有先存临时文件 */
  usedTempFile: boolean
}

interface StoredData {
  version?: number
  selectedModel?: string
  language?: string
  acceleration?: Acceleration
  jobs?: Job[]
}

const ACTIVE: TranscribeStatus[] = ['waiting', 'running']
const MAX_JOBS = 200
/** 识别器多久没用就从内存里放掉 */
const IDLE_RELEASE_MS = 10 * 60 * 1000
const isActive = (status: TranscribeStatus): boolean => ACTIVE.includes(status)

export class TranscribeManager {
  private jobs: Job[] = []
  private selectedModel: TranscribeModelId = defaultModel()
  private language: TranscribeLanguage = 'zh'
  private readonly aiDownloads = new Set<TranscribeModelId>()
  private readonly downloads = new Map<TranscribeModelId, AbortController>()
  private readonly phases = new Map<TranscribeModelId, string>()
  private readonly modelErrors = new Map<TranscribeModelId, string>()
  private current: { id: string; controller: AbortController } | null = null
  private recognizer: Recognizer | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private saving: Promise<void> = Promise.resolve()
  private saveTimer: NodeJS.Timeout | null = null
  private emitTimer: NodeJS.Timeout | null = null
  private closed = false

  private readonly privateSources = new WeakMap<Job, HttpService>()

  private readonly hardware: AccelerationManager
  constructor(private readonly deps: TranscribeDeps) {
    this.hardware = new AccelerationManager(join(dirname(deps.stateFile), 'asr-runtime'), () => this.scheduleEmit())
    this.restore()
    // 上次运行留下的临时文件没用了。
    void removeDir(this.deps.workRoot)
  }

  /* ---------------------------------- 读取 ---------------------------------- */

  private info(job: Job): TranscribeJobInfo {
    const {
      id,
      title,
      source,
      pageUrl,
      model,
      status,
      percent,
      detail,
      error,
      duration,
      segments,
      createdAt,
      finishedAt
    } = job
    return {
      id,
      title,
      source,
      pageUrl,
      model,
      range: job.input?.range,
      covered: job.covered ?? [],
      missing: gaps(job),
      retryable: !!job.input && (status === 'error' || status === 'cancelled'),
      status,
      percent,
      detail,
      error,
      duration,
      segmentCount: segments.length,
      createdAt,
      finishedAt
    }
  }

  private full(job: Job): TranscribeJob {
    return { ...this.info(job), segments: [...job.segments], usedTempFile: job.usedTempFile }
  }

  state(): TranscribeState {
    return {
      jobs: this.jobs.map((job) => this.info(job)),
      models: MODELS.map((model): TranscribeModelInfo => {
        const status = this.deps.store.status(model.id)
        return {
          id: model.id,
          label: model.label,
          hint: model.hint,
          sizeBytes: status.total,
          received: status.received,
          downloading: this.downloads.has(model.id),
          aiDownload: this.aiDownloads.has(model.id),
          phase: this.phases.get(model.id) ?? '',
          error: this.modelErrors.get(model.id) ?? null,
          ready: status.ready
        }
      }),
      selectedModel: this.selectedModel,
      language: this.language,
      acceleration: this.hardware.state(),
      canDecode: this.canDecode(),
      decoder: this.deps.decoderLabel()
    }
  }

  private canDecode(): boolean {
    return !!this.deps.decoderPath() && engineAvailable()
  }

  load(id: string): TranscribeJob | null {
    const job = this.jobs.find((item) => item.id === id)
    return job ? this.full(job) : null
  }

  /* --------------------------------- 新任务 --------------------------------- */

  ordinary(id: string): boolean {
    const job = this.jobs.find((j) => j.id === id)
    return !!job && job.input?.kind !== 'local' && !this.privateSources.has(job)
  }

  refreshSource(id: string, video: VideoItem, pageUrl: string) {
    const job = this.jobs.find((j) => j.id === id)
    if (!job?.input || isActive(job.status) || video.drm || job.input.kind !== video.kind || !this.ordinary(id))
      throw Error('来源不可用')
    job.source = job.input.url = video.url
    job.pageUrl = job.input.pageUrl = pageUrl
  }

  startVideo(
    video: VideoItem,
    pageUrl: string,
    privateHttp?: HttpService,
    range?: SpeechRange
  ): TranscribeJobInfo {
    if (video.drm) throw new Error('这个视频受 DRM 保护，没法转写')
    return this.enqueue(
      { kind: video.kind, url: video.url, pageUrl, duration: video.duration ?? null, range },
      video.name,
      video.url,
      privateHttp
    )
  }

  startFile(path: string, range?: SpeechRange): TranscribeJobInfo {
    return this.enqueue({ kind: 'local', url: path, pageUrl: '', duration: null, range }, basename(path), path)
  }

  private enqueue(
    input: SourceInput,
    title: string,
    source: string,
    privateHttp?: HttpService
  ): TranscribeJobInfo {
    if (this.closed) throw new Error('应用正在退出')
    if (input.range) {
      const { start, end } = input.range
      if (
        !Number.isFinite(start) ||
        start < 0 ||
        start > 604800 ||
        (end !== undefined && (!Number.isFinite(end) || end <= start || end > 604800))
      )
        throw Error('请填写有效时间，结束时间应大于开始时间')
      if (start === 0 && end === undefined) delete input.range
      else title += ' [' + start + 's – ' + (end === undefined ? '结尾' : end + 's') + ']'
    }
    const existing = this.jobs.find(
      (job) =>
        job.input?.url === input.url &&
        job.pageUrl === input.pageUrl &&
        isActive(job.status) &&
        job.input.range?.start === input.range?.start &&
        job.input.range?.end === input.range?.end
    )
    if (existing) return this.info(existing)
    this.requireModel(this.selectedModel)
    if (!this.canDecode())
      throw new Error(
        this.deps.decoderPath() ? '识别引擎没能加载，请重新安装依赖后再试' : '请先在设置中配置 FFmpeg'
      )
    const job: Job = {
      id: randomUUID(),
      title,
      source,
      pageUrl: input.pageUrl,
      model: this.selectedModel,
      status: 'waiting',
      percent: null,
      detail: '排队中',
      error: null,
      duration: 0,
      segments: [],
      createdAt: Date.now(),
      finishedAt: null,
      input,
      removeAfterRun: false,
      usedTempFile: false
    }
    if (privateHttp) this.privateSources.set(job, privateHttp)
    this.jobs.unshift(job)
    this.queueSave()
    this.scheduleEmit(job)
    this.pump()
    return this.info(job)
  }

  /** 没有任务在转写、又有任务在等时，开始转写下一个。 */
  private removingRuntime = false
  private pump(): void {
    if (this.current || this.closed || this.removingRuntime) return
    const job = this.jobs.find((item) => item.status === 'waiting')
    if (job) void this.run(job)
  }

  /* ---------------------------------- 运行 ---------------------------------- */

  private async run(job: Job): Promise<void> {
    const controller = new AbortController()
    this.current = { id: job.id, controller }
    controller.signal.addEventListener('abort', () => this.releaseRecognizer(), { once: true })
    Object.assign(job, {
      status: 'running',
      percent: null,
      error: null,
      detail: '正在准备',
      finishedAt: null,
      usedTempFile: false
    })
    this.scheduleEmit(job)
    try {
      job.detail = '正在准备识别模型'
      this.scheduleEmit(job)
      this.requireModel(job.model)
      if (controller.signal.aborted) throw aborted()
      const decoder = this.deps.decoderPath()
      if (!decoder) throw new Error('请先在设置中配置 FFmpeg')
      const recognizer = await this.getRecognizer(job.model)
      job.detail = '正在读取视频信息'
      this.scheduleEmit(job)
      const input = job.input!
      const http = this.privateSources.get(job) ?? this.deps.http
      const signal = controller.signal
      let source = await createSource(input, http, signal)
      const offset = input.range?.start ?? 0
      const covered = () => job.covered?.reduce((n, s) => n + s.end - s.start, 0) ?? 0
      const commit = (span: Interval) => {
        job.covered = mergeIntervals([...(job.covered ?? []), span])
        job.duration = covered()
        this.queueSave()
        this.scheduleEmit(job)
      }
      const processPart = async (part: ByteSource, span?: Interval) => {
        if (signal.aborted) throw aborted()
        const previous = covered()
        const length = job.bounds
          ? job.bounds.end - job.bounds.start
          : input.range?.end != null
            ? input.range.end - offset
            : input.duration
        const result = await transcribe(part, recognizer, decoder, {
          signal,
          tempFile: join(this.deps.workRoot, job.id, 'source'),
          onProgress: (p: TranscribeProgress) => {
            job.percent = length
              ? Math.min(99, (100 * (previous + p.seconds)) / length)
              : p.total
                ? Math.min(99, (100 * p.done) / p.total)
                : null
            this.scheduleEmit(job)
          },
          onSegment: (s) => {
            // 直链/本地文件逐句提交，分片组在完整解码后一次提交。
            if (!span) {
              job.segments.push(s)
              commit({ start: offset, end: s.end })
            }
          }
        })
        if (signal.aborted) throw aborted()
        if (span) {
          if (result.seconds + Math.max(0.8, (span.end - span.start) * 0.1) < span.end - span.start)
            throw Error('分片解码不完整，请重试')
          job.segments.push(...result.segments)
          job.segments.sort((a, b) => a.start - b.start)
          commit(span)
        } else commit({ start: offset, end: (part.range?.start ?? offset) + result.seconds })
        job.usedTempFile ||= result.usedTempFile
      }
      job.detail = '正在转写'
      if (source.batches && source.bounds) {
        if (job.covered?.length && (!job.bounds || Math.abs(job.bounds.end - source.bounds.end) > 0.05))
          throw Error('清单时长已变化，无法安全补齐，请重新转写')
        job.bounds = source.bounds
        let failure: unknown
        for await (const batch of source.batches(signal, job.covered ?? [])) {
          if ('error' in batch) {
            failure ??= batch.error
            continue
          }
          try {
            await processPart(batch.source, batch.span)
          } catch (err) {
            if (signal.aborted) throw aborted()
            failure ??= err
          }
        }
        if (failure) throw failure
        if (gaps(job).length) throw Error('存在未转写的分片，请继续补齐')
      } else {
        const resume = job.covered?.[0]?.end
        if (resume != null && resume > offset) {
          if (job.covered?.length !== 1 || job.bounds) throw Error('清单时间信息变化，无法安全续传')
          if (input.range?.end == null || resume < input.range.end) {
            source = await createSource(
              { ...input, range: { start: resume, end: input.range?.end } },
              http,
              signal
            )
            await processPart(source)
          }
        } else await processPart(source)
      }
      if (signal.aborted) throw aborted()
      await removeDir(join(this.deps.workRoot, job.id))
      if (signal.aborted) throw aborted()
      job.status = 'done'
      job.percent = 100
    } catch (err) {
      await removeDir(join(this.deps.workRoot, job.id))
      if (err instanceof TranscribeAbortError || controller.signal.aborted) {
        job.status = 'cancelled'
        job.error = null
        // 取消时已经识别出来的内容留着，至少前面的部分是有用的。
      } else {
        job.status = 'error'
        job.error = describeError(err)
        if (!this.privateSources.has(job)) log.error('transcribe', `转写失败「${job.title}」：${job.error}`)
      }
    } finally {
      job.detail = null
      job.finishedAt = Date.now()
      this.current = null
      this.scheduleRelease()
      if (job.removeAfterRun) this.jobs.splice(this.jobs.indexOf(job), 1)
      this.queueSave()
      // 把这条记录的最终状态也推给界面（它可能正被打开着），除非它已经被删掉了。
      this.scheduleEmit(job.removeAfterRun ? undefined : job)
      this.pump()
    }
  }

  private requireModel(id: TranscribeModelId): void {
    if (!this.deps.store.status(id).ready) {
      throw new Error(`请先到「拓展 → 视频理解 → 设置 → 转写模型」下载 ${specOf(id)?.label ?? id}`)
    }
  }

  pauseAiDownloads(): void {
    for (const id of this.aiDownloads) this.pauseModel(id)
  }

  /** 设置页与已授权的 AI 共用相同下载源、校验与续传逻辑。 */
  async downloadModel(id: TranscribeModelId, byAI = false): Promise<void> {
    if (!specOf(id)) throw new Error('未知的识别模型')
    if (this.closed || this.downloads.has(id) || this.deps.store.status(id).ready) return
    const controller = new AbortController()
    this.downloads.set(id, controller)
    if (byAI) this.aiDownloads.add(id)
    this.modelErrors.delete(id)
    this.scheduleEmit()
    try {
      await this.deps.store.download(
        id,
        () => this.scheduleEmit(),
        controller.signal,
        (phase) => {
          this.phases.set(id, phase)
          this.scheduleEmit()
        }
      )
      // 首次安装即可使用，已有可用选择时保留用户的偏好。
      if (!controller.signal.aborted && !this.deps.store.status(this.selectedModel).ready) this.selectModel(id)
    } catch (err) {
      if (!controller.signal.aborted) {
        this.modelErrors.set(id, describeError(err))
        log.error('transcribe', `下载模型 ${id} 失败：${describeError(err)}`)
      }
    } finally {
      this.phases.delete(id)
      this.downloads.delete(id)
      this.aiDownloads.delete(id)
      this.scheduleEmit()
    }
  }

  pauseModel(id: TranscribeModelId): void {
    this.downloads.get(id)?.abort()
  }

  deleteModel(id: TranscribeModelId): void {
    if (!specOf(id)) throw new Error('未知的识别模型')
    if (this.downloads.has(id)) throw new Error('模型正在下载，请稍后再试')
    if (this.jobs.some((job) => job.model === id && (isActive(job.status) || job.id === this.current?.id))) {
      throw new Error('该模型有进行中或排队的转写任务，请完成或取消任务后再删除')
    }
    this.requireModel(id)
    if (this.recognizer?.model === id) this.releaseRecognizer()
    try {
      this.deps.store.remove(id)
      this.modelErrors.delete(id)
    } finally {
      if (id === this.selectedModel && !this.deps.store.status(id).ready) {
        const next = MODELS.find((model) => this.deps.store.status(model.id).ready)
        if (next) this.selectModel(next.id)
      }
      this.scheduleEmit()
    }
  }

  /** 取模型的识别器。同一个模型的识别器留在内存里重复用，换模型或长时间不用时重新加载。 */
  private async getRecognizer(id: TranscribeModelId): Promise<Recognizer> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.recognizer?.model === id && this.recognizer.language === this.language) return this.recognizer
    this.releaseRecognizer()
    const folder = this.deps.store.dir(id)
    const language = this.language
    const created = await this.hardware.create(id, folder, language, () => createRecognizer(id, folder, language))
    if (this.closed) { created.dispose?.(); throw new TranscribeAbortError() }
    this.recognizer = created
    return created
  }

  /* --------------------------------- 用户操作 --------------------------------- */

  control(action: TranscribeAction, id: string): void {
    const job = this.jobs.find((item) => item.id === id)
    if (!job) return
    switch (action) {
      case 'cancel':
        if (job.status === 'waiting') {
          job.status = 'cancelled'
          job.detail = null
          job.finishedAt = Date.now()
        } else if (job.status === 'running' && this.current?.id === id) {
          job.detail = '正在停止'
          this.current.controller.abort()
          this.scheduleEmit(job)
        } else return
        break
      case 'retry':
        if (isActive(job.status) || !job.input) return
        this.requireModel(job.model)
        if (job.status === 'done' || !job.covered?.length)
          Object.assign(job, { duration: 0, segments: [], covered: [], bounds: undefined })
        Object.assign(job, { status: 'waiting', percent: null, detail: '排队中', error: null, finishedAt: null })
        this.pump()
        break
      case 'remove':
        if (job.status === 'running' && this.current?.id === id) {
          // 等它停下来再删，见 run() 的收尾。
          job.removeAfterRun = true
          this.current.controller.abort()
          this.scheduleEmit(job)
        } else {
          if (isActive(job.status)) return
          this.jobs.splice(this.jobs.indexOf(job), 1)
        }
        break
    }
    this.queueSave()
    this.scheduleEmit()
  }

  clearFinished(): void {
    this.jobs = this.jobs.filter((job) => isActive(job.status))
    this.queueSave()
    this.scheduleEmit()
  }

  selectModel(id: string): void {
    const spec = specOf(id)
    if (!spec) return
    this.selectedModel = spec.id
    this.queueSave()
    this.scheduleEmit()
  }

  private releaseRecognizer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.recognizer?.dispose?.()
    this.recognizer = null
  }

  private scheduleRelease(): void {
    if (this.closed || !this.recognizer) return
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => { if (!this.current) this.releaseRecognizer() }, IDLE_RELEASE_MS)
  }

  async removeAcceleration(mode: Acceleration): Promise<void> {
    if (this.current || this.hardware.state().installing) throw Error('请等待当前任务结束')
    if (mode === 'auto' || mode === 'cpu') throw Error('请选择硬件后端')
    this.removingRuntime = true
    try {
      this.releaseRecognizer()
      await this.hardware.remove(mode)
      this.queueSave()
    } finally {
      this.removingRuntime = false
      this.pump()
    }
  }

  async acceleration(mode: Acceleration, install: boolean): Promise<void> {
    if (this.current || this.hardware.state().installing) throw Error('请等当前任务结束后再切换')
    if (install) {
      if (mode === 'auto' || mode === 'cpu') throw Error('请选择硬件后端')
      await this.hardware.install(mode)
      if (this.current) return
    }
    this.hardware.select(mode)
    this.releaseRecognizer()
    this.queueSave()
  }

  selectLanguage(language: string): void {
    if (!LANGUAGES.includes(language as TranscribeLanguage)) return
    this.language = language as TranscribeLanguage
    this.queueSave()
    this.scheduleEmit()
  }

  /** 把结果写成文件。 */
  async exportFile(id: string, format: TranscriptFormat, file: string): Promise<void> {
    const job = this.jobs.find((item) => item.id === id)
    if (!job) throw new Error('这条转写记录已经不在了')
    const text = format === 'srt' ? toSrt(job.segments) : toText(job.segments)
    await fs.writeFile(file, text, 'utf8')
  }

  /** 退出前：停掉正在进行的转写，把结果立刻写盘。 */
  shutdown(): void {
    this.closed = true
    this.hardware.close()
    this.releaseRecognizer()
    this.current?.controller.abort()
    for (const download of this.downloads.values()) download.abort()
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    this.saveNow()
  }

  /* ---------------------------------- 保存 ---------------------------------- */

  /** 把上次保存的结果读回来。 */
  private restore(): void {
    try {
      const data = JSON.parse(readFileSync(this.deps.stateFile, 'utf8')) as StoredData
      const picked = specOf(data.selectedModel ?? '')?.id
      if (picked) this.selectedModel = picked
      if (data.acceleration && (data.acceleration === 'cpu' || this.hardware.state().devices.some(d => d === data.acceleration)))
        this.hardware.select(data.acceleration)
      if (LANGUAGES.includes(data.language as TranscribeLanguage))
        this.language = data.language as TranscribeLanguage
      for (const raw of Array.isArray(data.jobs) ? data.jobs : []) {
        if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') continue
        const job: Job = {
          id: raw.id,
          bounds: raw.bounds,
          covered: Array.isArray(raw.covered)
            ? mergeIntervals(
                raw.covered.filter(
                  (c) => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start
                )
              )
            : [],
          title: typeof raw.title === 'string' ? raw.title : '未命名',
          source: typeof raw.source === 'string' ? raw.source : '',
          pageUrl: typeof raw.pageUrl === 'string' ? raw.pageUrl : '',
          model: specOf(raw.model) ? raw.model : defaultModel(),
          status: isActive(raw.status) ? 'error' : raw.status,
          percent: null,
          detail: null,
          error: isActive(raw.status)
            ? '应用关闭时转写被中断，可以重试'
            : typeof raw.error === 'string'
              ? raw.error
              : null,
          duration: typeof raw.duration === 'number' ? raw.duration : 0,
          segments: Array.isArray(raw.segments) ? raw.segments.filter(isSegment) : [],
          createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
          finishedAt: typeof raw.finishedAt === 'number' ? raw.finishedAt : null,
          input: raw.input && typeof raw.input === 'object' ? (raw.input as SourceInput) : null,
          removeAfterRun: false,
          usedTempFile: raw.usedTempFile === true
        }
        if (['done', 'error', 'cancelled'].includes(job.status)) this.jobs.push(job)
      }
    } catch {
      // 第一次运行，或者文件读不出来：从空列表开始。
    }
  }

  private queueSave(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.saveNow()
    }, 400)
  }

  private saveNow(): void {
    // 只留最近的一批记录，免得文件越长越大。
    while (this.jobs.length > MAX_JOBS) {
      const index = this.jobs.map((job) => job.status).lastIndexOf('done')
      this.jobs.splice(index >= 0 ? index : this.jobs.length - 1, 1)
    }
    const data: StoredData = {
      version: 1,
      selectedModel: this.selectedModel,
      language: this.language,
      acceleration: this.hardware.mode,
      jobs: this.jobs.filter((job) => !this.privateSources.has(job))
    }
    const tmp = `${this.deps.stateFile}.tmp`
    const serialized = JSON.stringify(data)
    this.saving = this.saving
      .then(() => fs.writeFile(tmp, serialized, 'utf8'))
      .then(() => fs.rename(tmp, this.deps.stateFile))
      .catch((err: unknown) => log.warn('transcribe', `保存转写结果失败：${describeError(err)}`))
  }

  private pendingJobs = new Set<Job>()
  private scheduleEmit(job?: Job): void {
    if (job) this.pendingJobs.add(job)
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.deps.onState(this.state())
      for (const pending of this.pendingJobs) if (this.jobs.includes(pending)) this.deps.onJob(this.full(pending))
      this.pendingJobs.clear()
    }, 150)
  }
}

const LANGUAGES: readonly string[] = ['zh', 'en', 'yue', 'ja', 'ko', 'de', 'fr', 'es', 'ru']

function isSegment(value: unknown): value is TranscribeSegment {
  if (!value || typeof value !== 'object') return false
  const segment = value as Record<string, unknown>
  return typeof segment.start === 'number' && typeof segment.end === 'number' && typeof segment.text === 'string'
}
