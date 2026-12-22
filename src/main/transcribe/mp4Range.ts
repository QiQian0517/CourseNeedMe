import { createFile, MP4BoxBuffer } from 'mp4box'
import { headerValue, readAll, type HttpService } from '../http'
import type { ByteSource, SourceInput } from './sources'

// 对普通 MP4 只读取文件头、索引以及选段里的 AAC 包。即使 moov 在文件尾也不必整段下载。
async function mp4Index(input: SourceInput, http: HttpService, signal: AbortSignal) {
  const boxes: { offset: number; data: Buffer }[] = []
  let size = Infinity
  async function read(start: number, end: number, abort: AbortSignal) {
    abort.throwIfAborted()
    const response = await http.open(input.url, {
      referer: input.pageUrl || null,
      headers: { Range: 'bytes=' + start + '-' + end },
      timeoutMs: 30000,
    })
    const match = headerValue(response.headers, 'content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i)
    if (
      response.status !== 206 ||
      !match ||
      Number(match[1]) !== start ||
      Number(match[2]) !== end ||
      !Number.isSafeInteger(+match[3]) ||
      Number(match[3]) <= end ||
      (size !== Infinity && size !== Number(match[3]))
    ) {
      response.body.on('error', () => {})
      response.request.abort()
      throw Error('不支持精确范围请求')
    }
    size = Number(match[3])
    const cancel = () => response.request.abort()
    abort.addEventListener('abort', cancel, { once: true })
    try {
      const data = await readAll(response, { maxBytes: end - start + 1, idleTimeoutMs: 20000 })
      if (data.length !== end - start + 1) throw Error('音频数据不完整')
      return data
    } finally {
      abort.removeEventListener('abort', cancel)
    }
  }
  let header: Buffer | undefined,
    index: Buffer | undefined,
    pos = 0
  let indexOffset = 0
  for (let i = 0; i < 24 && pos + 16 <= size; i++) {
    const bytes = await read(pos, pos + 15, signal)
    boxes.push({ offset: pos, data: bytes })
    const type = bytes.toString('ascii', 4, 8)
    const length = bytes.readUInt32BE(0) === 1 ? Number(bytes.readBigUInt64BE(8)) : bytes.readUInt32BE(0)
    if (!Number.isSafeInteger(length) || length < 8 || pos + length > size) return null
    if (pos === 0 && type !== 'ftyp') return null
    if (type === 'ftyp' && length <= 4096) header = await read(pos, pos + length - 1, signal)
    if (type === 'moov' && length <= 16 * 1024 * 1024) {
      indexOffset = pos
      index = await read(pos, pos + length - 1, signal)
      if (input.clipTrack !== 'video') break
    }
    if (index && type === 'mdat') break
    pos += length
  }
  if (!index || !header) return null
  const file = createFile(false)
  const bytes = Uint8Array.from(Buffer.concat([header, index]))
  file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes.buffer, 0))
  return { file, read, size, boxes, index, pos: indexOffset, header }
}

export async function mp4VideoWindow(
  input: SourceInput,
  http: HttpService,
  signal: AbortSignal,
  path: string,
  audio: boolean,
) {
  const data = await mp4Index(input, http, signal)
  if (!data || data.size > 1024 ** 3) return false
  const { file, read, size, boxes, index, pos, header } = data
  const info = file.getInfo()
  if (info.isFragmented || !info.videoTracks.length) return false
  const range = input.range!
  const spans: { start: number; end: number }[] = []
  for (const track of [info.videoTracks[0], ...(audio ? info.audioTracks.slice(0, 1) : [])]) {
    const edit = track.edits?.[0]?.media_time ?? 0
    if (!track.timescale || edit < 0 || (track.edits?.length ?? 0) > 1) return false
    const samples = file.getTrackSamplesInfo(track.id)
    const at = (cts: number) => (cts - edit) / track.timescale
    let first = -1,
      last = -1
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]
      if (s.is_sync && at(s.cts) <= range.start - 0.5) first = i
      if (at(s.cts) < range.end! + 1) last = i
    }
    if (last < 0) return false
    first = Math.max(0, first)
    let start = Infinity,
      end = 0
    for (let i = first; i <= Math.min(samples.length - 1, last + 8); i++) {
      const s = samples[i]
      start = Math.min(start, s.offset)
      end = Math.max(end, s.offset + s.size)
    }
    if (!(start >= 0 && end > start && end <= size)) return false
    spans.push({ start, end })
  }
  // Preserve original offsets for the local demuxer, fetching only the index,
  // a short probe prefix and the keyframe-aligned media window.
  const start = Math.min(...spans.map((s) => s.start)),
    end = Math.max(...spans.map((s) => s.end))
  if (end - start > 256 * 1024 ** 2) return false
  const fd = await (await import('node:fs/promises')).open(path, 'w', 0o600)
  try {
    await fd.truncate(size)
    for (const b of [...boxes, { offset: 0, data: header }, { offset: pos, data: index }])
      await fd.write(b.data, 0, b.data.length, b.offset)
    const fetchSpan = async (from: number, to: number) => {
      for (let i = from; i < to; i += 2 ** 21) {
        const bytes = await read(i, Math.min(i + 2 ** 21, to) - 1, signal)
        const result = await fd.write(bytes, 0, bytes.length, i)
        if (result.bytesWritten !== bytes.length) throw Error('片段写入失败')
      }
    }
    const prefix = Math.min(128 * 1024, size)
    await fetchSpan(0, prefix)
    await fetchSpan(Math.max(prefix, start), end)
    return true
  } finally {
    await fd.close()
  }
}

export async function mp4Range(
  input: SourceInput,
  http: HttpService,
  signal: AbortSignal,
): Promise<ByteSource | null> {
  const range = input.range!
  const data = await mp4Index(input, http, signal)
  if (!data) return null
  const { file, read, size } = data
  const track = file.getInfo().audioTracks[0]
  if (!track || track.codec !== 'mp4a.40.2' || !track.audio || !track.timescale || (track.edits?.length ?? 0) > 1)
    return null
  const hz = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350].indexOf(
    track.audio.sample_rate,
  )
  const channels = track.audio.channel_count
  const edit = track.edits?.[0]?.media_time ?? 0
  if (hz < 0 || channels < 1 || channels > 6 || edit < 0) return null
  const samples = file.getTrackSamplesInfo(track.id)
  if (!samples.length) return null
  const at = (cts: number) => (cts - edit) / track.timescale
  // 给 AAC 解码器留少量前导样本，随后在解码输出端精确裁剪。
  const selected = samples.filter(
    (s) => at(s.cts + s.duration) > range.start - 0.15 && at(s.cts) < (range.end ?? Infinity),
  )
  if (
    !selected.length ||
    selected.some(
      (s, i) =>
        s.size <= 0 ||
        s.size > 8184 ||
        s.offset < 0 ||
        s.offset + s.size > size ||
        (i && s.offset < selected[i - 1].offset + selected[i - 1].size),
    )
  )
    return null
  const startAt = at(selected[0].cts)
  let consumed = 0
  return {
    format: 'aac',
    duration: input.duration,
    range,
    startAt,
    total: selected.length,
    get consumed() {
      return consumed
    },
    async *open(abort) {
      for (let i = 0; i < selected.length;) {
        const from = selected[i].offset
        let last = i
        while (last + 1 < selected.length) {
          const cur = selected[last],
            next = selected[last + 1]
          if (next.offset + next.size - from > 1024 * 1024 || next.offset - cur.offset - cur.size > 128 * 1024)
            break
          last++
        }
        const data = await read(from, selected[last].offset + selected[last].size - 1, abort)
        const chunks: Buffer[] = []
        for (; i <= last; i++) {
          const sample = selected[i],
            length = sample.size + 7
          chunks.push(
            Buffer.from([
              0xff,
              0xf1,
              0x40 | (hz << 2) | (channels >> 2),
              ((channels & 3) << 6) | (length >> 11),
              (length >> 3) & 255,
              ((length & 7) << 5) | 31,
              0xfc,
            ]),
            data.subarray(sample.offset - from, sample.offset - from + sample.size),
          )
          consumed++
        }
        yield Buffer.concat(chunks)
      }
    },
  }
}
