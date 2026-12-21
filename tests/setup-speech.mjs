// 转写测试用的语音素材：用系统自带的语音合成生成「内容已知」的音频，再用 ffmpeg 做成各种封装
// （索引在开头和末尾的 MP4、TS、fMP4），让转写的每一条解码路径都能在本地测到。
// 由 setup-fixtures.mjs 调用；只在缺失时重新生成。
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
export const asrDir = join(here, 'fixtures', 'asr')

/** 每句话单独生成一个音频；讲座 = 几句话中间隔着停顿。测试按这些文字核对识别结果。 */
export const SENTENCES = {
  zh: ['大家好，欢迎来到理论与计算化学的课堂。', '今天我们介绍量子化学的基本概念。', '首先是薛定谔方程。', '最后简单介绍一下计算方法。'],
  en: [
    'Welcome to the lecture on computational chemistry.',
    'Today we will talk about the Schrodinger equation.',
    'Then we will briefly discuss approximation methods.'
  ]
}
/** 句子之间的停顿（秒）。 */
const PAUSE = 2.6 // 留足 5 个完整的 0.4 秒静音块，避免边界与语音重叠。
const MARKER = join(asrDir, 'manifest.json')

function ffmpegPath() {
  const path = require('ffmpeg-static')
  return typeof path === 'string' ? path : null
}

async function exists(path) {
  try {
    return (await stat(path)).size > 0
  } catch {
    return false
  }
}

/** 读出 16 位单声道 WAV 里的采样。 */
function readWav(buffer) {
  let offset = 12
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('latin1', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === 'data') return buffer.subarray(offset + 8, offset + 8 + size)
    offset += 8 + size + (size % 2)
  }
  throw new Error('WAV 里没有 data 块')
}

function writeWav(pcm, sampleRate) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/** 一句一句的音频拼成一段「讲座」，句子之间隔着停顿。 */
function lecture(parts, sampleRate) {
  const pause = Buffer.alloc(Math.round(PAUSE * sampleRate) * 2)
  return Buffer.concat(parts.flatMap((pcm, index) => (index ? [pause, pcm] : [pcm])))
}

export async function setupSpeech() {
  const ffmpeg = ffmpegPath()
  if (!ffmpeg) throw new Error('没有找到 ffmpeg-static 的程序，无法生成语音素材')

  const manifest = await readFile(MARKER, 'utf8').then(JSON.parse).catch(() => null)
  const signature = JSON.stringify({ sentences: SENTENCES, pause: PAUSE, platform: process.platform })
  const files = ['lecture.mp4', 'lecture-faststart.mp4', 'lecture-zh.mp4', 'lecture-low.ts', 'lecture-high.ts', 'audio.mp4', 'video.mp4']
  if (manifest?.signature === signature && (await Promise.all(files.map((name) => exists(join(asrDir, name))))).every(Boolean)) {
    console.log(`已存在语音素材（${files.length} 个文件）`)
    return
  }
  await rm(asrDir, { recursive: true, force: true })
  await mkdir(asrDir, { recursive: true })
  const work = await mkdtemp()
  const ff = (args) => exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true, maxBuffer: 1 << 24 })

  // 1) 每句话用系统自带的语音合成读出来。
  const spec = [...SENTENCES.zh.map((text, i) => ({ file: `zh-${i}.wav`, culture: 'zh-CN', text })), ...SENTENCES.en.map((text, i) => ({ file: `en-${i}.wav`, culture: 'en-US', text }))]
  if (process.platform === 'darwin') {
    for (const { file, culture, text } of spec) {
      const audio = join(work, file + '.aiff')
      await exec('say', ['-v', culture === 'zh-CN' ? 'Tingting' : 'Samantha', '-r', '155', '-o', audio, text])
      await ff(['-i', audio, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', join(asrDir, file)])
    }
  } else {
    const specFile = join(work, 'spec.json')
    await writeFile(specFile, JSON.stringify(spec), 'utf8')
    let spoken
    try {
      ;({ stdout: spoken } = await exec('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(here, 'tts-speech.ps1'),
        '-SpecFile',
        specFile,
        '-OutDir',
        asrDir,
        '-Ffmpeg',
        ffmpeg
      ], { windowsHide: true }))
    } catch (err) {
      const missing = /"missing":\s*\[([^\]]*)\]/.exec(`${err.stdout ?? ''}`)?.[1]
      throw new Error(`语音合成不可用（缺少${missing ? ` ${missing.trim()} ` : ''}语音），没法生成转写测试用的音频`)
    }
    console.log(`语音合成：${spoken.trim().split('\n').length} 句`)
  }

  const sampleRate = 16000
  const sentence = async (name) => readWav(await readFile(join(asrDir, name)))
  const zh = await Promise.all(SENTENCES.zh.map((_, i) => sentence(`zh-${i}.wav`)))
  const en = await Promise.all(SENTENCES.en.map((_, i) => sentence(`en-${i}.wav`)))
  const lectureZh = join(asrDir, 'lecture-zh.wav')
  const lectureEn = join(asrDir, 'lecture-en.wav')
  await writeFile(lectureZh, writeWav(lecture(zh, sampleRate), sampleRate))
  await writeFile(lectureEn, writeWav(lecture(en, sampleRate), sampleRate))

  // 2) 做成各种封装。画面是一张静止的纯色图，只为让它成为「视频」。
  const still = ['-f', 'lavfi', '-i', 'color=c=0x1f3a5f:s=320x180:r=2']
  const encode = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-tune', 'stillimage', '-c:a', 'aac', '-shortest']
  await ff([...still, '-i', lectureEn, ...encode, join(asrDir, 'lecture.mp4')])
  await ff([...still, '-i', lectureEn, ...encode, '-movflags', '+faststart', join(asrDir, 'lecture-faststart.mp4')])
  await ff([...still, '-i', lectureZh, ...encode, '-movflags', '+faststart', join(asrDir, 'lecture-zh.mp4')])
  // 多码率的两档：用会动的测试图案，静止画面压不出体积上的差别。
  const moving = (size, rate) => ['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}`]
  const transportStream = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '32k', '-shortest', '-f', 'mpegts']
  await ff([...moving('320x180', 5), '-i', lectureEn, '-b:v', '50k', ...transportStream, join(asrDir, 'lecture-low.ts')])
  await ff([...moving('1280x720', 25), '-i', lectureEn, '-b:v', '2500k', '-maxrate', '2500k', '-bufsize', '2500k', ...transportStream, join(asrDir, 'lecture-high.ts')])
  // 音视频分开的流：各自是一个 fMP4，服务器再把它们切成「初始化段 + 4 个媒体段」。
  const fragmented = ['-movflags', '+empty_moov+frag_keyframe', '-f', 'mp4']
  await ff(['-i', lectureEn, '-c:a', 'aac', '-b:a', '48k', ...fragmented, join(asrDir, 'audio.mp4')])
  // 只给输入、不给输出时 ffmpeg 会报错退出，但时长已经打印在错误输出里了。
  let probe = ''
  try {
    await exec(ffmpeg, ['-hide_banner', '-i', lectureEn], { windowsHide: true })
  } catch (err) {
    probe = String(err.stderr ?? '')
  }
  const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe)
  if (!duration) throw new Error('没能读出讲座音频的时长')
  const seconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])
  await ff([...still, '-t', seconds.toFixed(3), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '100k', ...fragmented, join(asrDir, 'video.mp4')])

  // 3) 记下句子和时长；这份清单存在，就说明素材是齐的。
  await writeFile(MARKER, JSON.stringify({ signature, seconds }, null, 2))
  await rm(work, { recursive: true, force: true })
  console.log(`语音素材：${seconds.toFixed(1)} 秒的讲座，已生成 ${files.length} 个文件`)
}

/** 顶层 box：初始化段 = ftyp + moov，其余是媒体段。测试服务器切 fMP4 时用。 */
export function splitFmp4(buffer) {
  let offset = 0
  let initEnd = 0
  while (offset + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(offset)
    const type = buffer.toString('latin1', offset + 4, offset + 8)
    if (size === 1) size = Number(buffer.readBigUInt64BE(offset + 8))
    if (size === 0) size = buffer.length - offset
    offset += size
    if (type === 'moov') initEnd = offset
  }
  return { init: buffer.subarray(0, initEnd), media: buffer.subarray(initEnd) }
}

/** 把一段字节平均切成 count 份。 */
export function splitEvenly(buffer, count) {
  const each = Math.ceil(buffer.length / count)
  const parts = []
  for (let at = 0; at < buffer.length; at += each) parts.push(buffer.subarray(at, Math.min(buffer.length, at + each)))
  return parts
}

async function mkdtemp() {
  const dir = join(tmpdir(), `vd-speech-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
  await mkdir(dir, { recursive: true })
  return dir
}
