import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs, createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { spawn } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import type { HttpService } from '../http'
import { createSource, mediaPlan, type SourceInput } from '../transcribe/sources'
import { mp4VideoWindow } from '../transcribe/mp4Range'
import { locateDecoder } from '../downloads/ffmpeg'

const ttl = 15 * 60 * 1000
const mime = { mp4: 'video/mp4', m4a: 'audio/mp4', wav: 'audio/wav', mp3: 'audio/mpeg' }
type Options = {
  tab: number
  start: number
  end: number
  format: keyof typeof mime
  audio?: boolean
  fps?: number
  height?: number
  width?: number
  audioBitrate?: number
  bitrate: number
  maxBytes: number
}
type Job = {
  id: string
  args: Options
  dir: string
  file: string
  state: 'reading' | 'encoding' | 'ready' | 'cancelled' | 'failed'
  progress: number
  bytes?: number
  error?: string
  expiresAt: number
  controller: AbortController
  strategy: string
  audioBitrate?: number
  timer?: NodeJS.Timeout
  duration?: number
  bitrate?: number
}
class ClipError extends Error {}
const fail = (message: string): never => {
  throw new ClipError(message)
}
const remove = (path: string) => fs.rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})

// Encode from a local mono PCM stream in a separate worker. The packaged LGPL
// FFmpeg need not include an external MP3 encoder.
async function mp3(input: string, output: string, kbps: number, signal: AbortSignal) {
  const lib = await fs.readFile(require.resolve('@breezystack/lamejs'), 'utf8')
  signal.throwIfAborted()
  const worker = new Worker(
    lib +
      `
 const {parentPort,workerData:d}=require('node:worker_threads'),fs=require('node:fs')
 const enc=new lamejs.Mp3Encoder(1,44100,d.kbps)
 const fd=fs.openSync(d.input,'r'),out=fs.openSync(d.output,'w',0o600),buf=Buffer.alloc(2304)
 let n
 while((n=fs.readSync(fd,buf,0,buf.length,null))>0){
   const chunk=enc.encodeBuffer(new Int16Array(buf.buffer,buf.byteOffset,n/2))
   if(chunk.length)fs.writeSync(out,chunk)
 }
 fs.writeSync(out,enc.flush())
 fs.closeSync(fd);fs.closeSync(out);parentPort.postMessage(true)
 `,
    { eval: true, workerData: { input, output, kbps } },
  )
  const cancel = () => {
    void worker.terminate()
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      worker.once('message', () => resolve())
      worker.once('error', reject)
      worker.once('exit', () => reject(Error('MP3')))
    })
  } finally {
    signal.removeEventListener('abort', cancel)
    await worker.terminate()
  }
}

async function prepare(j: Job, input: SourceInput, http: HttpService) {
  const a = j.args,
    signal = j.controller.signal,
    video = a.format === 'mp4'
  const main = join(j.dir, 'input0')
  const sources: { path: string; seek: number; indexed: boolean }[] = []
  input = { ...input, range: { start: a.start, end: a.end }, clipTrack: video ? 'video' : 'audio' }
  if (video && input.kind === 'file') {
    const ok = await mp4VideoWindow(input, http, signal, main, !!a.audio).catch(() => false)
    signal.throwIfAborted()
    if (ok) {
      j.strategy = 'mp4-range'
      return [{ path: main, seek: a.start, indexed: true }]
    }
  }
  if (input.kind === 'hls' || input.kind === 'dash') input.clipPlan = await mediaPlan(input, http)
  const split =
    video &&
    a.audio &&
    input.clipPlan?.tracks.some((t) => t.role === 'audio') &&
    input.clipPlan.tracks.some((t) => t.role === 'video')
  let received = 0
  for (let i = 0; i < (split ? 2 : 1); i++) {
    signal.throwIfAborted()
    const source = await createSource(i ? { ...input, clipTrack: 'audio' } : input, http, signal)
    const path = join(j.dir, 'input' + i)
    const indexed = !input.clipPlan && source.format !== 'aac'
    if (!i)
      j.strategy = input.clipPlan
        ? source.bounds
          ? 'segments'
          : 'stream-fallback'
        : indexed
          ? 'file-fallback'
          : 'aac-range'
    async function* limited() {
      for await (const data of source.open(signal)) {
        received += data.length
        if (received > 512 * 1024 ** 2) fail('来源不支持分段读取且临时数据过大')
        if (source.total)
          j.progress = Math.min(29, Math.floor((30 * (i + source.consumed / source.total)) / (split ? 2 : 1)))
        yield data
      }
    }
    await pipeline(limited(), createWriteStream(path, { mode: 0o600 }), { signal })
    sources.push({ path, seek: Math.max(0, a.start - (source.startAt ?? 0)), indexed })
  }
  return sources
}

async function encode(j: Job, bin: string, sources: Awaited<ReturnType<typeof prepare>>, factor: number) {
  const a = j.args,
    signal = j.controller.signal,
    seconds = a.end - a.start
  const video = a.format === 'mp4',
    pcm = a.format === 'mp3',
    raw = join(j.dir, 'audio.pcm')
  const budget = Math.floor((((a.maxBytes - 4096) * 8) / seconds / 1000) * 0.91 * factor)
  const audioRate = video
    ? a.audio
      ? Math.min(a.audioBitrate!, budget < 260 ? 48 : 320)
      : 0
    : Math.min(budget, a.bitrate)
  const rate = video ? Math.min(a.bitrate, budget - audioRate) : audioRate
  if (video ? rate < 60 : a.format === 'wav' ? seconds * 32000 + 128 > a.maxBytes : rate < 32)
    fail('体积上限过小，请缩短片段或增大上限')
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-progress', 'pipe:1']
  for (const s of sources) {
    args.push(
      '-protocol_whitelist',
      'file,pipe',
      '-format_whitelist',
      'mov,matroska,webm,mpegts,aac,mp3,wav,ogg,flac,avi,flv,asf,mpeg,mp4,m4a,3gp,3g2,mj2',
      '-threads',
      '2',
    )
    if (s.indexed || sources.length > 1) args.push('-ss', String(s.seek))
    args.push('-i', s.path)
  }
  if (!sources[0].indexed && sources.length === 1) args.push('-ss', String(sources[0].seek))
  args.push('-t', String(seconds), '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn')
  if (video) {
    const scale =
      a.width && a.height
        ? `scale=${a.width}:${a.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${a.width}:${a.height}:(ow-iw)/2:(oh-ih)/2`
        : a.width
          ? 'scale=' + a.width + ':-2'
          : a.height
            ? 'scale=-2:' + a.height
            : 'scale=-2:trunc(min(ih\\,720)/2)*2'
    args.push(
      '-map',
      '0:v:0',
      '-vf',
      `fps=${a.fps},${scale},format=yuv420p`,
      '-c:v',
      'mpeg4',
      '-threads',
      '2',
      '-b:v',
      rate + 'k',
      '-movflags',
      '+faststart',
    )
    if (!a.audio) args.push('-an')
  } else args.push('-vn')
  if (!video || a.audio) {
    args.push('-map', sources.length - 1 + ':a:0')
    if (pcm || a.format === 'wav')
      args.push('-ac', '1', '-ar', pcm ? '44100' : '16000', '-c:a', 'pcm_s16le', '-f', pcm ? 's16le' : 'wav')
    else args.push('-ac', '2', '-ar', '44100', '-c:a', 'aac', '-b:a', audioRate + 'k')
  }
  const mp3Rate = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320].filter((k) => k <= rate).pop()!
  j.audioBitrate = video && a.audio ? audioRate : undefined
  j.bitrate = pcm ? mp3Rate : a.format === 'wav' ? 256 : rate
  args.push('-fs', String(pcm ? Math.ceil(seconds * 88200) + 131072 : a.maxBytes + 131072), pcm ? raw : j.file)
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = '',
      progress = ''
    proc.stdout.on('data', (c) => {
      progress = (progress + c.toString()).slice(-8192)
      const last = Array.from(progress.matchAll(/out_time_us=(\d+)/g)).pop()
      if (last) {
        j.duration = Number(last[1]) / 1e6
        j.progress = Math.min(98, 30 + Math.round((68 * j.duration) / seconds))
      }
    })
    proc.stderr.on('data', (c) => {
      err = (err + c.toString()).slice(-4096)
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) return resolve()
      reject(
        new ClipError(
          /matches no streams/.test(err)
            ? '缺少所需音轨或视频轨，请检查来源或关闭声音'
            : /Unknown encoder|not found|not recognized/.test(err)
              ? '当前解码器缺少片段编码能力'
              : '片段编码失败，请核对媒体格式与时间范围',
        ),
      )
    })
  })
  if (pcm) await mp3(raw, j.file, mp3Rate, signal)
  j.bytes = (await fs.stat(j.file)).size
  if (!j.duration || j.bytes < 64) fail('指定范围内没有可用媒体')
  return j.bytes <= a.maxBytes
}

export class Clips {
  private jobs = new Map<string, Job>()
  start(a: Options, input: SourceInput, http: HttpService, configured: string) {
    if (input.kind === 'local' || !/^https?:\/\//i.test(input.url)) throw Error('仅支持已识别的在线媒体')
    if (a.format === 'mp4' && a.fps! * (a.end - a.start) < 1) throw Error('帧率过低，请至少保留一帧')
    if (input.duration && a.start >= input.duration) throw Error('片段起点超出媒体时长')
    const bin = locateDecoder(configured)?.path
    if (!bin) throw Error('未找到媒体解码器')
    if ([...this.jobs.values()].filter((j) => this.active(j)).length >= 2) throw Error('请等待片段任务完成')
    if (this.jobs.size >= 8) throw Error('请先清理旧片段')
    const id = randomUUID(),
      dir = join(app.getPath('temp'), 'cnm-clip-' + id)
    const job: Job = {
      id,
      args: a,
      dir,
      file: join(dir, 'clip.' + a.format),
      state: 'reading',
      progress: 0,
      controller: new AbortController(),
      strategy: 'pending',
      expiresAt: Date.now() + ttl,
    }
    this.jobs.set(id, job)
    job.timer = setTimeout(() => this.drop(job), ttl)
    void this.run(job, bin, input, http)
    return { id, state: job.state }
  }
  private active(j: Job) {
    return j.state === 'reading' || j.state === 'encoding'
  }
  private async run(j: Job, bin: string, input: SourceInput, http: HttpService) {
    try {
      await fs.mkdir(j.dir, { mode: 0o700 })
      const sources = await prepare(j, input, http)
      j.controller.signal.throwIfAborted()
      j.state = 'encoding'
      j.progress = 30
      let factor = 1
      for (let i = 0; i < 3; i++) {
        j.duration = undefined
        const fits = await encode(j, bin, sources, factor)
        j.controller.signal.throwIfAborted()
        if (fits) break
        if (i === 2) fail('无法满足体积上限，请降低分辨率或缩短时间')
        factor *= Math.min(0.75, (0.88 * j.args.maxBytes) / j.bytes!)
      }
      if (Number(j.duration) + Math.max(0.15, 1 / (j.args.fps ?? 15)) < j.args.end - j.args.start)
        fail('实际片段过短，请检查结束时间与文件大小限制')
      j.state = 'ready'
      j.progress = 100
    } catch (e) {
      j.state = j.controller.signal.aborted ? 'cancelled' : 'failed'
      j.error =
        e instanceof ClipError
          ? e.message
          : j.state === 'failed'
            ? '无法读取或处理片段，请检查来源、权限及时间范围'
            : undefined
    } finally {
      if (j.state !== 'ready') await remove(j.dir)
      else for (const f of ['input0', 'input1', 'audio.pcm']) await remove(join(j.dir, f))
    }
  }
  private drop(j: Job) {
    clearTimeout(j.timer)
    this.jobs.delete(j.id)
    if (this.active(j)) j.controller.abort()
    else void remove(j.dir)
  }
  clear(tab?: number, id?: string) {
    let cleared = 0
    for (const job of this.jobs.values())
      if ((tab === undefined || tab === job.args.tab) && (!id || id === job.id)) {
        this.drop(job)
        cleared++
      }
    return { cleared }
  }
  pause() {
    for (const j of this.jobs.values()) if (this.active(j)) j.controller.abort()
  }
  status(tab: number, id: string, base: string, cancel = false) {
    const j = this.jobs.get(id)
    if (!j || j.args.tab !== tab) throw Error('片段任务已失效')
    if (cancel && this.active(j)) {
      j.controller.abort()
      j.state = 'cancelled'
    }
    const { state, progress, strategy, error, expiresAt } = j
    return {
      id,
      state,
      progress,
      strategy,
      error,
      expiresAt,
      ...(state === 'ready'
        ? {
            path: j.file,
            url: base + '/api/v1/clips/' + id,
            mime: mime[j.args.format],
            bytes: j.bytes,
            duration: j.duration,
            bitrate: j.bitrate,
            audioBitrate: j.audioBitrate,
            start: j.args.start,
            end: j.args.end,
            fps: j.args.fps,
            format: j.args.format,
          }
        : {}),
    }
  }
  file(id: string) {
    const j = this.jobs.get(id)
    if (j?.state === 'ready' && j.expiresAt > Date.now())
      return { path: j.file, mime: mime[j.args.format], bytes: j.bytes }
  }
}
