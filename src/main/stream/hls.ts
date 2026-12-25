import { createHash } from 'node:crypto'
import { qualityLabel } from '../../shared/media'
import { HttpError, type HttpService } from '../http'
import type { SegmentRef, StreamPlan, StreamTrack } from './plan'

export interface HlsVariant {
  id: string
  url: string
  bandwidth: number
  width: number | null
  height: number | null
  codecs: string | null
  /** 分离式音频所在的 EXT-X-MEDIA 分组 */
  audioGroup: string | null
  label: string
}

export interface HlsRendition {
  type: string
  groupId: string
  name: string
  language: string | null
  isDefault: boolean
  url: string | null
}

export type HlsEncryption = 'none' | 'aes-128' | 'unsupported'

export interface HlsMediaPlaylist {
  url: string
  segments: SegmentRef[]
  init: SegmentRef[]
  totalDuration: number
  live: boolean
  /** 分片为 fMP4（带 EXT-X-MAP），否则为 MPEG-TS */
  fmp4: boolean
  encryption: HlsEncryption
  drm: boolean
}

export interface ParsedM3u8 {
  isMaster: boolean
  variants: HlsVariant[]
  renditions: HlsRendition[]
  media: HlsMediaPlaylist
}

export interface HlsProbe {
  url: string
  master: boolean
  variants: HlsVariant[]
  media: HlsMediaPlaylist
  audio: HlsMediaPlaylist | null
}

const MANIFEST_LIMIT = 16 * 1024 * 1024

/* --------------------------------- 工具函数 --------------------------------- */

export function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Z0-9-]+)=("(?:[^"]*)"|[^,]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(src))) {
    out[match[1]] = match[2].replace(/^"|"$/g, '')
  }
  return out
}

function num(value: string | undefined): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function resolve(base: string, rel: string): string {
  try {
    return new URL(rel, base).href
  } catch {
    return rel
  }
}

function shortHash(value: string): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 10)
}

/** EXT-X-KEY 的 IV 是不带前导零的十六进制，需左补齐到 128 位。 */
function hexToIv(value: string): Buffer {
  const hex = value.replace(/^0x/i, '').padStart(32, '0').slice(-32)
  return Buffer.from(hex, 'hex')
}

/** 没有显式 IV 时，按 RFC 8216 §5.2 用分片的媒体序号作为 IV。 */
function sequenceIv(sequence: number): Buffer {
  const iv = Buffer.alloc(16)
  iv.writeBigUInt64BE(BigInt(Math.max(0, sequence)), 8)
  return iv
}

function parseKey(
  attrs: Record<string, string>,
  base: string
): { encryption: HlsEncryption; drm: boolean; ref: { keyUrl: string; keyIv: Buffer | null } | null } {
  const method = (attrs.METHOD ?? 'NONE').toUpperCase()
  if (method === 'NONE') return { encryption: 'none', drm: false, ref: null }
  if (method === 'AES-128') {
    const format = (attrs.KEYFORMAT ?? 'identity').toLowerCase()
    const uri = attrs.URI
    if (format === 'identity' && uri && !/^skd:/i.test(uri)) {
      return {
        encryption: 'aes-128',
        drm: false,
        ref: { keyUrl: resolve(base, uri), keyIv: attrs.IV ? hexToIv(attrs.IV) : null }
      }
    }
  }
  // SAMPLE-AES、FairPlay（skd:）以及带 DRM 的 keyformat 都无法离线解密。
  return { encryption: 'unsupported', drm: true, ref: null }
}

export function sortVariants(list: HlsVariant[]): HlsVariant[] {
  return [...list].sort((a, b) => (b.height ?? -1) - (a.height ?? -1) || b.bandwidth - a.bandwidth)
}

/* ---------------------------------- 解析 ----------------------------------- */

export function parseM3u8(text: string, playlistUrl: string): ParsedM3u8 {
  if (!text.includes('#EXTM3U')) {
    throw new HttpError('该地址不是有效的 HLS 播放列表', 'ERR_NOT_PLAYLIST')
  }

  const media: HlsMediaPlaylist = {
    url: playlistUrl,
    segments: [],
    init: [],
    totalDuration: 0,
    live: true,
    fmp4: false,
    encryption: 'none',
    drm: false
  }
  const variants: HlsVariant[] = []
  const renditions: HlsRendition[] = []

  let pendingVariant: Omit<HlsVariant, 'url' | 'id'> | null = null
  let sequence = 0
  let keyRef: { keyUrl: string; keyIv: Buffer | null } | null = null
  let hasExplicitIv = false
  let initRef: SegmentRef | null = null
  let pendingDuration = 0
  let pendingRange: { length: number; offset: number | null } | null = null
  let previousUrl: string | null = null
  let previousRangeEnd: number | null = null

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue

    if (line.startsWith('#')) {
      const tag = line.slice(1)
      const colon = tag.indexOf(':')
      const name = colon === -1 ? tag : tag.slice(0, colon)
      const body = colon === -1 ? '' : tag.slice(colon + 1)

      switch (name) {
        case 'EXT-X-STREAM-INF': {
          const attrs = parseAttrs(body)
          const [w, h] = (attrs.RESOLUTION ?? '').split('x').map(Number)
          pendingVariant = {
            bandwidth: num(attrs['AVERAGE-BANDWIDTH']) ?? num(attrs.BANDWIDTH) ?? 0,
            width: w > 0 ? w : null,
            height: h > 0 ? h : null,
            codecs: attrs.CODECS ?? null,
            audioGroup: attrs.AUDIO ?? null,
            label: ''
          }
          break
        }
        case 'EXT-X-MEDIA': {
          const attrs = parseAttrs(body)
          renditions.push({
            type: (attrs.TYPE ?? '').toUpperCase(),
            groupId: attrs['GROUP-ID'] ?? '',
            name: attrs.NAME ?? '',
            language: attrs.LANGUAGE ?? null,
            isDefault: attrs.DEFAULT === 'YES',
            url: attrs.URI ? resolve(playlistUrl, attrs.URI) : null
          })
          break
        }
        case 'EXT-X-PLAYLIST-TYPE':
          if (body.trim().toUpperCase() !== 'EVENT') media.live = false
          break
        case 'EXT-X-ENDLIST':
          media.live = false
          break
        case 'EXT-X-MEDIA-SEQUENCE':
          sequence = num(body.trim()) ?? 0
          break
        case 'EXT-X-KEY': {
          const key = parseKey(parseAttrs(body), playlistUrl)
          if (key.encryption !== 'none') media.encryption = key.encryption
          if (key.drm) media.drm = true
          keyRef = key.ref
          hasExplicitIv = !!key.ref?.keyIv
          break
        }
        case 'EXT-X-MAP': {
          const attrs = parseAttrs(body)
          const range = attrs.BYTERANGE ? /^(\d+)(?:@(\d+))?$/.exec(attrs.BYTERANGE) : null
          initRef = {
            url: resolve(playlistUrl, attrs.URI ?? ''),
            range: range ? `bytes=${range[2] ?? 0}-${Number(range[1]) + Number(range[2] ?? 0) - 1}` : undefined
          }
          media.fmp4 = true
          break
        }
        case 'EXTINF': {
          const duration = Number.parseFloat(body.split(',')[0])
          pendingDuration = Number.isFinite(duration) ? duration : 0
          break
        }
        case 'EXT-X-BYTERANGE': {
          const m = /^(\d+)(?:@(\d+))?$/.exec(body.trim())
          pendingRange = m ? { length: Number(m[1]), offset: m[2] != null ? Number(m[2]) : null } : null
          break
        }
        default:
          break
      }
      continue
    }

    const url = resolve(playlistUrl, line)

    if (pendingVariant) {
      variants.push({
        ...pendingVariant,
        url,
        id: shortHash(url),
        label: qualityLabel(pendingVariant.height, pendingVariant.bandwidth)
      })
      pendingVariant = null
      continue
    }

    const ref: SegmentRef = { url }
    if (pendingRange) {
      // 省略 offset 时，范围紧接同一资源上一个字节范围的末尾。
      const offset: number =
        pendingRange.offset ?? (previousUrl === url && previousRangeEnd != null ? previousRangeEnd + 1 : 0)
      ref.range = `bytes=${offset}-${offset + pendingRange.length - 1}`
      previousRangeEnd = offset + pendingRange.length - 1
    } else {
      previousRangeEnd = null
    }
    previousUrl = url
    if (keyRef) {
      ref.keyUrl = keyRef.keyUrl
      ref.keyIv = hasExplicitIv ? keyRef.keyIv : sequenceIv(sequence + media.segments.length)
    }
    if(pendingDuration>0)ref.seconds=pendingDuration
    media.segments.push(ref)
    media.totalDuration += pendingDuration
    pendingDuration = 0
    pendingRange = null
  }

  media.init = initRef ? [initRef] : []
  return { isMaster: variants.length > 0, variants, renditions, media }
}

function pickAudioUrl(renditions: HlsRendition[], group: string | null): string | null {
  if (!group) return null
  const candidates = renditions.filter((r) => r.type === 'AUDIO' && r.groupId === group && r.url)
  return (candidates.find((r) => r.isDefault) ?? candidates[0])?.url ?? null
}

async function loadMedia(url: string, http: HttpService, referer: string | null): Promise<HlsMediaPlaylist> {
  const res = await http.getText(url, { referer, timeoutMs: 20000, maxBytes: MANIFEST_LIMIT })
  const parsed = parseM3u8(res.text, res.url)
  if (parsed.isMaster) throw new HttpError('不支持嵌套的主播放列表', 'ERR_NESTED_MASTER')
  if (!parsed.media.segments.length) throw new HttpError('播放列表中没有可下载的分片', 'ERR_NO_SEGMENTS')
  return parsed.media
}

/* --------------------------------- 探测与排期 -------------------------------- */

/** 读取播放列表，取最高画质变体对应的媒体列表用于展示元信息。 */
export async function probeHls(
  url: string,
  http: HttpService,
  referer: string | null,
  options: { audioOnly?: boolean } = {}
): Promise<HlsProbe> {
  const res = await http.getText(url, { referer, timeoutMs: 20000, maxBytes: MANIFEST_LIMIT })
  const parsed = parseM3u8(res.text, res.url)
  if (!parsed.isMaster) {
    if (!parsed.media.segments.length) throw new HttpError('播放列表中没有可下载的分片', 'ERR_NO_SEGMENTS')
    return { url: res.url, master: false, variants: [], media: parsed.media, audio: null }
  }

  const variants = sortVariants(parsed.variants)
  if (!variants.length) throw new HttpError('播放列表中没有可用的清晰度', 'ERR_NO_SEGMENTS')
  const chosen = options.audioOnly ? variants[variants.length - 1] : variants[0]
  const media = await loadMedia(chosen.url, http, referer)
  const audioUrl = pickAudioUrl(parsed.renditions, chosen.audioGroup)
  // 音轨列表拿不到不影响主流程，合并时再按需重试。
  const audio = audioUrl ? await loadMedia(audioUrl, http, referer).catch(() => null) : null
  return { url: res.url, master: true, variants, media, audio }
}

/** 真正下载前重新读取播放列表（分片地址常带时效签名），并生成下载计划。 */
export async function buildHlsPlan(
  url: string,
  http: HttpService,
  referer: string | null,
  qualityId: string | null | undefined
): Promise<StreamPlan> {
  const res = await http.getText(url, { referer, timeoutMs: 20000, maxBytes: MANIFEST_LIMIT })
  const parsed = parseM3u8(res.text, res.url)
  let media: HlsMediaPlaylist
  let audio: HlsMediaPlaylist | null = null

  if (parsed.isMaster) {
    const variants = sortVariants(parsed.variants)
    const chosen = variants.find((v) => v.id === qualityId) ?? variants[0]
    if (!chosen) throw new HttpError('播放列表中没有可用的清晰度', 'ERR_NO_SEGMENTS')
    media = await loadMedia(chosen.url, http, referer)
    const audioUrl = pickAudioUrl(parsed.renditions, chosen.audioGroup)
    audio = audioUrl ? await loadMedia(audioUrl, http, referer) : null
  } else {
    media = await loadMedia(url, http, referer)
  }

  if (media.encryption === 'unsupported') {
    throw new HttpError(media.drm ? '该视频受 DRM 保护，无法下载' : '不支持 SAMPLE-AES 加密的 HLS 流', 'ERR_DRM')
  }

  const tracks: StreamTrack[] = [{ role: 'video', ext: media.fmp4 ? 'mp4' : 'ts', init: media.init, segments: media.segments }]
  if (audio?.segments.length) {
    tracks.push({ role: 'audio', ext: audio.fmp4 ? 'm4a' : 'ts', init: audio.init, segments: audio.segments })
  }
  return { tracks, duration: media.totalDuration }
}
