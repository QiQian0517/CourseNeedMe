/**
 * 转写结果的两种导出格式：带时间戳的纯文本，和字幕文件（SRT）。
 */
import type { TranscribeSegment } from '../../shared/types'

const pad = (n: number): string => String(n).padStart(2, '0')

/** 分:秒。 */
function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${pad(Math.floor(whole / 60) % 100)}:${pad(whole % 60)}`
}

/** 时:分:秒,毫秒（SRT 用的时间格式）。 */
function stamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000))
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`
}

/** 每段一行，行首是这段开始的时间。 */
export function toText(segments: TranscribeSegment[]): string {
  return segments.map((segment) => `[${clock(segment.start)}] ${segment.text}`).join('\n')
}

/** 一条字幕最多放多少个字；再长就在逗号处拆开。 */
const CUE_CHARS = 42

/** 把一段较长的文字拆成适合做字幕的几条：先按句子，太长的句子再在逗号处拆。 */
export function splitCues(text: string): string[] {
  const cues: string[] = []
  let current = ''
  const flush = (): void => {
    const piece = current.trim()
    if (piece) cues.push(piece)
    current = ''
  }
  for (const sentence of text.split(/(?<=[。！？!?；;])|\r?\n/)) {
    for (const clause of sentence.split(/(?<=[，,、：:])|\r?\n/)) {
      if (current && current.length + clause.length > CUE_CHARS) flush()
      // 一小句本身就超长（没有标点的长串）：按字数硬切。
      for (let at = 0; at < clause.length; at += CUE_CHARS) {
        const piece = clause.slice(at, at + CUE_CHARS)
        if (current && current.length + piece.length > CUE_CHARS) flush()
        current += piece
      }
    }
  }
  flush()
  return cues
}

/**
 * 字幕文件：一段识别结果往往有十几二十秒、好几句话，按标点拆成几条，
 * 时间按字的多少分摊。
 */
export function toSrt(segments: TranscribeSegment[]): string {
  const lines: string[] = []
  let index = 1
  for (const segment of segments) {
    const cues = splitCues(segment.text)
    const totalChars = cues.reduce((n, cue) => n + cue.length, 0) || 1
    let at = segment.start
    for (const cue of cues) {
      const end = at + ((segment.end - segment.start) * cue.length) / totalChars
      lines.push(`${index++}`, `${stamp(at)} --> ${stamp(Math.max(end, at + 0.5))}`, cue, '')
      at = end
    }
  }
  return lines.join('\n')
}
