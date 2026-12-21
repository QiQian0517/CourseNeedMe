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

let installing: Promise<void> | undefined

export function installDecoder(): Promise<void> {
  return installing ??= download().finally(() => { installing = undefined })
}

async function download(): Promise<void> {
  const key = `${process.platform}-${process.arch}`
  if (!digests[key]) throw new Error('请在设置中指定本机 FFmpeg')
  const target = decoderFile()
  await fs.mkdir(dirname(target), { recursive: true })
  const part = target + '.part'
  try {
    const url = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-' + key
    const response = await net.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(300000) })
    if (!response.ok || !response.body) throw new Error(`FFmpeg 下载失败，HTTP ${response.status}`)
    const hash = createHash('sha256')
    const body = Readable.fromWeb(response.body as ReadableStream<Uint8Array>)
    await pipeline(body, async function* (source: AsyncIterable<Uint8Array>) {
      let size = 0
      for await (const bytes of source) {
        size += bytes.length
        if (size > 85000000) throw new Error('FFmpeg 文件过大')
        hash.update(bytes)
        yield bytes
      }
    }, createWriteStream(part, { mode: 0o600 }))
    if (hash.digest('hex') !== digests[key]) throw new Error('FFmpeg 校验失败，请重试')
    await fs.chmod(part, 0o755)
    await fs.rename(part, target)
  } finally {
    await fs.rm(part, { force: true })
  }
}
