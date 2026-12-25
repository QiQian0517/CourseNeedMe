import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { shell, type DownloadItem } from 'electron'
import type {
  DownloadOptions,
  DownloadStatus,
  DownloadTask,
  ToastLevel,
  VideoItem,
  VideoKind
} from '../../shared/types'
import { sanitizeFileName } from '../../shared/media'
import { describeError, isRefused, type HttpService } from '../http'
import { log, safeUrl } from '../log'
import type { SettingsStore } from '../settings'
import { fetchManifest, planDash } from '../stream/dash'
import { buildHlsPlan } from '../stream/hls'
import {
  BrowserItemEngine,
  EngineStopped,
  FileEngine,
  removeDir,
  StreamEngine,
  type Engine,
  type EngineHost,
  type ProgressUpdate,
  type StagedFile,
  type StopReason,
  type StreamState
} from './engines'
import { locateFfmpeg } from './ffmpeg'

/** 下载目录里存放未完成任务中间文件的子目录。 */
export const TEMP_DIR_NAME = '.vdl-tmp'

export type DownloadAction = 'pause' | 'resume' | 'cancel' | 'remove' | 'retry'

interface Job {
  privateHttp?: HttpService
  id: number
  videoId: string | null
  url: string
  pageUrl: string
  kind: VideoKind | 'web'
  qualityId: string | null
  /** 不含扩展名的文件名主体 */
  base: string
  dir: string
  status: DownloadStatus
  received: number
  total: number | null
  percent: number | null
  speed: number
  eta: number | null
  detail: string | null
  error: string | null
  warning: string | null
  resumable: boolean
  thumb: string | null
  fileName: string
  files: string[]
  createdAt: number
  finishedAt: number | null
  // ---- 仅主进程内部使用 ----
  stopReason: StopReason | null
  /** 上次失败是因为服务器拒绝提供地址（多半是带时效的地址过期了） */
  refused: boolean
  engine: Engine | null
  /** kind === 'web' 时对应的 Electron 下载项 */
  item: DownloadItem | null
  state: StreamState
  meter: SpeedMeter
}

function isActive(status: DownloadStatus): boolean {
  return status === 'queued' || status === 'downloading' || status === 'processing'
}

/** 滑动窗口测速：取最近 5 秒内收到的字节数。 */
class SpeedMeter {
  private samples: Array<[number, number]> = []

  add(bytes: number): void {
    this.samples.push([Date.now(), bytes])
  }

  value(): number {
    const now = Date.now()
    while (this.samples.length && now - this.samples[0][0] > 5000) this.samples.shift()
    let total = 0
    for (const [, bytes] of this.samples) total += bytes
    return total / 5
  }
}

export interface DownloadManagerDeps {
  http: HttpService
  settings: SettingsStore
  notify: (level: ToastLevel, message: string) => void
  onChange: () => void
  /** 视频当前的地址：带时效的地址过期后，页面重新播放时拿到的新地址会接替它 */
  currentUrl: (videoId: string) => string | null
  /** 任务因为服务器拒绝提供播放列表或分片而失败（多半是地址过期） */
  onRefused: (videoId: string, message: string) => void
  /** 浏览器下载的内置保存位置对话框；返回 undefined 沿用默认路径，null 表示取消 */
  chooseSaveLocation?: (info: { defaultPath: string; fileName: string; dir: string; pageUrl: string }) => Promise<string | null | undefined>
}

export class DownloadManager {
  private readonly jobs: Job[] = []
  /** 已分配给各任务的最终路径（小写），避免同时完成的任务撞名。 */
  private readonly reserved = new Set<string>()
  private nextId = 1
  private emitTimer: NodeJS.Timeout | null = null
  private tickTimer: NodeJS.Timeout | null = null
  private shuttingDown = false

  constructor(private readonly deps: DownloadManagerDeps) {}

  /** 清掉上次异常退出遗留的中间文件。 */
  async sweep(): Promise<void> {
    await removeDir(join(this.deps.settings.downloadDir, TEMP_DIR_NAME))
  }

  list(): DownloadTask[] {
    return this.jobs.map((job) => this.toTask(job))
  }

  /* --------------------------------- 添加任务 -------------------------------- */

  add(item: VideoItem, pageUrl: string, opts: DownloadOptions = {}, privateHttp?: HttpService): DownloadTask {
    if (this.shuttingDown) throw new Error('应用正在退出，无法开始新的下载')
    if (item.drm) throw new Error('该视频受 DRM 保护，无法下载')
    // 同一视频已在队列或下载中时不重复添加。
    const existing = this.jobs.find((j) => j.videoId === item.id && isActive(j.status))
    if (existing) return this.toTask(existing)

    const base = sanitizeFileName(opts.name ?? '') || sanitizeFileName(item.name) || 'video'
    const job = this.createJob({
      videoId: item.id,
      url: item.url,
      pageUrl,
      kind: item.kind,
      base,
      thumb: item.thumb
    })
    job.privateHttp = privateHttp
    job.qualityId = opts.qualityId ?? null
    job.fileName = `${base}.${provisionalExt(item)}`
    this.jobs.unshift(job)
    this.enqueue(job)
    return this.toTask(job)
  }

  /** 接管网页自己触发的下载（点击下载链接、另存为等）。 */
  attachBrowserItem(item: DownloadItem, pageUrl: string, incognito = false): void {
    if (this.shuttingDown) {
      item.cancel()
      return
    }
    const dir = this.deps.settings.downloadDir
    const original = sanitizeFileName(item.getFilename(), 200) || 'download'
    const dot = original.lastIndexOf('.')
    const base = dot > 0 ? original.slice(0, dot) : original
    const ext = dot > 0 ? original.slice(dot + 1) : ''

    const job = this.createJob({
      videoId: null,
      url: item.getURL(),
      pageUrl,
      kind: 'web',
      base,
      thumb: null
    })
    const target = this.reservePath(dir, base, ext)
    this.reserved.delete(target.toLowerCase())
    job.fileName = basename(target)
    job.files = [target]
    // Chromium 直接写到最终路径；若用户随后建了同名文件，由它自己加序号。
    item.setSavePath(target)
    if (!incognito) log.info('downloads', `网页触发的下载 #${job.id}：${basename(target)} → ${target}；地址 ${safeUrl(item.getURL())}`)
    job.item = item
    this.jobs.unshift(job)
    void this.runJob(job)
    if (this.deps.chooseSaveLocation) void this.resolveSaveLocation(job, target)
  }

  /** 等内置保存对话框返回选择，再决定沿用默认路径、取消或改存到用户指定的位置。 */
  private async resolveSaveLocation(job: Job, defaultTarget: string): Promise<void> {
    if (!this.deps.chooseSaveLocation) return
    let chosenRaw: string | null | undefined
    try {
      chosenRaw = await this.deps.chooseSaveLocation({
        defaultPath: defaultTarget,
        fileName: basename(defaultTarget),
        dir: dirname(defaultTarget),
        pageUrl: job.pageUrl
      })
    } catch {
      return
    }
    if (this.shuttingDown) return
    if (chosenRaw === null) {
      if (isActive(job.status)) {
        job.stopReason = 'cancel'
        job.engine?.cancel()
      } else if (job.status === 'completed') {
        try { rmSync(defaultTarget, { force: true }) } catch { /* 文件可能已被移走 */ }
        job.status = 'cancelled'
        job.files = []
        job.finishedAt = Date.now()
        job.percent = null
        job.received = 0
        job.total = null
        this.touch()
      }
      return
    }
    if (typeof chosenRaw !== 'string') return
    const raw = chosenRaw.trim().replace(/^"(.*)"$/, '$1')
    if (!raw) return
    const chosen = isAbsolute(raw) ? resolve(raw) : join(dirname(defaultTarget), raw)
    if (chosen.toLowerCase() === defaultTarget.toLowerCase()) return
    // 下载完成后才能改名；期间用户可能暂停或取消。
    while (job.engine && !this.shuttingDown) await new Promise((r) => setTimeout(r, 80))
    if (job.status !== 'completed' || !existsSync(defaultTarget)) return
    let finalPath = chosen
    if (existsSync(finalPath)) {
      const ext = extname(finalPath)
      const stem = ext ? finalPath.slice(0, -ext.length) : finalPath
      let n = 2
      while (existsSync(`${stem} (${n})${ext}`)) n++
      finalPath = `${stem} (${n})${ext}`
    }
    try {
      mkdirSync(dirname(finalPath), { recursive: true })
      renameSync(defaultTarget, finalPath)
    } catch (err) {
      job.warning = `已保存到默认位置（无法保存到所选路径：${describeError(err)}）`
      this.touch()
      return
    }
    job.dir = dirname(finalPath)
    job.files = [finalPath]
    job.fileName = basename(finalPath)
    this.touch()
    this.deps.notify('info', `已保存：${finalPath}`)
  }

  private createJob(init: {
    videoId: string | null
    url: string
    pageUrl: string
    kind: VideoKind | 'web'
    /** 不含扩展名的文件名主体 */
    base: string
    thumb: string | null
  }): Job {
    const id = this.nextId++
    const dir = this.deps.settings.downloadDir
    const workDir = join(dir, TEMP_DIR_NAME, String(id))
    return {
      id,
      ...init,
      qualityId: null,
      dir,
      status: 'queued',
      received: 0,
      total: null,
      percent: null,
      speed: 0,
      eta: null,
      detail: null,
      error: null,
      warning: null,
      resumable: false,
      fileName: init.base,
      files: [],
      createdAt: Date.now(),
      finishedAt: null,
      stopReason: null,
      refused: false,
      engine: null,
      item: null,
      state: freshState(workDir),
      meter: new SpeedMeter()
    }
  }

  /* --------------------------------- 调度执行 -------------------------------- */

  private enqueue(job: Job): void {
    job.status = 'queued'
    this.pump()
    this.touch()
  }

  private pump(): void {
    if (this.shuttingDown) return
    const limit = this.deps.settings.get().maxConcurrent
    const running = this.jobs.filter((j) => j.status === 'downloading' || j.status === 'processing').length
    const waiting = this.jobs.filter((j) => j.status === 'queued')
    for (const job of waiting.slice(0, Math.max(0, limit - running))) void this.runJob(job)
  }

  private async runJob(job: Job): Promise<void> {
    if (job.engine) return
    job.status = 'downloading'
    job.error = null
    job.warning = null
    job.stopReason = null
    job.finishedAt = null
    this.ensureTicker()
    this.touch()

    let engine: Engine | null = null
    try {
      engine = this.createEngine(job, this.makeHost(job))
      job.engine = engine
      await engine.run()
      const stopped = job.stopReason
      if (stopped) throw new EngineStopped(stopped)
      job.status = 'completed'
      job.finishedAt = Date.now()
      job.percent = 100
      job.detail = null
      if (job.total && job.total > 0) job.received = job.total
      this.deps.notify('success', `下载完成：${job.fileName}`)
    } catch (err) {
      if (err instanceof EngineStopped) {
        if (err.reason === 'pause') {
          job.status = 'paused'
          job.resumable = true
          job.detail = '已暂停'
        } else {
          job.status = 'cancelled'
          job.finishedAt = Date.now()
          job.detail = null
          this.discardTemp(job)
        }
      } else {
        job.status = 'error'
        job.error = describeError(err)
        job.detail = null
        job.finishedAt = Date.now()
        job.resumable = job.item
          ? canResumeItem(job.item)
          : engine instanceof FileEngine || engine instanceof StreamEngine
        if (!job.privateHttp) log.error(
          'downloads',
          `任务 #${job.id}（${job.kind}）失败：${describeError(err)}；地址 ${safeUrl(job.url)}；页面 ${safeUrl(job.pageUrl)}`
        )
        job.refused = isRefused(err)
        if (job.refused && job.videoId) this.deps.onRefused(job.videoId, job.error)
      }
    } finally {
      job.engine = null
      job.stopReason = null
      job.speed = 0
      job.eta = null
      job.meter = new SpeedMeter()
      this.pump()
      this.touch()
    }
  }

  private createEngine(job: Job, host: EngineHost): Engine {
    switch (job.kind) {
      case 'file':
      case 'segment':
        return new FileEngine(host, job.url, join(job.state.workDir, 'file.part'), extOf(job.fileName) || 'mp4')
      case 'hls':
        return new StreamEngine(host, job.state, () =>
          buildHlsPlan(job.url, job.privateHttp ?? this.deps.http, job.pageUrl, job.qualityId)
        )
      case 'dash':
        return new StreamEngine(host, job.state, async () =>
          planDash(await fetchManifest(job.url, job.privateHttp ?? this.deps.http, job.pageUrl), job.qualityId)
        )
      case 'web': {
        if (!job.item) throw new Error('下载项已失效，请重新下载')
        return new BrowserItemEngine(job.item, host)
      }
    }
  }

  private makeHost(job: Job): EngineHost {
    const settings = this.deps.settings.get()
    return {
      http: job.privateHttp ?? this.deps.http,
      referer: job.pageUrl,
      segmentConcurrency: settings.segmentConcurrency,
      ffmpeg: locateFfmpeg(settings.ffmpegPath)?.path ?? null,
      remuxToMp4: settings.remuxToMp4,
      isStopped: () => job.stopReason,
      onBytes: (count) => job.meter.add(count),
      onProgress: (update) => this.applyProgress(job, update),
      finalize: (staged) => this.finalize(job, staged)
    }
  }

  private applyProgress(job: Job, update: ProgressUpdate): void {
    if (update.phase) job.status = update.phase
    if (update.received != null) job.received = update.received
    if (update.total !== undefined) job.total = update.total
    if (update.percent != null) job.percent = update.percent
    else if (job.total && update.received != null) job.percent = Math.min(100, (job.received / job.total) * 100)
    if (update.detail !== undefined) job.detail = update.detail
    if (update.ext) job.fileName = `${job.base}.${update.ext}`
    if (update.warning) job.warning = update.warning
    this.touch()
  }

  /** 给最终文件挑一个不与现有文件、其他任务冲突的名字。 */
  private reservePath(dir: string, base: string, ext: string, suffix = ''): string {
    const taken = (candidate: string): boolean =>
      this.reserved.has(candidate.toLowerCase()) || existsSync(candidate)
    const compose = (n: number): string => {
      const name = n < 2 ? `${base}${suffix}` : `${base}${suffix} (${n})`
      return ext ? `${name}.${ext}` : name
    }
    let n = 1
    while (taken(join(dir, compose(n)))) n++
    const path = join(dir, compose(n))
    this.reserved.add(path.toLowerCase())
    return path
  }

  private finalize(job: Job, staged: StagedFile[]): void {
    const separate = staged.length > 1
    mkdirSync(job.dir, { recursive: true })
    const targets: string[] = []
    // 挑名与改名之间不能有 await，否则两个同时完成的任务可能选中同一个名字。
    for (const file of staged) {
      if (!existsSync(file.path)) {
        for (const target of targets) this.reserved.delete(target.toLowerCase())
        throw new Error(`中间文件不存在：${basename(file.path)}`)
      }
      const target = this.reservePath(
        job.dir,
        job.base,
        file.ext,
        separate ? (file.role === 'audio' ? ' [音频]' : ' [视频]') : ''
      )
      renameSync(file.path, target)
      this.reserved.delete(target.toLowerCase())
      targets.push(target)
    }
    job.files = targets
    job.fileName = targets.length === 1 ? basename(targets[0]) : targets.map((p) => basename(p)).join(' + ')
    void removeDir(job.state.workDir)
    this.touch()
  }

  /** 未完成的任务被取消 / 移除时，丢掉它的中间文件。 */
  private discardTemp(job: Job): void {
    if (job.kind === 'web') this.releaseBrowserItem(job)
    else void removeDir(job.state.workDir)
  }

  /** 任务不再需要它的浏览器下载项：没下完的就取消掉，浏览器才会停止重试并删除半截文件。 */
  private releaseBrowserItem(job: Job): void {
    const item = job.item
    job.item = null
    if (!item) return
    try {
      if (item.getState() !== 'completed') item.cancel()
    } catch {
      // 下载项已随会话失效。
    }
  }

  /**
   * 带时效的播放地址过期后，页面重新播放时会拿到新地址。继续任务之前换成新地址；
   * 地址换过、或者上次是被服务器拒绝的，就要重新解析播放列表，因为分片地址也跟着过期了。
   * 已经下好的分片不受影响，仍然会沿用。
   */
  private adoptFreshAddress(job: Job): void {
    const latest = job.videoId ? this.deps.currentUrl(job.videoId) : null
    const changed = !!latest && latest !== job.url
    if (changed) job.url = latest as string
    if (changed || job.refused) job.state.plan = null
    job.refused = false
  }

  /** 浏览器的下载项没法从头再来：丢弃它，改由本程序按同一地址重新下载到一个新的中间目录。 */
  private restartAsFileDownload(job: Job): void {
    this.releaseBrowserItem(job)
    job.kind = 'file'
    job.files = []
    job.received = 0
    job.total = null
    job.percent = null
    job.state = freshState(`${job.state.workDir}-${Date.now().toString(36)}`)
  }

  /* --------------------------------- 用户操作 -------------------------------- */

  control(action: DownloadAction, id: number): void {
    const job = this.jobs.find((j) => j.id === id)
    if (!job) return
    switch (action) {
      case 'pause':
        if (job.status === 'queued') {
          job.status = 'paused'
          job.resumable = true
          job.detail = '已暂停'
        } else if (isActive(job.status)) {
          job.stopReason = 'pause'
          job.engine?.pause()
        }
        break
      case 'resume':
        if (job.status === 'paused' || (job.status === 'error' && job.resumable)) {
          this.adoptFreshAddress(job)
          // 浏览器那边已经没有可续传的半截文件（例如还没收到数据就被暂停），只能从头下载。
          if (job.kind === 'web' && !canResumeItem(job.item)) this.restartAsFileDownload(job)
          job.error = null
          job.detail = null
          this.enqueue(job)
        }
        break
      case 'cancel':
        if (isActive(job.status)) {
          job.stopReason = 'cancel'
          job.engine?.cancel()
        } else if (job.status === 'paused' || job.status === 'error') {
          job.status = 'cancelled'
          job.finishedAt = Date.now()
          job.detail = null
          job.resumable = false
          this.discardTemp(job)
        }
        break
      case 'remove':
        if (isActive(job.status)) break
        this.discardTemp(job)
        this.jobs.splice(this.jobs.indexOf(job), 1)
        break
      case 'retry': {
        if (job.status !== 'error' && job.status !== 'cancelled') break
        this.adoptFreshAddress(job)
        // 换一个新目录从头下载；旧中间文件在后台删除，不会与新的写入抢同一个目录。
        const previous = job.state.workDir
        void removeDir(previous)
        if (job.kind === 'web') this.restartAsFileDownload(job)
        job.error = null
        job.warning = null
        job.received = 0
        job.total = null
        job.percent = null
        job.detail = null
        job.resumable = false
        job.finishedAt = null
        job.state = freshState(`${previous}-${Date.now().toString(36)}`)
        this.enqueue(job)
        break
      }
    }
    this.touch()
  }

  clearFinished(): void {
    for (const job of [...this.jobs]) {
      if (job.status !== 'completed' && job.status !== 'cancelled' && job.status !== 'error') continue
      this.discardTemp(job)
      this.jobs.splice(this.jobs.indexOf(job), 1)
    }
    this.touch()
  }

  async openFile(id: number): Promise<void> {
    const file = this.jobs.find((j) => j.id === id)?.files[0]
    if (!file) throw new Error('文件尚未下载完成')
    if (!existsSync(file)) throw new Error('文件已不存在，可能被移动或删除')
    const error = await shell.openPath(file)
    if (error) throw new Error(error)
  }

  showInFolder(id: number): void {
    const file = this.jobs.find((j) => j.id === id)?.files[0]
    if (!file) throw new Error('文件尚未下载完成')
    if (!existsSync(file)) throw new Error('文件已不存在，可能被移动或删除')
    shell.showItemInFolder(file)
  }

  /** 退出前停止所有任务并清理中间文件。 */
  async shutdown(): Promise<void> {
    this.shuttingDown = true
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.tickTimer = null
    for (const job of this.jobs) {
      if (!job.engine) continue
      job.stopReason = 'cancel'
      job.engine.cancel()
    }
    const deadline = Date.now() + 2500
    while (this.jobs.some((j) => j.engine) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await this.sweep()
  }

  /* --------------------------------- 状态输出 -------------------------------- */

  /** 下载期间每 500ms 刷新一次速度与剩余时间。 */
  private ensureTicker(): void {
    if (this.tickTimer) return
    this.tickTimer = setInterval(() => {
      const active = this.jobs.filter((j) => j.status === 'downloading' || j.status === 'processing')
      if (!active.length) {
        if (this.tickTimer) clearInterval(this.tickTimer)
        this.tickTimer = null
        return
      }
      for (const job of active) {
        job.speed = job.status === 'downloading' ? job.meter.value() : 0
        job.eta =
          job.status === 'downloading' && job.total && job.total > job.received && job.speed > 0
            ? (job.total - job.received) / job.speed
            : null
      }
      this.deps.onChange()
    }, 500)
  }

  private touch(): void {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.deps.onChange()
    }, 120)
  }

  private toTask(job: Job): DownloadTask {
    return {
      id: job.id,
      videoId: job.videoId,
      url: job.url,
      pageUrl: job.pageUrl,
      kind: job.kind,
      status: job.status,
      fileName: job.fileName,
      received: job.received,
      total: job.total,
      percent: job.percent,
      speed: job.speed,
      eta: job.eta,
      detail: job.detail,
      error: job.error,
      warning: job.warning,
      canPause: job.status === 'queued' || job.status === 'downloading',
      canResume: job.status === 'paused' || (job.status === 'error' && job.resumable),
      thumb: job.thumb,
      dir: job.dir,
      files: [...job.files],
      createdAt: job.createdAt,
      finishedAt: job.finishedAt
    }
  }
}

/* --------------------------------- 工具函数 --------------------------------- */

/** DownloadItem 在下载结束后可能失效，访问它一律包在 try 里。 */
function canResumeItem(item: DownloadItem | null): boolean {
  if (!item) return false
  try {
    return item.canResume()
  } catch {
    return false
  }
}

function freshState(workDir: string): StreamState {
  return {
    plan: null,
    workDir,
    partsDir: join(workDir, 'parts'),
    done: new Set(),
    sizes: new Map(),
    receivedTotal: 0,
    segmentTotal: 0
  }
}

function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ''
}

/** 拿到播放列表之前用于展示的扩展名。 */
function provisionalExt(item: VideoItem): string {
  if (item.kind === 'file') return item.ext || 'mp4'
  if (item.kind === 'segment') return (item.mimeType ?? '').startsWith('audio/') ? 'm4a' : 'mp4'
  if (item.kind === 'hls') return item.ext || 'ts'
  return 'mp4'
}
