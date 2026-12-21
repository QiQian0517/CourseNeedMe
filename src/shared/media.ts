/** 三端共用的纯函数：媒体识别、文件名处理、格式化。 */
import type { VideoKind } from './types'

/* --------------------------------- 媒体识别 --------------------------------- */

const STREAM_KIND: Record<string, VideoKind> = { m3u8: 'hls', mpd: 'dash' }

/** 仅凭扩展名即可判定为视频文件的类型（.ts 歧义太大，不在此列）。 */
export const VIDEO_FILE_EXTS = new Set([
  'mp4',
  'm4v',
  'webm',
  'ogv',
  'mov',
  'mkv',
  'flv',
  'avi',
  '3gp',
  'mpg',
  'mpeg',
  'wmv',
  'rmvb'
])

const EXT_BY_MIME: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-flv': 'flv',
  'video/x-msvideo': 'avi',
  'video/3gpp': '3gp',
  'video/ogg': 'ogv',
  'video/mpeg': 'mpg'
}

const HLS_MIME = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl'
])

/** 这些 MIME 类型不携带信息，此时只能回退到看扩展名。 */
const GENERIC_MIME = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/octetstream',
  'application/download',
  'application/force-download',
  'text/plain'
])

/** 取 URL 路径部分的扩展名（小写），没有或不像扩展名时返回空串。 */
export function extOf(url: string): string {
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    path = url.split(/[?#]/)[0] ?? ''
  }
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  const ext = base.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : ''
}

/** 仅凭 URL 判断：只有扩展名明确时才算命中。 */
export function kindFromUrl(url: string): { kind: VideoKind; ext: string } | null {
  const ext = extOf(url)
  if (!ext) return null
  if (STREAM_KIND[ext]) return { kind: STREAM_KIND[ext], ext }
  if (ext === 'm4s') return { kind: 'segment', ext }
  if (VIDEO_FILE_EXTS.has(ext)) return { kind: 'file', ext }
  return null
}

/** 页面上明确是视频的 URL（<video> 的 src 等），扩展名未知时按普通文件处理。 */
export function kindFromElement(url: string): { kind: VideoKind; ext: string } {
  const ext = extOf(url)
  if (STREAM_KIND[ext]) return { kind: STREAM_KIND[ext], ext }
  if (ext === 'm4s') return { kind: 'segment', ext }
  return { kind: 'file', ext: ext || 'mp4' }
}

/** 根据网络响应的 Content-Type 与 URL 扩展名判断媒体类型；不是视频则返回 null。 */
export function classifyNetwork(
  url: string,
  contentType: string | undefined
): { kind: VideoKind; ext: string } | null {
  const ext = extOf(url)
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase()

  if (ext === 'm3u8' || HLS_MIME.has(ct)) return { kind: 'hls', ext: 'm3u8' }
  if (ext === 'mpd' || ct === 'application/dash+xml') return { kind: 'dash', ext: 'mpd' }
  if (ext === 'm4s' || ct === 'video/iso.segment') return { kind: 'segment', ext: 'm4s' }

  if (ct.startsWith('video/')) {
    // MPEG-TS 基本只作为 HLS 分片出现，对应的 m3u8 会被单独识别，这里不逐个列出。
    if (ct === 'video/mp2t') return null
    if (VIDEO_FILE_EXTS.has(ext)) return { kind: 'file', ext }
    return { kind: 'file', ext: EXT_BY_MIME[ct] ?? (ext || 'mp4') }
  }

  if (VIDEO_FILE_EXTS.has(ext) && GENERIC_MIME.has(ct)) return { kind: 'file', ext }
  return null
}

export const KIND_LABEL: Record<VideoKind, string> = {
  file: '视频文件',
  hls: 'HLS 流',
  dash: 'DASH 流',
  segment: '媒体分片'
}

/** 清晰度标签："1080p · 3.2 Mbps"。 */
export function qualityLabel(height: number | null | undefined, bandwidth: number | null | undefined): string {
  const parts: string[] = []
  if (height) parts.push(`${height}p`)
  if (bandwidth) {
    parts.push(bandwidth >= 1e6 ? `${(bandwidth / 1e6).toFixed(1)} Mbps` : `${Math.round(bandwidth / 1e3)} kbps`)
  }
  return parts.join(' · ') || '默认'
}

/* --------------------------------- 文件名 ---------------------------------- */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
export const FILE_NAME_MAX = 120

/**
 * 把任意标题变成 Windows / macOS / Linux 都能用的文件名（不含扩展名）。
 * 非法字符替换为空格；返回空串表示没有可用内容。
 */
export function sanitizeFileName(raw: string, maxLength = FILE_NAME_MAX): string {
  let name = (raw ?? '')
    .normalize('NFC')
    // 控制字符与 Windows 不允许的字符 \ / : * ? " < > |
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`
  // 不要把代理对从中间截断
  if (name.length > maxLength) {
    const chars = Array.from(name)
    name = chars.slice(0, maxLength).join('').replace(/[. ]+$/, '')
  }
  return name
}

/** 取 URL 路径最后一段去掉扩展名后的部分。 */
export function urlStem(url: string): string {
  let path: string
  try {
    path = decodeURIComponent(new URL(url).pathname)
  } catch {
    path = url.split(/[?#]/)[0] ?? ''
  }
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname || ''
  } catch {
    return ''
  }
}

/* --------------------------------- 格式化 ---------------------------------- */

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  do {
    value /= 1024
    unit++
  } while (value >= 1024 && unit < units.length - 1)
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : digits)} ${units[unit]}`
}

/** 73 → "1:13"，3725 → "1:02:05"。 */
export function formatClock(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
}

/** 剩余时间：90 → "1 分 30 秒"。 */
export function formatEta(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return ''
  if (seconds < 1) return ''
  if (seconds < 60) return `${Math.ceil(seconds)} 秒`
  const m = Math.floor(seconds / 60)
  if (m < 60) return `${m} 分 ${Math.round(seconds % 60)} 秒`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

export function formatSpeed(bytesPerSec: number | null | undefined): string {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return ''
  return `${formatBytes(bytesPerSec)}/s`
}
