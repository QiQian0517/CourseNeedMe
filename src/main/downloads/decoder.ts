import { createGunzip } from 'node:zlib'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { log } from '../log'
import { app, net } from 'electron'
import { createHash } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'

// ffmpeg-static b6.1.1 原始发布文件的 SHA-256。只允许下载所列平台的固定文件。
const digests: Record<string, string> = {
  'win32-x64': '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
  'darwin-arm64': 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
  'darwin-x64': 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
  'linux-x64': 'e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99'
}

export function decoderFile(): string {
  return join(app.getPath('userData'), 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
}

// 上游同一版本的压缩包 ID。备用 API 不依赖浏览器的 GitHub 登录状态。
const assets: Record<string, [number, number]> = {
  'win32-x64': [316528798, 82797568],
  'darwin-arm64': [316528311, 45568216],
  'darwin-x64': [316528367, 78862176],
  'linux-x64': [316528626, 79826272]
}

const compressedSizes: Record<string, number> = {
  'win32-x64': 29581307, 'darwin-arm64': 19246198, 'darwin-x64': 25296431, 'linux-x64': 29354986
}
type Report = (progress: { status: string; received: number; total: number }) => void
let installing: Promise<void> | undefined

export function installDecoder(report: Report): Promise<void> {
  return installing ??= download(report).finally(() => { installing = undefined })
}

async function download(report: Report): Promise<void> {
  const key = `${process.platform}-${process.arch}`
  if (!digests[key]) throw new Error('请指定本机 FFmpeg')
  const [asset, expected] = assets[key]
  const target = decoderFile()
  await fs.mkdir(dirname(target), { recursive: true })
  const part = target + (process.platform === 'win32' ? '.part.exe' : '.part')
  const base = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-' + key
  const urls = ['https://api.github.com/repos/eugeneware/ffmpeg-static/releases/assets/' + asset, base + '.gz', base]
  let reason = ''
  for (const [i, url] of urls.entries()) {
    const label = i ? `正在重试（${i + 1}/3）` : '正在下载 FFmpeg'
    const total = url === base ? expected : compressedSizes[key]
    report({ status: '正在连接下载源…', received: 0, total })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30000)
    try {
      const response = await net.fetch(url, {
        credentials: 'omit', cache: 'no-store', signal: controller.signal,
        headers: { Accept: 'application/octet-stream' }
      })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      const body = Readable.fromWeb(response.body as ReadableStream<Uint8Array>)
      const hash = createHash('sha256')
      let size = 0
      let last = -1
      let received = 0
      async function* track(source: AsyncIterable<Uint8Array>) {
        for await (const bytes of source) {
          timer.refresh()
          received += bytes.length
          if (received > total) throw new Error('下载文件大小异常')
          const percent = Math.floor(received * 100 / total)
          if (last !== percent) report({ status: label, received, total })
          last = percent
          yield bytes
        }
      }
      async function* verify(source: AsyncIterable<Uint8Array>) {
        for await (const bytes of source) {
          timer.refresh()
          size += bytes.length
          if (size > expected) throw new Error('文件大小异常')
          hash.update(bytes)
          yield bytes
        }
      }
      const output = createWriteStream(part, { mode: 0o600 })
      if (url === base) await pipeline(body, track, verify, output)
      else await pipeline(body, track, createGunzip(), verify, output)
      clearTimeout(timer)
      report({ status: '正在校验 FFmpeg…', received, total })
      if (size !== expected || hash.digest('hex') !== digests[key]) throw new Error('文件校验失败')
      await fs.chmod(part, 0o755)
      const { stdout } = await promisify(execFile)(part, ['-version'], { windowsHide: true, timeout: 10000 })
      if (!stdout.startsWith('ffmpeg version')) throw new Error('解码器无法运行')
      await fs.rename(part, target)
      log.info('transcribe', 'FFmpeg 下载及运行校验成功')
      return
    } catch (err) {
      reason = controller.signal.aborted ? '连接或传输超时' : err instanceof Error ? err.message : String(err)
      log.warn('transcribe', `FFmpeg 下载第 ${i + 1} 次失败：${reason}`)
      if (/EPERM|EACCES|ENOSPC/.test(reason)) break
    } finally {
      clearTimeout(timer)
      controller.abort()
      await fs.rm(part, { force: true })
    }
  }
  throw new Error(`FFmpeg 下载失败（${reason}）。请检查网络代理、磁盘空间及写入权限，或选择本机程序。`)
}
