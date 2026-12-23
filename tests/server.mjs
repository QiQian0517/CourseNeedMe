// 冒烟测试用的本地站点：两个源（页面源 A、媒体源 B），覆盖直链、纯链接、动态插入、跨域、HLS、DASH 等场景。
import { createCipheriv, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { execFileSync } from 'node:child_process'
import ffmpeg from 'ffmpeg-static'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { splitEvenly, splitFmp4 } from './setup-speech.mjs'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mp4': 'video/mp4',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mpd': 'application/dash+xml',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json'
}
const CORS = { 'Access-Control-Allow-Origin': '*' }
/** 使用的 HLS 切片数量，与 tests/setup-fixtures.mjs 一致。 */
const HLS_SEGMENT_COUNT = 6

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

/** 把 buffer 切成 count 份：开头一段当初始化段，其余当媒体段，拼回来就是原文件。 */
function splitSegments(buffer, count) {
  const initSize = Math.min(65536, Math.floor(buffer.length / 4))
  const each = Math.ceil((buffer.length - initSize) / count)
  const segments = []
  for (let offset = initSize; offset < buffer.length; offset += each) {
    segments.push(buffer.subarray(offset, Math.min(buffer.length, offset + each)))
  }
  return { init: buffer.subarray(0, initSize), segments }
}

/** 生成一张渐变 PNG 作为视频封面（手工编码，不依赖图形库）。 */
function makePng(width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3
      raw[i] = Math.round((x / width) * 255)
      raw[i + 1] = Math.round((y / height) * 255)
      raw[i + 2] = 160
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'latin1')
    data.copy(out, 8)
    // CRC 只对「类型 + 数据」计算，不含前面的 4 字节长度；算错了浏览器会直接拒收这张图。
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function page(title, body, extraHead = '') {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>${extraHead}
<style>
  body { margin:0; padding:40px; font:15px/1.7 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif; color:#1f2329; background:#f7f8fa; }
  h1 { font-size:22px; margin:0 0 20px; }
  figure { margin:0 0 20px; padding:12px; background:#fff; border-radius:10px; max-width:640px; }
  figcaption { margin-bottom:8px; font-weight:600; }
  video { display:block; width:100%; max-width:616px; background:#000; border-radius:6px; }
  a { color:#2563eb; margin-right:16px; }
</style></head><body>${body}</body></html>`
}

export async function startTestServer() {
  let brokenRequests=0
  const [sample, flower] = await Promise.all([
    readFile(join(fixtures, 'media/sample.mp4')),
    readFile(join(fixtures, 'media/flower.mp4')),
    // 播放器脚本只需确认存在，内容在请求时才从磁盘读取。
    readFile(join(fixtures, 'vendor/hls.min.js')),
    readFile(join(fixtures, 'vendor/dash.all.min.js'))
  ])
  // setup-fixtures.mjs 下载切片时留下的播放列表，写明应该有哪些切片。
  const hlsPlaylist = await readFile(join(fixtures, 'media/hls/playlist.remote.m3u8'), 'utf8').catch(() => '')
  const hlsDir = join(fixtures, 'media/hls')
  const hlsSegmentNames = hlsPlaylist
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#'))
    .slice(0, HLS_SEGMENT_COUNT)
  if (hlsSegmentNames.length < 2) throw new Error('HLS 样本切片不足，请先运行 tests/setup-fixtures.mjs')
  // 按播放列表逐个读取：中间缺一片时要明确报错，而不是悄悄少加载几片。
  const tsSegments = []
  for (const name of hlsSegmentNames) {
    const data = await readFile(join(hlsDir, name)).catch(() => null)
    if (!data) throw new Error(`HLS 样本缺少切片 ${name}，请重新运行 tests/setup-fixtures.mjs`)
    tsSegments.push(data)
  }

  const plainTs = Buffer.concat(tsSegments)
  const key = createHash('sha256').update('smoke-aes-key').digest().subarray(0, 16)
  const explicitIv = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex')
  const mediaSequence = 5

  /** 按规范加密一个分片：不足 16 字节的部分用 PKCS#7 补齐，恰好对齐时不补。
   *  这里自己补齐，所以要关掉 OpenSSL 默认的自动填充，否则会被补两次。 */
  function encryptSegment(plain, iv) {
    const cipher = createCipheriv('aes-128-cbc', key, iv)
    cipher.setAutoPadding(false)
    const padding = (16 - (plain.length % 16)) % 16
    const padded = padding ? Buffer.concat([plain, Buffer.alloc(padding, padding)]) : plain
    return Buffer.concat([cipher.update(padded), cipher.final()])
  }
  const sequenceIv = (n) => {
    const iv = Buffer.alloc(16)
    iv.writeBigUInt64BE(BigInt(n), 8)
    return iv
  }

  /* ------------------------------ 转写测试用的语音 ------------------------------ */
  // tests/setup-speech.mjs 用系统语音合成生成：一段 13.7 秒、内容已知的英文「讲座」，做成各种封装。
  // 没有生成时（不是 Windows，或者没有语音合成）这些地址都不存在，依赖它们的转写测试会被跳过。
  const asrFiles = {}
  for (const name of ['lecture.mp4', 'lecture-faststart.mp4', 'lecture-zh.mp4', 'lecture-low.ts', 'lecture-high.ts', 'audio.mp4', 'video.mp4']) {
    asrFiles[name] = await readFile(join(fixtures, 'asr', name)).catch(() => null)
  }
  const hasSpeech = Object.values(asrFiles).every(Boolean)
  // TS 按字节平均切成 4 片；fMP4 切成「初始化段 + 4 个媒体段」。拼回来都是原文件。
  const tsParts = (name) => splitEvenly(asrFiles[name], 4)
  // 真正的 fMP4 分片必须以 moof 开头；均分字节无法单独解码中间片段。
  const audioFragments = () => {
    const data=execFileSync(ffmpeg,['-v','error','-i',join(fixtures,'asr','audio.mp4'),'-c','copy',
      '-movflags','empty_moov+default_base_moof','-frag_duration','3500000','-f','mp4','pipe:1'],{windowsHide:true})
    const offsets=[]
    for(let i=0;i+8<=data.length;){
      const size=data.readUInt32BE(i)
      if(size<8)throw Error('音轨测试分片无效')
      if(data.toString('ascii',i+4,i+8)==='moof')offsets.push(i)
      i+=size
    }
    return {init:data.subarray(0,offsets[0]),segments:offsets.map((offset,i)=>data.subarray(offset,offsets[i+1]))}
  }
  let audioParts
  const fmp4Parts = (name) => {
    if(name==='audio.mp4')return audioParts??=audioFragments()
    const { init, media } = splitFmp4(asrFiles[name])
    return { init, segments: splitEvenly(media, 4) }
  }
  const encrypted = {
    // 显式 IV
    enc: tsSegments.map((seg) => encryptSegment(seg, explicitIv)),
    // 不带 IV 属性，按媒体序号推导
    'enc-iv': tsSegments.map((seg, i) => encryptSegment(seg, sequenceIv(mediaSequence + i)))
  }

  const DASH_SEGMENTS = 10
  const sampleTrack = splitSegments(sample, DASH_SEGMENTS)
  const flowerTrack = splitSegments(flower, DASH_SEGMENTS)
  // DASH 清单按固定段数声明时长，每条轨道的实际分片数必须与之一致，否则下载必然 404。
  for (const [name, track] of [['sample', sampleTrack], ['flower', flowerTrack]]) {
    if (track.segments.length !== DASH_SEGMENTS) throw new Error(`${name}.mp4 切不成 ${DASH_SEGMENTS} 段（实际 ${track.segments.length}）`)
  }
  const slowStream = Buffer.concat([sample, flower])
  const zip = createHash('sha256').update('smoke-zip').digest().subarray(0, 200_000)
  /** 够大的文件，用来模拟「传到一半连接断了」：内容本身不重要，只要求每次启动都一样。 */
  const interruptFile = Buffer.alloc(300_000)
  for (let i = 0; i < interruptFile.length; i++) interruptFile[i] = (i * 31 + (i >> 8)) & 0xff
  const poster = makePng(640, 360)

  const expected = {
    'sample.mp4': { sha256: sha256(sample), size: sample.length },
    'flower.mp4': { sha256: sha256(flower), size: flower.length },
    'slow.mp4': { sha256: sha256(slowStream), size: slowStream.length },
    'hls.ts': { sha256: sha256(plainTs), size: plainTs.length },
    'file.zip': { sha256: sha256(zip), size: zip.length },
    'interrupt.bin': { sha256: sha256(interruptFile), size: interruptFile.length },
    'slow.bin': { sha256: sha256(interruptFile), size: interruptFile.length }
  }

  const requests = []
  // 转写测试里有一个「先下载再转写」的步骤，要用期望值校验下载结果。
  if (hasSpeech) {
    for (const name of ['lecture-faststart.mp4', 'lecture-zh.mp4']) {
      expected[name] = { sha256: sha256(asrFiles[name]), size: asrFiles[name].length }
    }
  }
  /** faulty 变体里每个分片已经失败过几次 */
  const faultyFailures = new Map()
  /** 带时效的播放地址（expiring 变体）：每「申请」一次换一个令牌，每个令牌只够下 3 个分片 */
  let expiringToken = 0
  let expiringBudget = 0
  const record = (req, res, extra) => {
    requests.push({
      time: Date.now(),
      method: req.method,
      path: req.url,
      range: req.headers.range ?? null,
      referer: req.headers.referer ?? null,
      cookie: req.headers.cookie ?? null,
      userAgent: req.headers['user-agent'] ?? null,
      status: res.statusCode,
      contentLength: res.getHeader('content-length') ?? null,
      // 调试续传时需要看到与范围、条件请求有关的全部请求头。
      conditionalHeaders: Object.fromEntries(
        Object.entries(req.headers).filter(([name]) => /^(range|if-range|if-none-match|if-modified-since|sec-fetch-.*|purpose)$/i.test(name))
      ),
      ...extra
    })
    if (requests.length > 3000) requests.shift()
  }

  /** 按限速把整块数据写成响应，每 50ms 写一批。 */
  async function writeThrottled(res, buffer, speed) {
    const chunk = Math.max(1, Math.floor(speed / 20))
    for (let offset = 0; offset < buffer.length; offset += chunk) {
      if (res.destroyed) return
      res.write(buffer.subarray(offset, Math.min(buffer.length, offset + chunk)))
      await sleep(50)
    }
    res.end()
  }

  function send(req, res, buffer, { status = 200, type = 'application/octet-stream', speed = 0, headers = {} } = {}) {
    res.statusCode = status
    res.setHeader('Content-Type', type)
    res.setHeader('Content-Length', buffer.length)
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
    record(req, res)
    if (req.method === 'HEAD') return res.end()
    if (!speed) return res.end(buffer)
    return writeThrottled(res, buffer, speed)
  }

  /** 按 Content-Length 声明完整大小，却只发前一半就断开连接；客户端带 Range 回来时再发剩下的部分。 */
  function interruptThenResume(req, res) {
    const range = /^bytes=(\d+)-/.exec(req.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Accept-Ranges', 'bytes')
    if (start === 0) {
      res.statusCode = 200
      res.setHeader('Content-Length', interruptFile.length)
      record(req, res)
      res.write(interruptFile.subarray(0, interruptFile.length / 2))
      setTimeout(() => res.destroy(), 30)
      return
    }
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${interruptFile.length - 1}/${interruptFile.length}`)
    res.setHeader('Content-Length', interruptFile.length - start)
    record(req, res, { start })
    res.end(interruptFile.subarray(start))
  }

  /** 慢速发送、支持 Range 的文件：用来在传到一半时暂停，再用 Range 接着下。 */
  function serveSlowly(req, res) {
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const slice = interruptFile.subarray(start)
    res.statusCode = range ? 206 : 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', slice.length)
    res.setHeader('Accept-Ranges', 'bytes')
    // 带上校验值：浏览器续传时用它确认文件没变。
    res.setHeader('ETag', '"slow-bin-1"')
    res.setHeader('Last-Modified', new Date('2020-01-01T00:00:00Z').toUTCString())
    if (range) res.setHeader('Content-Range', `bytes ${start}-${interruptFile.length - 1}/${interruptFile.length}`)
    record(req, res, { start })
    return writeThrottled(res, slice, 80_000)
  }

  /** 媒体文件：支持 Range 与限速，并可校验 Referer / Cookie 来模拟防盗链。 */
  function serveMedia(req, res, buffer, url, { type = 'video/mp4', headers = {} } = {}) {
    const q = new URL(url, 'http://x').searchParams
    if (q.get('requireReferer') && !(req.headers.referer ?? '').includes(q.get('requireReferer'))) {
      return send(req, res, Buffer.from('forbidden: missing referer'), { status: 403, type: 'text/plain' })
    }
    if (q.get('requireCookie') && !(req.headers.cookie ?? '').includes(q.get('requireCookie'))) {
      return send(req, res, Buffer.from('forbidden: missing cookie'), { status: 403, type: 'text/plain' })
    }
    const speed = Number(q.get('speed')) || 0
    res.setHeader('Accept-Ranges', 'bytes')
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    if (!range) return send(req, res, buffer, { type, speed, headers })

    const start = Number(range[1])
    const end = range[2] ? Math.min(Number(range[2]), buffer.length - 1) : buffer.length - 1
    if (start > end || start >= buffer.length) {
      res.setHeader('Content-Range', `bytes */${buffer.length}`)
      return send(req, res, Buffer.alloc(0), { status: 416 })
    }
    const slice = buffer.subarray(start, end + 1)
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${buffer.length}`)
    res.setHeader('Content-Type', type)
    res.setHeader('Content-Length', slice.length)
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
    record(req, res, { start, end })
    if (!speed) return res.end(slice)
    return writeThrottled(res, slice, speed)
  }

  function serveFile(req, res, path, type) {
    createReadStream(path)
      .on('open', () => {
        res.statusCode = 200
        res.setHeader('Content-Type', type)
        res.setHeader('Access-Control-Allow-Origin', '*')
        record(req, res)
      })
      .on('error', () => send(req, res, Buffer.from('not found'), { status: 404, type: 'text/plain' }))
      .pipe(res)
  }

  /** 两个源共用：期望值与请求记录，供测试脚本读取。 */
  function handleUtility(req, res) {
    const path = req.url.split('?')[0]
    if (path === '/__expected') {
      send(req, res, Buffer.from(JSON.stringify(expected)), { type: MIME['.json'] })
      return true
    }
    if (path === '/__requests') {
      const contains = new URL(req.url, 'http://x').searchParams.get('contains')
      const list = requests.filter((r) => !r.path.startsWith('/__') && (!contains || r.path.includes(contains)))
      send(req, res, Buffer.from(JSON.stringify(list)), { type: MIME['.json'] })
      return true
    }
    if (path === '/__reset') {
      requests.length = 0
      send(req, res, Buffer.from('ok'), { type: 'text/plain' })
      return true
    }
    if (path === '/__fake-model') {
      // 假的模型目录：与上面「假的源」那几个地址对应，文件大小必须完全一致
      send(req, res, Buffer.from(JSON.stringify({ id: 'fake', label: '假模型', hint: '', repo: 'fake-repo', files: [{ name: 'model.bin', size: interruptFile.length }, { name: 'tokens.txt', size: 7 }] })), { type: MIME['.json'] })
      return true
    }
    if (path === '/echo') {
      send(req, res, Buffer.from(JSON.stringify(req.headers)), { type: MIME['.json'] })
      return true
    }
    return false
  }

  const notFound = (req, res) => send(req, res, Buffer.from('not found'), { status: 404, type: 'text/plain' })

  /** 分片响应；不存在时返回 404。 */
  const segment = (req, res, data, type) =>
    data ? send(req, res, data, { type, headers: CORS }) : send(req, res, Buffer.alloc(0), { status: 404 })

  /* ------------------------------- 源 A：页面 ------------------------------- */

  let a = ''
  let b = ''

  const serverA = http.createServer(async (req, res) => {
    if (handleUtility(req, res)) return
    const path = req.url.split('?')[0]
    const html = (title, body, extraHead) => {
      // 给 127.0.0.1 种一个 Cookie，验证下载请求会带上浏览器会话里的 Cookie。
      res.setHeader('Set-Cookie', 'smoke=yes; Path=/')
      return send(req, res, Buffer.from(page(title, body, extraHead)), { type: MIME['.html'] })
    }
    const guard = encodeURIComponent(`${a}/fixtures/direct.html`)
    switch (path) {
      case '/':
        return html('测试站点首页', '<h1>测试站点首页</h1><p>这里没有任何视频。</p>')
      case '/session':
        return html('已登录', '<h1>欢迎回来</h1><a href="/logout">退出登录</a>')
      case '/fixtures/ai.html':
        return html('本机课程样例', `<main><div style="position:fixed;top:0;left:0;width:100%;height:10vh;z-index:10;cursor:pointer"
          onpointermove="document.getElementById('movement').textContent=(event.buttons?'drag ':'hover ')+Math.round(event.clientX)+','+Math.round(event.clientY)"
          onwheel="event.preventDefault();this.textContent='wheel '+Math.sign(event.deltaX)+','+Math.sign(event.deltaY)"
          oncontextmenu="event.preventDefault();this.textContent='right click'"
          ondblclick="this.textContent='double click'"
          onpointerdown="this.dataset.at=Date.now();this.dataset.sequence=event.isTrusted?'down':'synthetic'"
          onpointerup="this.dataset.held=Date.now()-Number(this.dataset.at);if(event.isTrusted)this.dataset.sequence+='-up'"
          onclick="this.textContent=Number(this.dataset.held)>300?'long press':'hit '+event.clientX+','+event.clientY+' '+this.dataset.sequence+(event.isTrusted?'-click':'-synthetic');this.dataset.sequence=''" ></div><h1>课程样例</h1><span id="movement" style="position:fixed;right:0;top:1px;pointer-events:none"></span><p>第一节 运动与画面</p>
          <input placeholder="课程名"><button onclick="document.querySelector('p').textContent='已选择 '+document.querySelector('input').value">选择课程</button>
          <video width="560" muted preload="auto" src="${b}/media/sample.mp4"></video>
          <a href="${b}/asr/lecture-faststart.mp4">课堂录音</a>
          <a href="${b}/fixtures/asr-hls/interrupted/index.m3u8">分片测试</a>
          <table><tr><th>课程</th><th>操作</th></tr>
          <tr><td>历史课</td><td><a href="/fixtures/links.html">观看</a></td></tr>
          <tr><td>新课程</td><td><a target="_blank" href="/fixtures/empty.html">观看</a></td></tr></table>
          <iframe width="420" height="260" src="${b}/fixtures/ai-player.html"></iframe>
          <section><h2>课程列表</h2>
          <article><h3>音乐</h3><button disabled>进入</button></article>
          <article><h3>绘画</h3><button aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">进入</button></article>
          </section>
          <div style="height:120vh"></div>
          <div aria-label="内层列表" style="height:135px;overflow:auto">
            <div style="height:600px"></div>
            <details><summary>展开选项</summary>
              <select aria-label="学期"><option>秋季</option><option>春季</option></select>
              <button onclick="this.textContent='内层已点击'">内层操作</button>
            </details>
          </div>
          <div style="position:relative;width:120px"><button>被遮挡</button><div style="position:absolute;inset:0;background:white"></div></div>
          <div onclick="this.textContent='div OK'">div test</div>
          <div id="shadow-host"></div>
          <script>document.getElementById('shadow-host').attachShadow({mode:'open'}).innerHTML =
            '<button onclick="this.textContent=\\'shadow OK\\'">shadow test</button>'</script>
          <canvas aria-label="canvas test" width="400" height="200" style="width:200px;height:100px"
            onclick="this.setAttribute('aria-label','canvas '+event.offsetX+','+event.offsetY)"></canvas>
          </main>`)
      case '/fixtures/login.html':
        return html('本地登录测试', `<form method="post" action="/session">
          <input id="account" autocomplete="username">
          <input id="secret" type="password" autocomplete="current-password">
          <button>登录</button></form>`)
      case '/fixtures/empty.html':
        return html('空白页', '<h1>空白页</h1><p>这个页面只有文字。</p>')
      case '/fixtures/direct.html':
        // 跨域资源默认只带来源、不带路径作 Referer；媒体请求也不采用 video 上的 referrerpolicy，
        // 所以要在页面级别声明，样本视频才能通过它自己的防盗链校验在页面里播出来。
        return html(
          '直链视频测试页',
          `<h1>直链视频</h1>
          <figure><figcaption>Sintel 预告片</figcaption>
            <video controls preload="metadata" title="Sintel Trailer 预告" poster="${b}/media/poster.png"
              src="${b}/media/sample.mp4?requireReferer=${guard}&amp;requireCookie=smoke%3Dyes"></video></figure>
          <figure><figcaption>小黄花</figcaption><video controls preload="auto" src="${b}/media/flower.mp4"></video></figure>
          <figure><figcaption>慢速样本</figcaption><video controls preload="none" title="慢速样本" src="${b}/media/slow.mp4?speed=600000"></video></figure>
          <p><a href="${b}/media/flower.mp4" title="花">下载 flower.mp4</a></p>`,
          '<meta name="referrer" content="no-referrer-when-downgrade">'
        )
      case '/fixtures/noise.ts':
        // 扩展名像视频切片，内容只是文本：不应被当成视频。
        return send(req, res, Buffer.from('this file only has a .ts extension\n'.repeat(50)), { type: 'text/plain' })
      case '/fixtures/links.html':
        return html(
          '视频链接测试页',
          `<h1>只有链接</h1>
          <p><a href="${b}/media/sample.mp4" title="样本视频：Sintel">Sintel 预告片 MP4</a></p>
          <p><a href="${b}/media/flower.mp4" download="flower-clip.mp4">flower-clip</a></p>
          <p><a href="${b}/fixtures/dash/manifest.mpd">DASH 清单</a></p>
          <p><a href="/fixtures/noise.ts">不是视频的 .ts 文件</a></p>`
        )
      case '/fixtures/dynamic.html':
        return html(
          '动态插入测试页',
          `<h1>稍后会出现视频</h1><div id="box"></div>
          <script>
            setTimeout(function () {
              var v = document.createElement('video')
              v.src = '${b}/media/flower.mp4'
              v.title = '动态插入的视频'
              v.controls = true
              document.getElementById('box').appendChild(v)
            }, 1500)
          </script>`
        )
      case '/fixtures/blob.html':
        return html(
          'blob 流测试页',
          `<h1>MediaSource 播放</h1>
          <video id="v" controls muted style="max-width:616px"></video>
          <script>
            fetch('${b}/media/blob-stream', { cache: 'no-store' }).then(function (r) { return r.arrayBuffer() }).then(function (buf) {
              var ms = new MediaSource()
              var v = document.getElementById('v')
              v.src = URL.createObjectURL(ms)
              ms.addEventListener('sourceopen', function () {
                ms.addSourceBuffer('video/mp4; codecs="avc1.4D401E,mp4a.40.2"').appendBuffer(buf)
              })
            })
          </script>`
        )
      case '/fixtures/hls.html':
        return html(
          'HLS 测试页',
          `<h1>HLS（hls.js）</h1>
          <video id="v" controls muted style="max-width:616px"></video>
          <script src="/vendor/hls.min.js"></script>
          <script>
            var video = document.getElementById('v')
            var url = '${b}/fixtures/hls/master.m3u8'
            if (window.Hls.isSupported()) {
              var hls = new Hls()
              hls.loadSource(url)
              hls.attachMedia(video)
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = url
            }
          </script>
          <p><a href="${b}/fixtures/hls/fmp4/index.m3u8">fMP4 版 HLS</a>
             <a href="${b}/fixtures/hls/range/index.m3u8">字节范围版 HLS</a></p>`
        )
      case '/fixtures/dash.html':
        return html(
          'DASH 测试页',
          `<h1>DASH（dash.js）</h1>
          <video id="v" controls muted style="max-width:616px"></video>
          <script src="/vendor/dash.all.min.js"></script>
          <script>
            var player = dashjs.MediaPlayer().create()
            player.initialize(document.getElementById('v'), '${b}/fixtures/dash/manifest.mpd', false)
          </script>
          <p><a href="${b}/fixtures/dash/manifest-av.mpd">带独立音轨的清单</a></p>`
        )
      case '/fixtures/download.html':
        return html(
          '网页下载测试页',
          '<h1>网页自己的下载</h1><p><a id="dl" href="/fixtures/file.zip" download>下载 file.zip</a></p>' +
            '<p><a id="dl2" href="/fixtures/interrupt.bin" download>下载 interrupt.bin</a></p>' +
            '<p><a id="dl3" href="/fixtures/slow.bin" download>下载 slow.bin</a></p>'
        )
      case '/fixtures/file.zip':
        return send(req, res, zip, { type: 'application/zip', headers: { 'Content-Disposition': 'attachment; filename="file.zip"' } })
      case '/fixtures/interrupt.bin':
        return interruptThenResume(req, res)
      case '/fixtures/slow.bin':
        return serveSlowly(req, res)
      case '/fixtures/expiring.html':
        // 模拟带时效播放地址的站点：每次播放先申请地址，再拿它去请求播放列表
        return html(
          '带时效地址的视频',
          `<h1>每次播放都会换一个地址</h1>
          <p><button id="play">播放</button> <span id="status"></span></p>
          <script>
            document.getElementById('play').onclick = function () {
              fetch('${b}/fixtures/hls/expiring/auth')
                .then(function (r) { return r.json() })
                .then(function (data) { return fetch(data.url) })
                .then(function (r) { document.getElementById('status').textContent = '播放列表 HTTP ' + r.status })
            }
          </script>`
        )
      case '/fixtures/asr.html':
        // 转写测试页：只有指向各种封装的链接，不需要真的播放。
        return html(
          '转写测试页',
          `<h1>可以转写的视频</h1>
          <p><a href="${b}/asr/lecture.mp4">索引在末尾的 MP4</a></p>
          <p><a href="${b}/fixtures/asr-hls/master.m3u8">多码率的 HLS</a></p>
          <p><a href="${b}/fixtures/asr-hls/enc/index.m3u8">加密的 HLS</a></p>
          <p><a href="${b}/fixtures/asr-dash/manifest.mpd">音视频分离的 DASH</a></p>`
        )
      case '/fixtures/iframe.html':
        // 第一个框架与顶层同源，第二个跨源：脚本必须在两种框架里都能运行。
        return html(
          '内嵌框架测试页',
          `<h1>视频和链接都在 iframe 里</h1>
          <iframe title="同源框架" src="/fixtures/links.html" width="800" height="200" style="border:1px solid #ccc"></iframe>
          <iframe title="跨域框架" src="${b}/fixtures/frame.html" width="420" height="120" style="border:1px solid #ccc"></iframe>`
        )
      case '/fixtures/newwindow.html':
        return html(
          '新窗口测试页',
          `<h1>会打开新标签页</h1>
          <p><a id="blank" target="_blank" href="/fixtures/links.html">在新标签页打开链接</a></p>
          <p><a id="popup" href="javascript:void(0)">window.open 打开弹窗</a></p>
          <script>
            document.getElementById('popup').onclick = function () {
              window.open('/fixtures/direct.html', '_blank', 'width=500,height=400')
            }
          </script>`
        )
      case '/fixtures/heavy.html':
        return html(
          '多请求页面',
          `<h1>很多普通请求</h1><script>
            for (var i = 0; i < 60; i++) fetch('/chunk?id=' + i + '.mp4.ts')
          </script>`
        )
      case '/fixtures/slowpage.html':
        await sleep(3000)
        return html('慢页面', '<h1>慢页面</h1>')
      case '/chunk':
        return send(req, res, Buffer.from('plain text chunk'), { type: 'text/plain' })
      default:
        if (path === '/vendor/hls.min.js') return serveFile(req, res, join(fixtures, 'vendor/hls.min.js'), MIME['.js'])
        if (path === '/vendor/dash.all.min.js') return serveFile(req, res, join(fixtures, 'vendor/dash.all.min.js'), MIME['.js'])
        if (path === '/favicon.ico') return send(req, res, poster, { type: MIME['.png'] })
        return notFound(req, res)
    }
  })

  /* ----------------------------- 源 B：跨域媒体 ----------------------------- */

  const playlistOf = (lines) => lines.join('\n') + '\n'
  const inf = tsSegments.map(() => '#EXTINF:9.97667,')

  const serverB = http.createServer(async (req, res) => {
    if (handleUtility(req, res)) return
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...CORS, 'Access-Control-Allow-Headers': 'range', 'Access-Control-Expose-Headers': '*' })
      return res.end()
    }
    const path = req.url.split('?')[0]

    const media = {
      '/media/sample.mp4': [sample, {}],
      '/media/flower.mp4': [flower, {}],
      '/media/slow.mp4': [slowStream, {}],
      '/media/blob-stream': [sample, { headers: CORS }]
    }[path]
    if (media) return serveMedia(req, res, media[0], req.url, media[1])
    if (path === '/media/poster.png') return send(req, res, poster, { type: MIME['.png'], headers: CORS })
    if(path==='/fixtures/ai-player.html'){
      return send(req,res,Buffer.from(page('embedded','<video width="390" preload="auto" muted src="/media/sample.mp4?iframe=ai"></video><button onclick="this.textContent=123">frame test</button>')),{type:MIME['.html']})
    }
    if (path === '/fixtures/frame.html') {
      // preload="none"：浏览器不会请求这个视频，只能靠注入脚本读 DOM 才能发现它。
      // 地址带上一个查询参数，避免与 links.html 里指向同一文件的链接合并成一条。
      return send(
        req,
        res,
        Buffer.from(
          page('跨域内嵌页', '<h1>跨域内嵌页</h1><video controls preload="none" title="跨域内嵌视频" src="/media/flower.mp4?embed=1"></video>')
        ),
        { type: MIME['.html'] }
      )
    }
    // 链接失效时很多站点会返回一个 200 的错误页，用来验证下载器能识别出「不是视频」。
    if (path === '/media/expired.mp4') return send(req, res, Buffer.from(page('链接已失效', '<h1>链接已失效</h1>')), { type: MIME['.html'] })
    if (path === '/media/private.mp4') return send(req, res, Buffer.from('nope'), { status: 403, type: 'text/plain' })

    const playlist = (lines) => send(req, res, Buffer.from(playlistOf(lines)), { type: MIME['.m3u8'], headers: CORS })

    /* -------------------------------- 转写测试 -------------------------------- */
    if (path.startsWith('/asr/')) {
      const data = asrFiles[path.slice('/asr/'.length)]
      return data ? serveMedia(req, res, data, req.url) : notFound(req, res)
    }
    if (path.startsWith('/fixtures/asr-hls/') && hasSpeech) {
      if (path === '/fixtures/asr-hls/master.m3u8') {
        // 高码率写在前面：转写只需要声音，应该挑码率最低的那一档。
        return playlist([
          '#EXTM3U',
          '#EXT-X-STREAM-INF:BANDWIDTH=2700000,RESOLUTION=1280x720,CODECS="avc1.64001e,mp4a.40.2"',
          'high/index.m3u8',
          '#EXT-X-STREAM-INF:BANDWIDTH=90000,RESOLUTION=320x180,CODECS="avc1.64001e,mp4a.40.2"',
          'low/index.m3u8'
        ])
      }
      const [, variant, file] = /^\/fixtures\/asr-hls\/([^/]+)\/(.+)$/.exec(path) ?? []
      const numbered = /^seg(\d+)\.ts$/.exec(file ?? '')
      if(variant==='interrupted'){
        if(file==='index.m3u8')return playlist(['#EXTM3U','#EXT-X-TARGETDURATION:14',...[0,1,2].flatMap(i=>['#EXTINF:13.68,','seg'+i+'.ts']),'#EXT-X-ENDLIST'])
        if(file==='seg1.ts'&&brokenRequests++<3)return send(req,res,Buffer.from('temporary'),{status:500,headers:CORS})
        if(numbered)return segment(req,res,Buffer.concat(tsParts('lecture-low.ts')),MIME['.ts'])
      }
      if (variant === 'low' || variant === 'high') {
        const parts = tsParts(`lecture-${variant}.ts`)
        if (file === 'index.m3u8') {
          return playlist(['#EXTM3U', '#EXT-X-TARGETDURATION:4', ...parts.flatMap((_, i) => ['#EXTINF:3.42,', `seg${i}.ts`]), '#EXT-X-ENDLIST'])
        }
        if (numbered && parts[Number(numbered[1])]) return segment(req, res, parts[Number(numbered[1])], MIME['.ts'])
      }
      if (variant === 'enc') {
        // 与低码率是同一份内容，用 AES-128 加密（显式 IV）。
        const parts = tsParts('lecture-low.ts')
        if (file === 'index.m3u8') {
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:4',
            '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x000102030405060708090a0b0c0d0e0f',
            ...parts.flatMap((_, i) => ['#EXTINF:3.42,', `seg${i}.ts`]),
            '#EXT-X-ENDLIST'
          ])
        }
        if (file === 'key.bin') return send(req, res, key, { headers: CORS })
        if (numbered && parts[Number(numbered[1])]) return segment(req, res, encryptSegment(parts[Number(numbered[1])], explicitIv), MIME['.ts'])
      }
    }
    if (path.startsWith('/fixtures/asr-dash/') && hasSpeech) {
      const tracks = { v1: fmp4Parts('video.mp4'), a1: fmp4Parts('audio.mp4') }
      if (path === '/fixtures/asr-dash/manifest.mpd') {
        // 音频和视频各是一路：转写只需要音频，视频那一轨的分片不应该被请求。
        const template =
          '<SegmentTemplate timescale="1000" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg$Number%03d$.m4s" startNumber="1"><SegmentTimeline><S t="0" d="3500" r="3"/></SegmentTimeline></SegmentTemplate>'
        const mpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT14S" profiles="urn:mpeg:dash:profile:isoff-live:2011">
  <Period>
    <AdaptationSet mimeType="video/mp4" contentType="video">${template}
      <Representation id="v1" bandwidth="100000" width="320" height="180" codecs="avc1.64001e"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" contentType="audio" lang="en">${template}
      <Representation id="a1" bandwidth="48000" codecs="mp4a.40.2" audioSamplingRate="16000"/>
    </AdaptationSet>
  </Period>
</MPD>`
        return send(req, res, Buffer.from(mpd), { type: MIME['.mpd'], headers: CORS })
      }
      const m = /^([va]\d)\/(init\.mp4|seg(\d+)\.m4s)$/.exec(path.slice('/fixtures/asr-dash/'.length))
      const track = m ? tracks[m[1]] : undefined
      if (!track) return notFound(req, res)
      return segment(req, res, m[2] === 'init.mp4' ? track.init : track.segments[Number(m[3]) - 1], m[2] === 'init.mp4' ? 'video/mp4' : MIME['.m4s'])
    }
    if (path === '/fixtures/hls/master.m3u8') {
      // 主清单放在变体目录的上一级，变体地址按相对路径解析。
      // 故意把低码率变体写在前面：选择器应按分辨率 / 码率排序，而不是按书写顺序。
      return playlist([
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=408000,RESOLUTION=320x180,CODECS="avc1.64001e,mp4a.40.2"',
        'enc-iv/index.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=816000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"',
        'plain/index.m3u8'
      ])
    }

    const hls = /^\/fixtures\/hls\/([^/]+)\/(.+)$/.exec(path)
    if (hls) {
      const [, variant, file] = hls

      if (variant === 'faulty') {
        // 第 3 个分片连续 4 次请求都失败（正好耗尽下载器的自动重试），之后才正常：
        // 用来验证分片任务报错后能从断点继续，且只补下缺失的那个分片。
        if (file === 'index.m3u8') {
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:10',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            ...tsSegments.flatMap((_, i) => [inf[i], `fileSequence${i}.ts`]),
            '#EXT-X-ENDLIST'
          ])
        }
        const m = /^fileSequence(\d+)\.ts$/.exec(file)
        if (m) {
          const index = Number(m[1])
          if (index === 2) {
            const failures = (faultyFailures.get(index) ?? 0) + 1
            faultyFailures.set(index, failures)
            if (failures <= 4) return send(req, res, Buffer.from('try again later'), { status: 503, type: 'text/plain' })
          }
          return segment(req, res, tsSegments[index], MIME['.ts'])
        }
      }
      if (variant === 'expiring') {
        const token = new URL(req.url, 'http://x').searchParams.get('token')
        if (file === 'auth') {
          // 播放器每次播放前先在这里换一个授权地址
          expiringToken++
          expiringBudget = 3
          return send(
            req,
            res,
            Buffer.from(JSON.stringify({ code: '0000', url: `${b}/fixtures/hls/expiring/index.m3u8?token=${expiringToken}` })),
            { type: MIME['.json'], headers: CORS }
          )
        }
        // 播放列表只认最新的令牌；分片另外还受剩余额度限制，额度用完就是地址过期后的样子。
        if (token !== String(expiringToken)) {
          return send(req, res, Buffer.from('forbidden: expired'), { status: 403, type: 'text/plain', headers: CORS })
        }
        if (file !== 'index.m3u8' && expiringBudget <= 0) {
          // 额度用完的拒绝晚一点返回：让同时发出的、还能成功的那几个分片先传完，
          // 否则下载器一看到失败就会中止它们，测试就没法准确断言「哪些分片已经下好」。
          await sleep(500)
          return send(req, res, Buffer.from('forbidden: quota exhausted'), { status: 403, type: 'text/plain', headers: CORS })
        }
        if (file === 'index.m3u8') {
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:10',
            ...tsSegments.flatMap((_, i) => [inf[i], `fileSequence${i}.ts?token=${expiringToken}`]),
            '#EXT-X-ENDLIST'
          ])
        }
        const m = /^fileSequence(\d+)\.ts$/.exec(file)
        if (m) {
          expiringBudget--
          return segment(req, res, tsSegments[Number(m[1])], MIME['.ts'])
        }
      }
      if (variant === 'expired') {
        // 播放地址带时效签名的站点，地址过期后就是这样拒绝的。
        return send(req, res, Buffer.from('forbidden: link expired'), { status: 403, type: 'text/plain' })
      }
      if (variant === 'plain') {
        if (file === 'index.m3u8') {
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:10',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            ...tsSegments.flatMap((_, i) => [inf[i], `fileSequence${i}.ts`]),
            '#EXT-X-ENDLIST'
          ])
        }
        const m = /^fileSequence(\d+)\.ts$/.exec(file)
        if (m) return segment(req, res, tsSegments[Number(m[1])], MIME['.ts'])
      }
      if (variant === 'enc' || variant === 'enc-iv') {
        const bucket = encrypted[variant]
        if (file === 'index.m3u8') {
          const keyLine =
            variant === 'enc'
              ? '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x000102030405060708090a0b0c0d0e0f'
              : '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"'
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:10',
            `#EXT-X-MEDIA-SEQUENCE:${variant === 'enc' ? 0 : mediaSequence}`,
            '#EXT-X-PLAYLIST-TYPE:VOD',
            keyLine,
            ...tsSegments.flatMap((_, i) => [inf[i], `seg${i}.ts`]),
            '#EXT-X-ENDLIST'
          ])
        }
        if (file === 'key.bin') return send(req, res, key, { headers: CORS })
        const m = /^seg(\d+)\.ts$/.exec(file)
        if (m) return segment(req, res, bucket[Number(m[1])], MIME['.ts'])
      }
      if (variant === 'fmp4') {
        if (file === 'index.m3u8') {
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:1',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            '#EXT-X-MAP:URI="init.mp4"',
            ...sampleTrack.segments.flatMap((_, i) => ['#EXTINF:1.0,', `seg${i}.m4s`]),
            '#EXT-X-ENDLIST'
          ])
        }
        if (file === 'init.mp4') return send(req, res, sampleTrack.init, { type: 'video/mp4', headers: CORS })
        const m = /^seg(\d+)\.m4s$/.exec(file)
        if (m) return segment(req, res, sampleTrack.segments[Number(m[1])], MIME['.m4s'])
      }
      if (variant === 'range') {
        // 所有 TS 切片拼成一个文件，再按字节范围切回去；第二个起省略 offset，表示紧接上一段。
        if (file === 'index.m3u8') {
          return playlist([
            '#EXTM3U',
            '#EXT-X-TARGETDURATION:10',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            ...tsSegments.flatMap((seg, i) => [inf[i], `#EXT-X-BYTERANGE:${seg.length}${i === 0 ? '@0' : ''}`, 'all.ts']),
            '#EXT-X-ENDLIST'
          ])
        }
        if (file === 'all.ts') return send(req, res, plainTs, { type: MIME['.ts'], headers: CORS })
      }
    }

    /* ------------------------------ 模型下载（假的源） ------------------------------ */
    // 用来测应用的模型下载逻辑：第一个源永远 404；第二个源第一次只给一半就断开，带 Range 再来才给剩下的。
    if (path.startsWith('/models/source-a/')) return send(req, res, Buffer.from('not here'), { status: 404, type: 'text/plain' })
    if (path === '/models/source-b/csukuangfj/fake-repo/resolve/main/model.bin') return interruptThenResume(req, res)
    if (path === '/models/source-b/csukuangfj/fake-repo/resolve/main/tokens.txt') {
      return send(req, res, Buffer.from('<unk> 0'), { type: 'text/plain' })
    }

    const dash = /^\/fixtures\/dash\/(.+)$/.exec(path)
    if (dash) {
      const file = dash[1]
      const tracks = { v1: sampleTrack, v2: flowerTrack, a1: flowerTrack }
      if (file === 'manifest.mpd' || file === 'manifest-av.mpd') {
        const template =
          '<SegmentTemplate timescale="1" duration="1" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg$Number%03d$.m4s" startNumber="1"/>'
        const video = `<AdaptationSet mimeType="video/mp4" contentType="video">${template}
          <Representation id="v1" bandwidth="900000" width="640" height="360" codecs="avc1.64001e"/>
          <Representation id="v2" bandwidth="450000" width="320" height="180" codecs="avc1.64001e"/>
        </AdaptationSet>`
        // 带命名空间前缀与自闭合写法，确认解析器不依赖某一种序列化风格。
        const audio = file.endsWith('-av.mpd')
          ? `<AdaptationSet mimeType="audio/mp4" contentType="audio" lang="und">${template}
              <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2" />
            </AdaptationSet>`
          : ''
        const mpd = `<?xml version="1.0" encoding="UTF-8"?>
<!-- 本地生成的测试清单 -->
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="urn:mpeg:dash:schema:mpd:2011 DASH-MPD.xsd" type="static" mediaPresentationDuration="PT10S" profiles="urn:mpeg:dash:profile:isoff-live:2011">
  <ProgramInformation><Title>Smoke &amp; DASH</Title></ProgramInformation>
  <Period>${video}${audio}</Period>
</MPD>`
        return send(req, res, Buffer.from(mpd), { type: MIME['.mpd'], headers: CORS })
      }
      const m = /^([va]\d)\/(init\.mp4|seg(\d+)\.m4s)$/.exec(file)
      const track = m ? tracks[m[1]] : undefined
      if (!track) return notFound(req, res)
      const data = m[2] === 'init.mp4' ? track.init : track.segments[Number(m[3]) - 1]
      return segment(req, res, data, m[2] === 'init.mp4' ? 'video/mp4' : MIME['.m4s'])
    }

    return notFound(req, res)
  })

  await new Promise((resolve) => serverA.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => serverB.listen(0, '127.0.0.1', resolve))
  a = `http://127.0.0.1:${serverA.address().port}`
  b = `http://127.0.0.1:${serverB.address().port}`

  return {
    a,
    b,
    expected,
    requests,
    close: () =>
      new Promise((resolve) => {
        serverA.closeAllConnections()
        serverB.closeAllConnections()
        serverA.close(() => serverB.close(resolve))
      })
  }
}

const normalize = (path) => (process.platform === 'win32' ? path.toLowerCase() : path)
const isMain = !!process.argv[1] && normalize(resolve(process.argv[1])) === normalize(fileURLToPath(import.meta.url))
if (isMain) {
  const server = await startTestServer()
  console.log(JSON.stringify({ a: server.a, b: server.b }))
}
