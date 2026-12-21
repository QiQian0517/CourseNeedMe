import { createHash } from 'node:crypto'
import { nativeImage } from 'electron'
import type { VideoItem, VideoKind } from '../shared/types'
import type { PageFoundItem, PageReport } from '../shared/page'
import {
  classifyNetwork,
  hostOf,
  kindFromElement,
  kindFromUrl,
  qualityLabel,
  sanitizeFileName,
  urlStem
} from '../shared/media'
import { describeError, isRefused, type HttpService } from './http'
import { usableThumb } from './image'
import { log, safeUrl } from './log'
import { fetchManifest, type DashTrack } from './stream/dash'
import { probeHls } from './stream/hls'

/** 带内部字段的视频条目；对外只暴露 toItem() 的结果。 */
export interface VideoEntry extends VideoItem {
  /** 页面上存在对应的 <video> 元素 */
  fromElement: boolean
  posterUrl: string | null
  /** 页面实际请求该地址时发出的 Referer，下载时原样复用 */
  referrer: string | null
  order: number
  /** 文件名的来源，决定后续信息能否覆盖它（优先级从高到低） */
  nameSource: 'custom' | 'explicit' | 'page' | 'stem' | 'host'
  /** 默认文件名及其来源，用于「恢复默认」 */
  defaultSource: VideoEntry['nameSource']
  thumbAttempts: number
  /** 地址被服务器拒绝的时刻（毫秒时间戳）；地址有效时为 0 */
  staleAt: number
}

const NAME_PRIORITY: VideoEntry['nameSource'][] = ['custom', 'explicit', 'page', 'stem', 'host']

interface Bucket {
  entries: Map<string, VideoEntry>
  /** 接替过旧条目的地址 → 条目 id（条目的 id 仍是最初那个地址算出来的） */
  aliases: Map<string, string>
  order: number
  /** 页面已经请求过 m3u8 / mpd，此时分片不单独列出 */
  hasPlaylist: boolean
  segments: number
  pageTitle: string
  pageUrl: string
}

interface RegisterInfo {
  /** 页面元素 / 链接自带的标题 */
  label?: string | null
  poster?: string | null
  thumb?: string | null
  duration?: number | null
  width?: number | null
  height?: number | null
  mimeType?: string | null
  size?: number | null
  fromElement?: boolean
  referrer?: string | null
}

export interface RegistryHooks {
  http: (wcId: number) => HttpService
  pageTitle: (wcId: number) => string
  pageUrl: (wcId: number) => string
  /** 让浏览器把页面上对应的视频画面截下来 */
  captureThumb: (wcId: number, entry: VideoEntry) => Promise<string | null>
  onChange: (wcId: number) => void
}

/** 没有播放列表时最多单独列出多少个分片（应对播放器通过接口直接拿分片地址的站点）。 */
const MAX_SEGMENTS = 12
const MAX_REPORT_ITEMS = 500
const MAX_THUMB_ATTEMPTS = 3
/** 地址被拒绝后，多久之内出现的新地址才算它的接替者 */
const STALE_WINDOW_MS = 30 * 60 * 1000
const STALE_MESSAGE = '播放地址已被服务器拒绝，多半是过期了'

/* --------------------------------- 校验与工具 ------------------------------- */

function hashId(url: string): string {
  return createHash('sha1').update(url).digest('hex').slice(0, 16)
}

/** 两个地址是否指向同一个资源：协议、主机、端口和路径都相同，只是查询参数不同（时效签名通常只放在查询参数里）。 */
function sameResource(a: string, b: string): boolean {
  try {
    const left = new URL(a)
    const right = new URL(b)
    return left.protocol === right.protocol && left.host === right.host && left.pathname === right.pathname
  } catch {
    return false
  }
}

function isHttpUrl(value: unknown, maxLength = 8192): value is string {
  return typeof value === 'string' && value.length <= maxLength && /^https?:\/\//i.test(value)
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** 页面脚本传来的数据逐项校验，异常项直接丢弃。 */
function sanitizeFound(raw: unknown): PageFoundItem | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  if (!isHttpUrl(item.url)) return null
  if (item.via !== 'element' && item.via !== 'link' && item.via !== 'resource') return null
  const out: PageFoundItem = { url: item.url, via: item.via }
  if (typeof item.title === 'string' && item.title.length <= 500) out.title = item.title
  if (isHttpUrl(item.poster, 4096)) out.poster = item.poster
  if (typeof item.thumb === 'string' && item.thumb.length <= 400_000 && item.thumb.startsWith('data:image/')) {
    out.thumb = item.thumb
  }
  out.duration = finite(item.duration)
  out.width = finite(item.width)
  out.height = finite(item.height)
  return out
}

function byQuality(
  a: { height: number | null; bandwidth: number },
  b: { height: number | null; bandwidth: number }
): number {
  return (b.height ?? -1) - (a.height ?? -1) || b.bandwidth - a.bandwidth
}

async function fetchPosterThumb(http: HttpService, posterUrl: string, referer: string | null): Promise<string | null> {
  try {
    const { buffer } = await http.get(posterUrl, { referer, maxBytes: 8 * 1024 * 1024, timeoutMs: 15000 })
    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) return null
    const resized = image.getSize().width > 480 ? image.resize({ width: 480 }) : image
    return usableThumb(`data:image/jpeg;base64,${resized.toJPEG(80).toString('base64')}`)
  } catch {
    return null
  }
}

/**
 * 页面脚本随报告一起送来的画面。页面给了封面时不用它：封面由补图流程去取，通常比停在第一帧的画面好看。
 */
function reportedThumb(info: RegisterInfo): string | null {
  if (!info.thumb || info.poster) return null
  return usableThumb(info.thumb)
}

/* ----------------------------------- 登记表 --------------------------------- */

/**
 * 每个标签页一份视频清单。数据来自两路：页面注入脚本（DOM、资源时序）和网络嗅探
 * （Content-Type / 扩展名），按 URL 合并，因此 <video> 元素的元信息和网络侧的
 * 文件大小能汇总到同一条上。
 */
export class VideoRegistry {
  private readonly buckets = new Map<number, Bucket>()
  private readonly dirty = new Set<number>()
  private emitTimer: NodeJS.Timeout | null = null
  private thumbChain: Promise<unknown> = Promise.resolve()

  constructor(private readonly hooks: RegistryHooks) {}

  private ensureBucket(wcId: number): Bucket {
    let bucket = this.buckets.get(wcId)
    if (!bucket) {
      bucket = {
        entries: new Map(),
        aliases: new Map(),
        order: 0,
        hasPlaylist: false,
        segments: 0,
        pageTitle: this.hooks.pageTitle(wcId),
        pageUrl: this.hooks.pageUrl(wcId)
      }
      this.buckets.set(wcId, bucket)
    }
    return bucket
  }

  /** 主框架跳转到新页面时清空清单。 */
  reset(wcId: number): void {
    const bucket = this.ensureBucket(wcId)
    bucket.entries.clear()
    bucket.aliases.clear()
    bucket.order = 0
    bucket.hasPlaylist = false
    bucket.segments = 0
    bucket.pageTitle = this.hooks.pageTitle(wcId)
    bucket.pageUrl = this.hooks.pageUrl(wcId)
    this.scheduleEmit(wcId)
  }

  close(wcId: number): void {
    this.buckets.delete(wcId)
    this.dirty.delete(wcId)
  }

  setPage(wcId: number, url: string, title: string): void {
    const bucket = this.ensureBucket(wcId)
    bucket.pageUrl = url
    bucket.pageTitle = title
    // 标题可能晚于视频被探测到：仍跟着页面标题走的条目（没有更具体的名字）换成当前标题。
    const pageName = sanitizeFileName(title)
    if (pageName) {
      for (const entry of bucket.entries.values()) {
        if (NAME_PRIORITY.indexOf(entry.nameSource) < NAME_PRIORITY.indexOf('page')) continue
        entry.name = pageName
        entry.defaultName = pageName
        entry.nameSource = 'page'
        entry.defaultSource = 'page'
      }
    }
    this.scheduleEmit(wcId)
  }

  /* --------------------------------- 登记条目 -------------------------------- */

  private upsert(
    bucket: Bucket,
    wcId: number,
    url: string,
    kind: { kind: VideoKind; ext: string },
    info: RegisterInfo
  ): { entry: VideoEntry; created: boolean; revived: boolean } {
    let entry = bucket.entries.get(bucket.aliases.get(url) ?? hashId(url))
    let created = false
    let revived = false

    if (!entry) {
      const expired = this.expiredTwin(bucket, url)
      if (expired) {
        // 新地址接替过期的那一条。条目的 id、名字和在进行的任务都保持不变。
        entry = expired
        entry.url = url
        entry.stale = false
        entry.staleAt = 0
        entry.error = null
        bucket.aliases.set(url, entry.id)
        revived = true
      }
    }

    if (!entry) {
      const explicit = sanitizeFileName(info.label ?? '')
      const page = sanitizeFileName(bucket.pageTitle)
      const stem = sanitizeFileName(urlStem(url))
      const host = hostOf(url)
      const nameSource: VideoEntry['nameSource'] = explicit
        ? 'explicit'
        : page
          ? 'page'
          : stem
            ? 'stem'
            : 'host'
      const name = explicit || page || stem || host || 'video'
      const id = hashId(url)
      entry = {
        id,
        url,
        kind: kind.kind,
        ext: kind.ext,
        name,
        defaultName: name,
        customNamed: false,
        thumb: reportedThumb(info),
        size: null,
        estimatedSize: null,
        duration: info.duration ?? null,
        width: info.width ?? null,
        height: info.height ?? null,
        mimeType: info.mimeType ?? null,
        qualities: [],
        hasAudio: false,
        drm: false,
        error: null,
        stale: false,
        staleAt: 0,
        probing: false,
        segmentCount: null,
        fromElement: false,
        posterUrl: null,
        referrer: null,
        order: bucket.order++,
        nameSource,
        defaultSource: nameSource,
        thumbAttempts: 0
      }
      bucket.entries.set(id, entry)
      created = true
    } else {
      // 后到的信息只补空缺、只向上提升文件名的来源，不覆盖更具体的内容。
      const explicit = sanitizeFileName(info.label ?? '')
      if (explicit && NAME_PRIORITY.indexOf('explicit') < NAME_PRIORITY.indexOf(entry.nameSource)) {
        entry.name = explicit
        entry.nameSource = 'explicit'
      }
      if (explicit && NAME_PRIORITY.indexOf('explicit') < NAME_PRIORITY.indexOf(entry.defaultSource)) {
        entry.defaultName = explicit
        entry.defaultSource = 'explicit'
      }
      if (!entry.thumb && !entry.posterUrl) entry.thumb = reportedThumb(info)
    }

    if (info.poster && !entry.posterUrl) entry.posterUrl = info.poster
    if (info.fromElement) entry.fromElement = true
    if (info.referrer && !entry.referrer) entry.referrer = info.referrer
    if (info.mimeType && !entry.mimeType) entry.mimeType = info.mimeType
    entry.duration ??= info.duration ?? null
    entry.width ??= info.width ?? null
    entry.height ??= info.height ?? null
    if (info.size && !entry.size) entry.size = info.size
    this.scheduleEmit(wcId)
    return { entry, created, revived }
  }

  private registerSegment(bucket: Bucket, wcId: number, url: string, info: RegisterInfo): void {
    if (bucket.hasPlaylist || bucket.segments >= MAX_SEGMENTS) return
    if (this.upsert(bucket, wcId, url, { kind: 'segment', ext: 'm4s' }, info).created) bucket.segments++
  }

  /** 登记一个流（m3u8 / mpd）：此后页面里的分片不再单独列出。 */
  private registerStream(bucket: Bucket, wcId: number, url: string, kind: VideoKind, info: RegisterInfo): void {
    const { entry, created, revived } = this.upsert(bucket, wcId, url, { kind, ext: kind === 'hls' ? 'm3u8' : 'mpd' }, info)
    if (!bucket.hasPlaylist) {
      bucket.hasPlaylist = true
      for (const [id, e] of bucket.entries) {
        if (e.kind === 'segment') bucket.entries.delete(id)
      }
      bucket.segments = 0
    }
    // 换了新地址的条目要重新读一遍播放列表：时长、清晰度这些可能变了。
    if (created || revived) void this.probe(wcId, entry)
  }

  /**
   * 刚被服务器拒绝、并且与 url 同路径的条目，作为新地址的接替对象。
   * 同一路径下还有别的有效条目时不算：那说明这个路径对应多个资源，不能合并。
   */
  private expiredTwin(bucket: Bucket, url: string): VideoEntry | null {
    const fresh = hashId(url)
    let found: VideoEntry | null = null
    for (const entry of bucket.entries.values()) {
      if (entry.id === fresh || !sameResource(entry.url, url)) continue
      if (!entry.stale || Date.now() - entry.staleAt > STALE_WINDOW_MS) return null
      found = entry
    }
    return found
  }

  /** 来自页面注入脚本的报告。 */
  applyPageReport(wcId: number, report: PageReport): void {
    if (!report || typeof report !== 'object' || !Array.isArray(report.items)) return
    const bucket = this.buckets.get(wcId)
    if (!bucket) return
    if (report.top === true && typeof report.pageTitle === 'string' && report.pageTitle.length <= 1000) {
      this.setPage(wcId, isHttpUrl(report.pageUrl) ? report.pageUrl : '', report.pageTitle)
    }
    for (const raw of report.items.slice(0, MAX_REPORT_ITEMS)) {
      const item = sanitizeFound(raw)
      if (!item) continue
      const kind = item.via === 'element' ? kindFromElement(item.url) : kindFromUrl(item.url)
      if (!kind) continue
      const info: RegisterInfo = {
        label: item.title,
        poster: item.poster,
        thumb: item.thumb,
        duration: item.duration,
        width: item.width,
        height: item.height,
        fromElement: item.via === 'element'
      }
      if (kind.kind === 'segment') this.registerSegment(bucket, wcId, item.url, info)
      else if (kind.kind === 'file') this.upsert(bucket, wcId, item.url, kind, info)
      else this.registerStream(bucket, wcId, item.url, kind.kind, info)
    }
  }

  /** 网络嗅探到的响应；返回 true 表示这是一条媒体响应。 */
  applyNetwork(
    wcId: number,
    url: string,
    contentType: string | undefined,
    meta: { referrer?: string | null; length?: number | null } = {}
  ): boolean {
    const bucket = this.buckets.get(wcId)
    if (!bucket) return false
    const kind = classifyNetwork(url, contentType)
    if (!kind) return false

    const info: RegisterInfo = {
      mimeType: contentType ? contentType.split(';')[0].trim().toLowerCase() : null,
      size: meta.length ?? null,
      referrer: meta.referrer ?? null
    }
    if (kind.kind === 'segment') this.registerSegment(bucket, wcId, url, info)
    else if (kind.kind === 'file') this.upsert(bucket, wcId, url, kind, info)
    else this.registerStream(bucket, wcId, url, kind.kind, info)
    return true
  }

  /** 右键菜单「下载此视频」：地址可能还不在清单里，先登记进来。 */
  adopt(wcId: number, url: string): VideoEntry | null {
    if (!isHttpUrl(url)) return null
    const bucket = this.ensureBucket(wcId)
    const kind = kindFromElement(url)
    if (kind.kind === 'hls' || kind.kind === 'dash') this.registerStream(bucket, wcId, url, kind.kind, { fromElement: true })
    else return this.upsert(bucket, wcId, url, kind, { fromElement: true }).entry
    return bucket.entries.get(bucket.aliases.get(url) ?? hashId(url)) ?? null
  }

  /* --------------------------------- 查询与修改 ------------------------------- */

  /** 播放地址被服务器拒绝（多半是带时效的地址过期了）。此后同一资源的新地址会接替它。 */
  markStale(id: string, message: string): void {
    for (const [wcId, bucket] of this.buckets) {
      const entry = bucket.entries.get(id)
      if (!entry || entry.stale) continue
      entry.stale = true
      entry.staleAt = Date.now()
      entry.error = message
      this.scheduleEmit(wcId)
    }
  }

  /** 这个视频当前的地址：过期的地址可能已经被页面重新播放时拿到的新地址接替。 */
  currentUrl(id: string): string | null {
    for (const bucket of this.buckets.values()) {
      const entry = bucket.entries.get(id)
      if (entry) return entry.url
    }
    return null
  }

  /** 重新读取地址已过期的流的播放列表：被拒绝可能只是暂时的，旧地址还能用的话就恢复。 */
  reprobeStale(wcId: number): void {
    const bucket = this.buckets.get(wcId)
    if (!bucket) return
    for (const entry of bucket.entries.values()) {
      if (entry.stale && entry.kind !== 'file' && entry.kind !== 'segment') void this.probe(wcId, entry)
    }
  }

  list(wcId: number | null): VideoItem[] {
    const bucket = wcId == null ? undefined : this.buckets.get(wcId)
    if (!bucket) return []
    return [...bucket.entries.values()].sort((a, b) => a.order - b.order).map((entry) => this.toItem(entry))
  }

  get(wcId: number | null, id: string): VideoEntry | undefined {
    return wcId == null ? undefined : this.buckets.get(wcId)?.entries.get(id)
  }

  /** 修改保存用的文件名；name 为空白时恢复默认文件名。 */
  rename(wcId: number | null, id: string, name: string): VideoItem {
    const entry = wcId == null ? undefined : this.buckets.get(wcId)?.entries.get(id)
    if (!entry || wcId == null) throw new Error('该视频已不在当前页面中')
    if (!name.trim()) {
      entry.name = entry.defaultName
      entry.customNamed = false
      entry.nameSource = entry.defaultSource
    } else {
      const clean = sanitizeFileName(name)
      if (!clean) throw new Error('文件名不能只包含非法字符')
      entry.name = clean
      entry.customNamed = true
      entry.nameSource = 'custom'
    }
    this.scheduleEmit(wcId)
    return this.toItem(entry)
  }

  toItem(entry: VideoEntry): VideoItem {
    return {
      id: entry.id,
      url: entry.url,
      kind: entry.kind,
      ext: entry.ext,
      name: entry.name,
      defaultName: entry.defaultName,
      customNamed: entry.customNamed,
      thumb: entry.thumb,
      size: entry.size,
      estimatedSize: entry.estimatedSize,
      duration: entry.duration,
      width: entry.width,
      height: entry.height,
      mimeType: entry.mimeType,
      qualities: entry.qualities,
      hasAudio: entry.hasAudio,
      drm: entry.drm,
      error: entry.error,
      stale: entry.stale,
      probing: entry.probing,
      segmentCount: entry.segmentCount
    }
  }

  /* --------------------------------- 播放列表探测 ----------------------------- */

  /** 读取 m3u8 / mpd，补全时长、清晰度、体积估算等展示信息；失败只记录原因。 */
  private async probe(wcId: number, entry: VideoEntry): Promise<void> {
    const bucket = this.buckets.get(wcId)
    if (!bucket || entry.probing) return
    entry.probing = true
    entry.error = null
    entry.stale = false
    entry.staleAt = 0
    this.scheduleEmit(wcId)
    const http = this.hooks.http(wcId)
    try {
      const referer = entry.referrer || bucket.pageUrl || null
      if (entry.kind === 'hls') {
        const probe = await probeHls(entry.url, http, referer)
        const media = probe.media
        entry.duration = media.totalDuration || null
        entry.segmentCount = media.segments.length
        entry.ext = media.fmp4 ? 'mp4' : 'ts'
        entry.hasAudio = !!probe.audio?.segments.length
        entry.drm = media.drm
        if (media.encryption === 'unsupported') {
          entry.error = media.drm ? '该流受 DRM 保护，无法下载' : '不支持 SAMPLE-AES 加密的 HLS 流'
        }
        if (probe.master) {
          entry.qualities = probe.variants.map((v) => ({
            id: v.id,
            label: v.label,
            height: v.height,
            bandwidth: v.bandwidth
          }))
        }
        // 主播放列表的 BANDWIDTH 只是峰值码率，据此估算的体积仅供参考。
        const peakBitrate = probe.variants[0]?.bandwidth ?? 0
        entry.estimatedSize = entry.duration && peakBitrate ? Math.round((peakBitrate * entry.duration) / 8) : null
      } else {
        const manifest = await fetchManifest(entry.url, http, referer)
        entry.drm = manifest.drm
        const videos = manifest.tracks.filter((t) => t.role === 'video').sort(byQuality)
        const audios = manifest.tracks.filter((t) => t.role === 'audio').sort(byQuality)
        entry.qualities = (videos.length ? videos : audios).map((t: DashTrack) => ({
          id: t.id,
          label: qualityLabel(t.height, t.bandwidth),
          height: t.height,
          bandwidth: t.bandwidth
        }))
        entry.duration = manifest.duration
        entry.hasAudio = videos.length > 0 && audios.length > 0
        entry.ext = 'mp4'
        entry.segmentCount = (videos[0]?.segments.length ?? 0) + (audios[0]?.segments.length ?? 0)
        const bitrate = (videos[0]?.bandwidth ?? 0) + (audios[0]?.bandwidth ?? 0)
        entry.estimatedSize = manifest.duration && bitrate ? Math.round((bitrate * manifest.duration) / 8) : null
      }
    } catch (err) {
      entry.error = describeError(err)
      if (isRefused(err)) this.markStale(entry.id, STALE_MESSAGE)
      if (http.browserSession.isPersistent()) log.warn('videos', `解析播放列表失败 ${safeUrl(entry.url)}：${entry.error}`)
    } finally {
      entry.probing = false
      this.scheduleEmit(wcId)
    }
  }

  /* --------------------------------- 缩略图 ---------------------------------- */

  /** 给还没有缩略图的条目补图：先取封面，再尝试截取页面上的视频画面。 */
  sweepThumbs(wcId: number): void {
    const bucket = this.buckets.get(wcId)
    if (!bucket) return
    for (const entry of bucket.entries.values()) {
      if (entry.thumb || entry.thumbAttempts >= MAX_THUMB_ATTEMPTS) continue
      // 串行执行，避免同时抓取多张封面或连续截图。
      this.thumbChain = this.thumbChain.then(() => this.makeThumb(wcId, bucket, entry))
    }
  }

  private async makeThumb(wcId: number, bucket: Bucket, entry: VideoEntry): Promise<void> {
    if (this.buckets.get(wcId) !== bucket || !bucket.entries.has(entry.id) || entry.thumb || entry.thumbAttempts >= MAX_THUMB_ATTEMPTS) return
    entry.thumbAttempts++
    try {
      let thumb: string | null = null
      if (entry.posterUrl) thumb = await fetchPosterThumb(this.hooks.http(wcId), entry.posterUrl, bucket.pageUrl || null)
      if (!thumb && entry.fromElement) thumb = await this.hooks.captureThumb(wcId, entry)
      thumb = usableThumb(thumb)
      if (thumb) {
        entry.thumb = thumb
        this.scheduleEmit(wcId)
      }
    } catch {
      // 缩略图只是锦上添花，失败不影响功能。
    }
  }

  /* --------------------------------- 变更通知 -------------------------------- */

  private scheduleEmit(wcId: number): void {
    this.dirty.add(wcId)
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      const ids = [...this.dirty]
      this.dirty.clear()
      for (const id of ids) this.hooks.onChange(id)
    }, 150)
  }

  /** 立即推送挂起的变更。 */
  flush(): void {
    if (!this.emitTimer) return
    clearTimeout(this.emitTimer)
    this.emitTimer = null
    const ids = [...this.dirty]
    this.dirty.clear()
    for (const id of ids) this.hooks.onChange(id)
  }
}
