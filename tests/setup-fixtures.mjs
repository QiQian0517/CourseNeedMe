// 冒烟测试需要的素材：真实的视频与播放器脚本、转写测试用的语音和识别模型（都只在缺失时下载或生成）。
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const media = join(root, 'media')
const vendor = join(root, 'vendor')

const APPLE = 'https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_4x3/gear1'

const FILES = [
  { name: 'media/sample.mp4', url: 'https://media.w3.org/2010/05/sintel/trailer.mp4', min: 1_000_000 },
  { name: 'media/flower.mp4', url: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4', min: 500_000 },
  { name: 'vendor/hls.min.js', url: 'https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js', min: 100_000 },
  { name: 'vendor/dash.all.min.js', url: 'https://cdn.jsdelivr.net/npm/dashjs@5.0.3/dist/modern/umd/dash.all.min.js', min: 100_000 }
]

/** 只取前 6 个 TS 切片，足够验证多分片下载、顺序拼接和 AES-128 解密。 */
const HLS_SEGMENT_COUNT = 6

async function exists(path, min) {
  try {
    return (await stat(path)).size >= min
  } catch {
    return false
  }
}

async function download(url, path) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`下载失败 ${response.status} ${url}`)
  await mkdir(dirname(path), { recursive: true })
  // 先写到临时文件、成功后再改名：中途中断不会留下一个看起来完整的半截文件。
  const part = `${path}.part`
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(part))
    await rename(part, path)
  } catch (err) {
    await rm(part, { force: true }).catch(() => undefined)
    throw err
  }
}

for (const file of FILES) {
  const path = join(root, file.name)
  if (await exists(path, file.min)) {
    console.log(`已存在 ${file.name}`)
    continue
  }
  process.stdout.write(`下载 ${file.name} … `)
  await download(file.url, path)
  console.log(`${(await stat(path)).size} 字节`)
}

const hls = join(media, 'hls')
// 播放列表文件在全部切片下载成功后才写入：它在，就说明这组样本是完整的。
const hlsMarker = join(hls, 'playlist.remote.m3u8')
let hlsPlaylist = await readFile(hlsMarker, 'utf8').catch(() => '')
if (!hlsPlaylist) {
  hlsPlaylist = await (await fetch(`${APPLE}/prog_index.m3u8`)).text()
  if (!hlsPlaylist.includes('#EXTINF')) throw new Error('HLS 样本播放列表内容异常')
}
const segmentNames = hlsPlaylist
  .split(/\r?\n/)
  .filter((line) => line && !line.startsWith('#'))
  .slice(0, HLS_SEGMENT_COUNT)
let fetched = 0
for (const name of segmentNames) {
  if (await exists(join(hls, name), 1)) continue
  process.stdout.write(`下载 ${name} … `)
  await download(`${APPLE}/${name}`, join(hls, name))
  console.log(`${(await stat(join(hls, name))).size} 字节`)
  fetched++
}
if (fetched) await writeFile(hlsMarker, hlsPlaylist)
console.log(fetched ? `HLS 样本：下载了 ${fetched}/${segmentNames.length} 个切片` : `已存在 HLS 样本（${segmentNames.length} 个切片）`)

for (const name of ['media/sample.mp4', 'media/flower.mp4', 'vendor/hls.min.js', 'vendor/dash.all.min.js']) {
  const size = (await stat(join(root, name))).size
  console.log(`${name}: ${size} 字节`)
}

// 打印顶层 box 的顺序：moov 在 mdat 之前才能按「初始化段 + 媒体段」切分出合法的 fMP4 流。
function topLevelBoxes(buffer) {
  const boxes = []
  let offset = 0
  while (offset + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(offset)
    const type = buffer.toString('latin1', offset + 4, offset + 8)
    let header = 8
    if (size === 1) {
      size = Number(buffer.readBigUInt64BE(offset + 8))
      header = 16
    } else if (size === 0) {
      size = buffer.length - offset
    }
    boxes.push({ type, offset, size, header })
    offset += size
  }
  return boxes
}
const sample = await readFile(join(media, 'sample.mp4'))
console.log(
  'sample.mp4 顶层 box:',
  topLevelBoxes(sample)
    .map((box) => `${box.type}@${box.offset}+${box.size}`)
    .join(' ')
)

/* ------------------------------ 转写：语音与模型 ------------------------------ */

// 转写测试用的音频：系统语音合成读出的「内容已知」的几句话，再做成各种封装。
// 使用 macOS 或 Windows 系统语音，缺少语音时跳过（冒烟测试里依赖它的步骤也会跳过）。
const { setupSpeech } = await import('./setup-speech.mjs')
try {
  await setupSpeech()
} catch (err) {
  console.warn(`语音素材没有生成（${err.message}），依赖它的转写测试会被跳过`)
}

// 识别模型。这里是纯 Node 脚本，不能直接引用 src/main/transcribe/models.ts，所以文件名和大小另抄一份。
const MODELS = [
  { id: 'sensevoice', repo: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17', files: [['model.int8.onnx', 239233841], ['tokens.txt', 315894]] },
  { id: 'whisper-tiny', repo: 'sherpa-onnx-whisper-tiny', files: [['tiny-decoder.int8.onnx', 89855401], ['tiny-encoder.int8.onnx', 12937772], ['tiny-tokens.txt', 816730]] }
]
const MODEL_SOURCES = ['https://huggingface.co', 'https://hf-mirror.com']
for (const model of MODELS) {
  for (const [name, size] of model.files) {
    const target = join(root, 'models', model.id, name)
    if (await exists(target, size)) continue
    process.stdout.write(`下载识别模型 ${model.id}/${name} … `)
    await fetchModel(
      MODEL_SOURCES.map((source) => `${source}/csukuangfj/${model.repo}/resolve/main/${name}`),
      target,
      size
    )
    console.log(`${(await stat(target)).size} 字节`)
  }
}
console.log(`识别模型：${MODELS.map((model) => model.id).join('、')} 已就绪`)

/** 轮流尝试各个下载源，断了从已下载的位置续传，下完按字节数校验。 */
async function fetchModel(urls, target, size) {
  await mkdir(dirname(target), { recursive: true })
  const part = `${target}.part`
  for (let round = 0; round < 16; round++) {
    let have = await stat(part).then((info) => info.size, () => -1)
    if (have === size) break
    if (have > size) {
      await rm(part, { force: true })
      have = -1
    }
    const controller = new AbortController()
    // 连接阶段给 20 秒，之后每收到一块数据再给 60 秒。
    let timer = setTimeout(() => controller.abort(), 20_000)
    const touch = () => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), 60_000)
    }
    try {
      const response = await fetch(urls[round % urls.length], { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal: controller.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      touch()
      const resume = response.status === 206 && have > 0
      const out = createWriteStream(part, { flags: resume ? 'a' : 'w' })
      for await (const chunk of response.body) {
        touch()
        if (!out.write(chunk)) await once(out, 'drain')
      }
      await new Promise((resolve) => out.end(resolve))
    } catch (err) {
      process.stdout.write(`
  中断（${err.name === 'AbortError' ? '超时' : err.message}），换一个来源续传 … `)
    } finally {
      clearTimeout(timer)
    }
  }
  if ((await stat(part).then((info) => info.size, () => -1)) !== size) throw new Error(`模型文件下载失败：${target.split(/[\\/]/).pop()}`)
  await rename(part, target)
}