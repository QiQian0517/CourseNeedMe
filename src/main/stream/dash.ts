import { HttpError, type HttpService } from '../http'
import type { SegmentRef, StreamPlan, StreamTrack } from './plan'
import { childNamed, childrenNamed, hasDescendant, parseXml, type XmlElement } from './xml'

export interface DashTrack {
  /** Representation 的 id，作为清晰度标识 */
  id: string
  role: 'video' | 'audio'
  bandwidth: number
  width: number | null
  height: number | null
  codecs: string | null
  mimeType: string | null
  lang: string | null
  init: SegmentRef[]
  segments: SegmentRef[]
}

export interface DashManifest {
  type: 'static' | 'dynamic'
  duration: number | null
  tracks: DashTrack[]
  drm: boolean
}

const MANIFEST_LIMIT = 16 * 1024 * 1024
/** 防止畸形清单把分片数撑爆内存。 */
const MAX_SEGMENTS = 100000

/* --------------------------------- 工具函数 --------------------------------- */

function num(value: string | null | undefined): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** ISO 8601 时长：PT1H2M3.5S。 */
function parseDuration(value: string | null | undefined): number | null {
  if (!value) return null
  const m =
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value.trim()
    )
  if (!m) return null
  const n = (i: number): number => Number(m[i]) || 0
  return n(1) * 365.25 * 86400 + n(2) * 30 * 86400 + n(3) * 86400 + n(4) * 3600 + n(5) * 60 + n(6)
}

function resolve(base: string, rel: string): string {
  try {
    return new URL(rel, base).href
  } catch {
    return rel
  }
}

/** 展开 $RepresentationID$、$Bandwidth$、$Number%05d$、$Time$ 这类模板标识符。 */
function substitute(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\$([A-Za-z]+)(%0\d+d)?\$/g, (_whole, name: string, format?: string) => {
    const value = vars[name]
    if (value === undefined) return ''
    if (format && typeof value === 'number') return String(value).padStart(Number(format.slice(2, -1)), '0')
    return String(value)
  })
}

function detectRole(
  set: XmlElement,
  rep: XmlElement,
  templateAttrs: Record<string, string>
): 'video' | 'audio' | null {
  const declared = rep.attrs.contentType ?? set.attrs.contentType
  if (declared === 'video' || declared === 'audio') return declared
  const mime = rep.attrs.mimeType ?? templateAttrs.mimeType ?? set.attrs.mimeType ?? ''
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime) return null
  const codecs = rep.attrs.codecs ?? set.attrs.codecs ?? ''
  if (/^(avc|hev|hvc|vvc|av01|vp0?9|dvh|dva)/i.test(codecs)) return 'video'
  if (/^(mp4a|opus|vorbis|ac-3|ec-3|dts|flac)/i.test(codecs)) return 'audio'
  return null
}

function buildSegments(
  baseUrl: string,
  hasBaseUrl: boolean,
  templateAttrs: Record<string, string>,
  timeline: XmlElement | null,
  list: XmlElement | undefined,
  rep: XmlElement,
  periodDuration: number | null
): { init: SegmentRef[]; segments: SegmentRef[] } {
  if (templateAttrs.media) {
    const timescale = num(templateAttrs.timescale) ?? 1
    const startNumber = num(templateAttrs.startNumber) ?? 1
    const baseVars = { RepresentationID: rep.attrs.id ?? '', Bandwidth: num(rep.attrs.bandwidth) ?? 0 }
    const init: SegmentRef[] = templateAttrs.initialization
      ? [{ url: resolve(baseUrl, substitute(templateAttrs.initialization, baseVars)) }]
      : []

    const lengths:number[]=[]
    const numbers: number[] = []
    const times: number[] = []
    if (timeline) {
      const sEntries = childrenNamed(timeline, 'S')
      let time = num(sEntries[0]?.attrs.t) ?? 0
      for (const s of sEntries) {
        const duration = num(s.attrs.d)
        if (!duration || duration <= 0) continue
        let repeat = num(s.attrs.r) ?? 0
        // r 为负表示一直重复到 Period 结束。
        if (repeat < 0) {
          repeat = periodDuration != null ? Math.max(0, Math.ceil((periodDuration * timescale - time) / duration) - 1) : 0
        }
        for (let k = 0; k <= repeat; k++) {
          lengths.push(duration/timescale)
          times.push(time)
          numbers.push(startNumber + numbers.length)
          time += duration
        }
      }
    } else {
      const segmentDuration = num(templateAttrs.duration)
      if (!segmentDuration || segmentDuration <= 0 || periodDuration == null) {
        throw new HttpError('无法确定 DASH 分片数量', 'ERR_UNSUPPORTED')
      }
      const count = Math.max(1, Math.ceil((periodDuration * timescale) / segmentDuration))
      for (let i = 0; i < count; i++) {
        numbers.push(startNumber + i)
        lengths.push(segmentDuration/timescale)
        times.push(0)
      }
    }
    if (numbers.length > MAX_SEGMENTS) throw new HttpError('分片数量异常', 'ERR_UNSUPPORTED')
    const segments = numbers.map((n, i) => ({
      seconds:lengths[i],
      url: resolve(baseUrl, substitute(templateAttrs.media, { ...baseVars, Number: n, Time: times[i], SubNumber: 1 }))
    }))
    return { init, segments }
  }

  if (list) {
    const initEl = childNamed(list, 'Initialization')
    const init: SegmentRef[] = initEl
      ? [{ url: resolve(baseUrl, initEl.attrs.sourceURL ?? ''), range: initEl.attrs.range || undefined }]
      : []
    const segments = childrenNamed(list, 'SegmentURL').map((s) => ({
      seconds:(num(list.attrs.duration)??0)/(num(list.attrs.timescale)??1),
      url: resolve(baseUrl, s.attrs.media ?? ''),
      range: s.attrs.mediaRange || undefined
    }))
    return { init, segments }
  }

  // 没有 SegmentTemplate / SegmentList 时，BaseURL 指向的就是一个完整的单文件。
  if (hasBaseUrl) return { init: [], segments: [{ url: baseUrl }] }
  throw new HttpError('不支持的 DASH 分段方式', 'ERR_UNSUPPORTED')
}

function buildTrack(ctx: {
  set: XmlElement
  rep: XmlElement
  baseUrl: string
  hasBaseUrl: boolean
  periodTemplate?: XmlElement
  setTemplate?: XmlElement
  setList?: XmlElement
  periodDuration: number | null
}): DashTrack {
  const { set, rep } = ctx
  const chain = [ctx.periodTemplate, ctx.setTemplate, childNamed(rep, 'SegmentTemplate')].filter(
    (t): t is XmlElement => !!t
  )
  // 属性自上而下继承，越靠近 Representation 的优先级越高。
  const templateAttrs = Object.assign({}, ...chain.map((t) => t.attrs))
  const timeline =
    [...chain]
      .reverse()
      .map((t) => childNamed(t, 'SegmentTimeline'))
      .find((t): t is XmlElement => !!t) ?? null

  const role = detectRole(set, rep, templateAttrs)
  if (!role) throw new HttpError('未知的媒体类型', 'ERR_UNSUPPORTED')
  const { init, segments } = buildSegments(
    ctx.baseUrl,
    ctx.hasBaseUrl,
    templateAttrs,
    timeline,
    childNamed(rep, 'SegmentList') ?? ctx.setList,
    rep,
    ctx.periodDuration
  )
  if (!segments.length) throw new HttpError('没有可下载的分片', 'ERR_NO_SEGMENTS')

  const bandwidth = num(rep.attrs.bandwidth) ?? 0
  return {
    id: rep.attrs.id || String(bandwidth),
    role,
    bandwidth,
    width: num(rep.attrs.width),
    height: num(rep.attrs.height),
    codecs: rep.attrs.codecs ?? set.attrs.codecs ?? null,
    mimeType: rep.attrs.mimeType ?? templateAttrs.mimeType ?? set.attrs.mimeType ?? null,
    lang: set.attrs.lang ?? null,
    init,
    segments
  }
}

/* ---------------------------------- 解析 ----------------------------------- */

export function parseMpd(xml: string, mpdUrl: string): DashManifest {
  const mpd = childNamed(parseXml(xml), 'MPD')
  if (!mpd) throw new HttpError('该地址不是有效的 DASH 清单', 'ERR_NOT_MPD')

  const type = (mpd.attrs.type ?? 'static').toLowerCase() === 'dynamic' ? 'dynamic' : 'static'
  const totalDuration = parseDuration(mpd.attrs.mediaPresentationDuration)
  const mpdBaseEl = childNamed(mpd, 'BaseURL')

  // 多 Period 的点播流很少见，这里只处理第一个 Period。
  const period = childrenNamed(mpd, 'Period')[0]
  if (!period) throw new HttpError('DASH 清单中没有 Period', 'ERR_NOT_MPD')

  const periodStart = parseDuration(period.attrs.start) ?? 0
  const periodDuration =
    parseDuration(period.attrs.duration) ??
    (totalDuration != null ? Math.max(0, totalDuration - periodStart) : null)
  const periodBaseEl = childNamed(period, 'BaseURL')
  const periodBase = resolve(resolve(mpdUrl, mpdBaseEl?.text.trim() ?? ''), periodBaseEl?.text.trim() ?? '')
  const hasPeriodBase = !!mpdBaseEl || !!periodBaseEl
  const periodTemplate = childNamed(period, 'SegmentTemplate')

  const tracks: DashTrack[] = []
  let drm = false
  for (const set of childrenNamed(period, 'AdaptationSet')) {
    const setBaseEl = childNamed(set, 'BaseURL')
    const setBase = resolve(periodBase, setBaseEl?.text.trim() ?? '')
    const hasSetBase = hasPeriodBase || !!setBaseEl
    if (hasDescendant(set, 'ContentProtection')) drm = true

    for (const rep of childrenNamed(set, 'Representation')) {
      const repBaseEl = childNamed(rep, 'BaseURL')
      try {
        tracks.push(
          buildTrack({
            set,
            rep,
            baseUrl: resolve(setBase, repBaseEl?.text.trim() ?? ''),
            hasBaseUrl: hasSetBase || !!repBaseEl,
            periodTemplate,
            setTemplate: childNamed(set, 'SegmentTemplate'),
            setList: childNamed(set, 'SegmentList'),
            periodDuration
          })
        )
      } catch {
        // 无法枚举分片的 Representation 不提供下载。
      }
    }
  }
  return {
    type,
    duration: periodDuration,
    tracks,
    drm
  }
}

function sameResource(a: DashTrack, b: DashTrack): boolean {
  return (
    a.segments.length === b.segments.length &&
    a.segments.every((s, i) => s.url === b.segments[i].url && s.range === b.segments[i].range)
  )
}

function extFor(track: DashTrack): string {
  const mime = track.mimeType ?? ''
  if (track.role === 'video') return mime === 'video/webm' ? 'webm' : 'mp4'
  return mime === 'audio/webm' ? 'webm' : 'm4a'
}

/* --------------------------------- 探测与排期 -------------------------------- */

export async function fetchManifest(
  url: string,
  http: HttpService,
  referer: string | null
): Promise<DashManifest> {
  const res = await http.getText(url, { referer, timeoutMs: 20000, maxBytes: MANIFEST_LIMIT })
  const manifest = parseMpd(res.text, res.url)
  if (manifest.type === 'dynamic') throw new HttpError('暂不支持直播中的 DASH 流（dynamic MPD）', 'ERR_LIVE')
  return manifest
}

export function planDash(manifest: DashManifest, qualityId: string | null | undefined): StreamPlan {
  const videos = manifest.tracks.filter((t) => t.role === 'video')
  const audios = manifest.tracks.filter((t) => t.role === 'audio')
  const video = videos.find((t) => t.id === qualityId) ?? videos[0] ?? null
  const audio = audios.find((t) => t.id === qualityId) ?? audios[0] ?? null
  if (!video && !audio) throw new HttpError('清单中没有可下载的音视频轨道', 'ERR_NO_TRACKS')

  const tracks: StreamTrack[] = []
  if (video) tracks.push({ role: 'video', ext: extFor(video), init: video.init, segments: video.segments })
  // 音视频指向同一份单文件时它本身就是复用的，无需再下一份。
  if (audio && !(video && sameResource(video, audio))) {
    tracks.push({ role: 'audio', ext: extFor(audio), init: audio.init, segments: audio.segments })
  }
  return { tracks, duration: manifest.duration }
}
