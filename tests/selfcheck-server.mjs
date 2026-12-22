// 快速自检：启动测试服务器并请求关键地址，确认夹具本身是对的（与应用无关）。
import { createDecipheriv, createHash } from 'node:crypto'
import http from 'node:http'
import zlib from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { startTestServer } from './server.mjs'

const server = await startTestServer()
let failed = 0
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
const expected = server.expected

async function get(url, headers = {}) {
  const response = await fetch(url, { headers })
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    buffer: Buffer.from(await response.arrayBuffer())
  }
}

async function check(name, condition, detail = '') {
  if (!condition) failed++
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

/** 读出播放列表里的分片并依次下载。 */
async function segmentsOf(indexUrl) {
  const playlist = (await get(indexUrl)).buffer.toString()
  const names = playlist.split(/\r?\n/).filter((line) => line && !line.startsWith('#'))
  const parts = []
  for (const name of names) {
    const res = await get(new URL(name, indexUrl).href)
    if (res.status !== 200) throw new Error(`${name} -> HTTP ${res.status}`)
    parts.push(res.buffer)
  }
  return { names, parts }
}

/* ---------- 源 A 的页面 ---------- */
const pagesA = [
  '/fixtures/empty.html',
  '/fixtures/direct.html',
  '/fixtures/links.html',
  '/fixtures/dynamic.html',
  '/fixtures/blob.html',
  '/fixtures/hls.html',
  '/fixtures/dash.html',
  '/fixtures/download.html',
  '/fixtures/iframe.html',
  '/fixtures/newwindow.html',
  '/fixtures/heavy.html',
  '/vendor/hls.min.js',
  '/vendor/dash.all.min.js'
]
for (const path of pagesA) {
  const res = await get(server.a + path)
  await check(`A ${path}`, res.status === 200, `${res.status} ${res.buffer.length} 字节`)
}
const frame = await get(`${server.b}/fixtures/frame.html`)
await check('B /fixtures/frame.html', frame.status === 200 && frame.type.startsWith('text/html'))
const noise = await get(`${server.a}/fixtures/noise.ts`)
await check('A noise.ts 是文本', noise.status === 200 && noise.type.startsWith('text/plain'), noise.type)

// 浏览器会拒收 CRC 不对的 PNG（系统自带的看图工具却会容忍），所以逐块核对。
const poster = (await get(`${server.b}/media/poster.png`)).buffer
let pngValid = poster.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
for (let offset = 8; pngValid && offset < poster.length; ) {
  const length = poster.readUInt32BE(offset)
  pngValid = zlib.crc32(poster.subarray(offset + 4, offset + 8 + length)) === poster.readUInt32BE(offset + 8 + length)
  offset += 12 + length
}
await check('B poster.png 的数据块 CRC 全部正确', pngValid)

/* ---------- 页面与脚本的约定 ---------- */
// 冒烟测试按这些地址和属性操作页面；页面改了而测试没跟上时，在这里就能发现。
const directHtml = (await get(`${server.a}/fixtures/direct.html`)).buffer.toString()
await check('direct.html 声明了带完整路径的 Referer 策略', directHtml.includes('<meta name="referrer" content="no-referrer-when-downgrade">'))
await check('direct.html 含三个 video', (directHtml.match(/<video/g) ?? []).length === 3)
const hlsHtml = (await get(`${server.a}/fixtures/hls.html`)).buffer.toString()
const masterUrl = `${server.b}/fixtures/hls/master.m3u8`
await check('hls.html 引用的主清单地址存在', hlsHtml.includes(masterUrl) && (await get(masterUrl)).status === 200)
const iframeHtml = (await get(`${server.a}/fixtures/iframe.html`)).buffer.toString()
await check('iframe.html 含同源与跨域两个框架', iframeHtml.includes('src="/fixtures/links.html"') && iframeHtml.includes(`src="${server.b}/fixtures/frame.html"`))

/* ---------- 防盗链与 Range ---------- */
const guard = encodeURIComponent(`${server.a}/fixtures/direct.html`)
const guarded = `${server.b}/media/sample.mp4?requireReferer=${guard}&requireCookie=smoke%3Dyes`
await check('B 缺少 Referer 时被拒', (await get(guarded)).status === 403)
await check(
  'B 带 Referer 和 Cookie 时放行',
  (await get(guarded, { referer: `${server.a}/fixtures/direct.html`, cookie: 'smoke=yes' })).status === 200
)

const sample = await get(`${server.b}/media/sample.mp4`)
await check('B sample.mp4 完整', sha(sample.buffer) === expected['sample.mp4'].sha256, `${sample.buffer.length} 字节 ${sample.type}`)
const ranged = await get(`${server.b}/media/sample.mp4`, { range: 'bytes=1000-1999' })
await check(
  'B 闭区间 Range',
  ranged.status === 206 && ranged.buffer.equals(sample.buffer.subarray(1000, 2000)),
  String(ranged.status)
)
const tail = await get(`${server.b}/media/sample.mp4`, { range: `bytes=${sample.buffer.length - 10}-` })
await check('B 开区间 Range', tail.status === 206 && tail.buffer.length === 10, String(tail.status))
const expired = await get(`${server.b}/media/expired.mp4`)
await check('B 失效链接返回 200 的网页', expired.status === 200 && expired.type.startsWith('text/html'))
await check('B 不存在的地址 404', (await get(`${server.b}/media/missing.mp4`)).status === 404)

await check('B 过期的播放地址返回 403', (await get(`${server.b}/fixtures/hls/expired/index.m3u8`)).status === 403)

/* ---------- 带时效的播放地址 ---------- */
const granted = JSON.parse((await get(`${server.b}/fixtures/hls/expiring/auth`)).buffer.toString())
const token = new URL(granted.url).searchParams.get('token')
await check('B 申请到的播放列表可用', (await get(granted.url)).status === 200)
await check('B 带时效地址：旧令牌被拒绝', (await get(`${server.b}/fixtures/hls/expiring/index.m3u8?token=old`)).status === 403)
const quota = []
for (let i = 0; i < 5; i++) quota.push((await get(`${server.b}/fixtures/hls/expiring/fileSequence${i}.ts?token=${token}`)).status)
await check('B 带时效地址：一个令牌只够下 3 个分片', quota.join(',') === '200,200,200,403,403', quota.join(','))

/* ---------- 传到一半断开的下载 ---------- */
const firstHalf = () =>
  new Promise((resolve) => {
    const done = (status, buffer, ended) => resolve({ status, buffer, ended })
    http
      .get(`${server.a}/fixtures/interrupt.bin`, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => done(res.statusCode, Buffer.concat(chunks), true))
        res.on('aborted', () => done(res.statusCode, Buffer.concat(chunks), false))
        res.on('error', () => done(res.statusCode, Buffer.concat(chunks), false))
      })
      .on('error', () => done(0, Buffer.alloc(0), false))
  })
const first = await firstHalf()
await check(
  'A interrupt.bin 第一次只给一半就断开',
  first.status === 200 && !first.ended && first.buffer.length === expected['interrupt.bin'].size / 2,
  `${first.buffer.length} 字节，${first.ended ? '正常结束' : '连接中断'}`
)
const rest = await get(`${server.a}/fixtures/interrupt.bin`, { range: `bytes=${first.buffer.length}-` })
await check(
  'A interrupt.bin 用 Range 取回其余部分后完整',
  rest.status === 206 && sha(Buffer.concat([first.buffer, rest.buffer])) === expected['interrupt.bin'].sha256,
  String(rest.status)
)

/* ---------- HLS ---------- */
const plain = await segmentsOf(`${server.b}/fixtures/hls/plain/index.m3u8`)
await check('B HLS 明文分片拼接 = 期望值', sha(Buffer.concat(plain.parts)) === expected['hls.ts'].sha256, `${plain.parts.length} 个分片`)

const master = (await get(`${server.b}/fixtures/hls/master.m3u8`)).buffer.toString()
const variantUrls = master.split(/\r?\n/).filter((line) => line && !line.startsWith('#'))
await check('B HLS 主清单列出两个变体', variantUrls.length === 2, variantUrls.join(' '))
for (const variant of variantUrls) {
  const media = await segmentsOf(new URL(variant, `${server.b}/fixtures/hls/master.m3u8`).href)
  await check(`B 主清单变体 ${variant} 可访问`, media.parts.length === plain.parts.length, `${media.parts.length} 个分片`)
}
const statuses = []
for (let i = 0; i < 5; i++) statuses.push((await get(`${server.b}/fixtures/hls/faulty/fileSequence2.ts`)).status)
await check('B faulty 第 3 个分片前 4 次 503、第 5 次 200', statuses.join(',') === '503,503,503,503,200', statuses.join(','))

const key = createHash('sha256').update('smoke-aes-key').digest().subarray(0, 16)
const explicitIv = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')
const sequenceIv = (n) => {
  const iv = Buffer.alloc(16)
  iv.writeBigUInt64BE(BigInt(n), 8)
  return iv
}

function decrypt(buffer, iv) {
  const decipher = createDecipheriv('aes-128-cbc', key, iv)
  decipher.setAutoPadding(false)
  const out = Buffer.concat([decipher.update(buffer), decipher.final()])
  const padding = out[out.length - 1]
  return padding >= 1 && padding <= 15 && out.length % 16 === 0 ? out.subarray(0, out.length - padding) : out
}

for (const [variant, ivFor] of [
  ['enc', () => explicitIv],
  ['enc-iv', (i) => sequenceIv(5 + i)]
]) {
  const enc = await segmentsOf(`${server.b}/fixtures/hls/${variant}/index.m3u8`)
  await check(
    `B HLS ${variant} 的密文不等于明文`,
    !enc.parts[0].equals(plain.parts[0]),
    `首个分片 ${enc.parts[0].length} vs ${plain.parts[0].length} 字节`
  )
  const decrypted = Buffer.concat(enc.parts.map((part, i) => decrypt(part, ivFor(i))))
  await check(`B HLS ${variant} 本地解密后 = 明文`, sha(decrypted) === expected['hls.ts'].sha256)
}

const fmp4 = await segmentsOf(`${server.b}/fixtures/hls/fmp4/index.m3u8`)
const init = await get(`${server.b}/fixtures/hls/fmp4/init.mp4`)
await check(
  'B HLS fMP4（初始化段 + 分片）= sample.mp4',
  sha(Buffer.concat([init.buffer, ...fmp4.parts])) === expected['sample.mp4'].sha256,
  `${fmp4.parts.length} 个分片`
)

const rangePlaylist = (await get(`${server.b}/fixtures/hls/range/index.m3u8`)).buffer.toString()
const all = await get(`${server.b}/fixtures/hls/range/all.ts`)
const ranges = []
let cursor = 0
for (const line of rangePlaylist.split('\n')) {
  const m = /^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?$/.exec(line.trim())
  if (!m) continue
  const start = m[2] != null ? Number(m[2]) : cursor
  ranges.push([start, Number(m[1])])
  cursor = start + Number(m[1])
}
const rebuilt = Buffer.concat(ranges.map(([start, length]) => all.buffer.subarray(start, start + length)))
await check('B HLS 字节范围分片 = 明文', sha(rebuilt) === expected['hls.ts'].sha256, `${ranges.length} 段`)

/* ---------- DASH ---------- */
for (const name of ['manifest.mpd', 'manifest-av.mpd']) {
  const res = await get(`${server.b}/fixtures/dash/${name}`)
  await check(`B ${name}`, res.status === 200 && res.type === 'application/dash+xml', res.type)
}
/** 把 PT1H2M3.5S 这样的时长换算成秒。 */
function seconds(period) {
  const [, h, m, s] = /^PT(?:(\d+)H)?(?:(\d+)M)?([\d.]+)S$/.exec(period)
  return Number(h || 0) * 3600 + Number(m || 0) * 60 + Number(s)
}
const segmentUrl = (track, n) => `${server.b}/fixtures/dash/${track}/seg${String(n).padStart(3, '0')}.m4s`

// 段数从清单里读出来，而不是写死：清单声明的段数与实际文件不一致时这里会失败。
const mpd = (await get(`${server.b}/fixtures/dash/manifest.mpd`)).buffer.toString()
const dashCount = Math.round(seconds(/mediaPresentationDuration="([^"]+)"/.exec(mpd)[1]) / Number(/duration="([\d.]+)"/.exec(mpd)[1]))
await check('B DASH 清单声明 10 段', dashCount === 10, String(dashCount))
for (const [track, file] of [['v1', 'sample.mp4'], ['v2', 'flower.mp4'], ['a1', 'flower.mp4']]) {
  const parts = [(await get(`${server.b}/fixtures/dash/${track}/init.mp4`)).buffer]
  let missing = 0
  for (let i = 1; i <= dashCount; i++) {
    const res = await get(segmentUrl(track, i))
    if (res.status !== 200) missing = i
    parts.push(res.buffer)
  }
  await check(`B DASH ${track} 的 ${dashCount} 个分片都存在`, !missing, missing ? `第 ${missing} 段 HTTP 失败` : '')
  await check(`B DASH ${track} = ${file}`, !missing && sha(Buffer.concat(parts)) === expected[file].sha256)
  await check(`B DASH ${track} 没有多余的分片`, (await get(segmentUrl(track, dashCount + 1))).status === 404)
}
await check('B DASH v3 不存在', (await get(`${server.b}/fixtures/dash/v3/init.mp4`)).status === 404)

/* ---------- 转写测试用的语音 ---------- */
// 由 tests/setup-speech.mjs 生成；没有的话（不是 Windows 或没有语音合成）这一组整体跳过。
const speechDir = new URL('./fixtures/asr/', import.meta.url)
if ((await get(`${server.b}/fixtures/asr-hls/master.m3u8`)).status === 200) {
  const file = async (name) => Buffer.from(await readFile(new URL(name, speechDir)))
  await check('B 转写用 MP4 支持按范围读取', (await get(`${server.b}/asr/lecture.mp4`, { range: 'bytes=100-199' })).status === 206)
  const master = (await get(`${server.b}/fixtures/asr-hls/master.m3u8`)).buffer.toString()
  await check(
    'B 转写用 HLS 主清单：高码率在前、低码率在后',
    master.indexOf('high/index.m3u8') > 0 && master.indexOf('high/index.m3u8') < master.indexOf('low/index.m3u8')
  )
  const low = []
  const encrypted = []
  for (let i = 0; i < 4; i++) {
    low.push((await get(`${server.b}/fixtures/asr-hls/low/seg${i}.ts`)).buffer)
    encrypted.push((await get(`${server.b}/fixtures/asr-hls/enc/seg${i}.ts`)).buffer)
  }
  await check('B 转写用 HLS：4 个分片拼回来就是原文件', sha(Buffer.concat(low)) === sha(await file('lecture-low.ts')))
  const decrypted = Buffer.concat(encrypted.map((part) => decrypt(part, Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'))))
  await check('B 转写用加密 HLS：解密后与明文一致', sha(decrypted) === sha(await file('lecture-low.ts')))
  const dashTrack = async (track) => {
    const parts = [(await get(`${server.b}/fixtures/asr-dash/${track}/init.mp4`)).buffer]
    for (let i = 1; i <= 4; i++) parts.push((await get(`${server.b}/fixtures/asr-dash/${track}/seg${String(i).padStart(3, '0')}.m4s`)).buffer)
    return Buffer.concat(parts)
  }
  // The audio fixture is remuxed into timed fMP4 fragments. Compare the encoded
  // samples in order, since moof and index metadata change during remuxing.
  const audioPayload = data => {
    const chunks = []
    for (let pos = 0; pos < data.length;) {
      const size = data.readUInt32BE(pos)
      if (size < 8 || pos + size > data.length) throw Error('无效的音轨分片')
      if (data.toString('ascii', pos + 4, pos + 8) === 'mdat') chunks.push(data.subarray(pos + 8, pos + size))
      pos += size
    }
    if (!chunks.length) throw Error('缺少音轨数据')
    return Buffer.concat(chunks)
  }
  await check('B 转写用 DASH：重封装后音频样本逐字节一致', sha(audioPayload(await dashTrack('a1'))) === sha(audioPayload(await file('audio.mp4'))))
  await check('B 转写用 DASH：视频轨拼回来 = video.mp4', sha(await dashTrack('v1')) === sha(await file('video.mp4')))
  await check('A 转写测试页', (await get(`${server.a}/fixtures/asr.html`)).status === 200)
  await check('转写用 MP4 的索引在文件末尾（用来测临时文件的退路）', !(await file('lecture.mp4')).subarray(0, 4096).includes(Buffer.from('moov')))
  await check('转写用 faststart MP4 的索引在文件开头', (await file('lecture-faststart.mp4')).subarray(0, 4096).includes(Buffer.from('moov')))
  console.log(`转写素材：讲座 ${JSON.parse(await readFile(new URL('manifest.json', speechDir), 'utf8')).seconds} 秒`)
} else {
  console.log('跳过：转写用的语音素材没有生成')
}

/* ---------- 工具接口 ---------- */
await get(`${server.a}/__reset`)
await get(`${server.b}/fixtures/dash/manifest-av.mpd`)
const log = JSON.parse((await get(`${server.a}/__requests?contains=manifest`)).buffer.toString())
await check('请求记录可查询', log.some((r) => r.path.includes('manifest-av.mpd')))

await server.close()
console.log(failed ? `\n${failed} 项失败` : '\n测试服务器自检全部通过')
process.exit(failed ? 1 : 0)
