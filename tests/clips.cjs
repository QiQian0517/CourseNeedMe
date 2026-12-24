// Run the compiled dev app in a fresh profile. Never attach to a running browser.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http')
const wait = require('node:timers/promises').setTimeout
process.env.VD_SMOKE_USERDATA = fs.mkdtempSync(path.join(app.getPath('temp'), 'cnm-clips-'))
const dir = process.env.VD_SMOKE_USERDATA
require('../out/main/index.js')
let ui,
  server,
  calls = 0,
  images = 0,
  bytes = 0
async function main() {
  let send
  await app.whenReady()
  for (let i = 0; i < 120; i++) {
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('index.html'))
    if (w && (await w.webContents.executeJavaScript('!!window.api'))) {
      send = (...args) => w.webContents.executeJavaScript('window.api.send(...' + JSON.stringify(args) + ')')
      ui = (...args) => w.webContents.executeJavaScript('window.api.invoke(...' + JSON.stringify(args) + ')')
      break
    }
    await wait(150)
  }
  assert(ui, 'dev window')
  await require('./skip-initial-review.cjs')(ui)
  const ai = await ui('ai.change', 'start', 0)
  const token = fs.readFileSync(
    path.join(
      dir,
      fs.readdirSync(dir).find((n) => /^ai-.*\.token$/.test(n)),
    ),
    'utf8',
  )
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const base = ai.url + '/api/v1/tools'
  let tab
  const raw = async (name, data = {}) => {
    const res = await fetch(base + '/' + name, { method: 'POST', headers, body: JSON.stringify(data) })
    const body = await res.text()
    calls++
    bytes += Buffer.byteLength(body)
    const value = JSON.parse(body)
    if (value?.jpeg) images++
    if (!res.ok) throw Error(name + ' ' + body.slice(0, 300))
    return value
  }
  await raw('browser_tabs')
  const { instructions } = await (await fetch(ai.url + '/')).json()
  assert(instructions.includes('优先语音识别') && instructions.includes('video_clip'))
  const bin = require('ffmpeg-static')
  const ff = (...args) =>
    require('node:child_process').execFileSync(bin, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
      cwd: dir,
      windowsHide: true,
    })
  ff(
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=480x270:rate=25:duration=14',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=14',
    '-af',
    "volume=enable='lt(t,9)':volume=0",
    '-vf',
    "drawbox=enable='lt(t,9)':x=0:y=0:w=iw:h=ih:color=black:t=fill",
    '-c:v',
    'libx264',
    '-g',
    '25',
    '-c:a',
    'aac',
    'source.mp4',
  )
  ff('-i', 'source.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', 'stream.m3u8')
  ff('-i', 'source.mp4', '-c', 'copy', '-f', 'dash', '-seg_duration', '2', 'split.mpd')
  let ignoreRange = false
  const ranges = [],
    requested = []
  server = http.createServer((req, res) => {
    const file = path.basename(req.url)
    const type = {
      '.mp4': 'video/mp4',
      '.ts': 'video/mp2t',
      '.m3u8': 'application/vnd.apple.mpegurl',
      '.mpd': 'application/dash+xml',
      '.m4s': 'video/iso.segment',
    }[path.extname(file)]
    if (!type) {
      res.setHeader('Content-Type', 'text/html')
      return res.end(
        '<video controls src="/source.mp4"></video><video src="/stream.m3u8"></video><video src="/split.mpd"></video>',
      )
    }
    requested.push(file)
    const data = fs.readFileSync(path.join(dir, file)),
      m = req.headers.range?.match(/^bytes=(\d+)-(\d*)/)
    res.setHeader('Content-Type', type)
    if (m && !ignoreRange) {
      const start = +m[1],
        end = Math.min(data.length - 1, m[2] ? +m[2] : data.length - 1)
      ranges.push([start, end])
      res.writeHead(206, {
        'Content-Range': 'bytes ' + start + '-' + end + '/' + data.length,
        'Content-Length': end - start + 1,
      })
      return res.end(data.subarray(start, end + 1))
    }
    res.end(data)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await raw('browser_open', { url })
  await wait(1300)
  tab = (await raw('browser_tabs')).find((t) => t.active).id
  const run = (name, data) => raw(name, { tab, ...data })
  const { media } = await run('video_list')
  console.log(
    'sources',
    media.map((m) => m.kind),
  )
  const video_id = media.find((m) => m.kind === 'file').id
  const baseArgs = { start: 8, end: 10, video_id }
  async function clip(name, params) {
    const { id } = await run(name, { ...baseArgs, ...params })
    for (let k = 0; k < 120; k++) {
      await wait(160)
      const j = await run('clip_status', { id })
      if (['reading', 'encoding'].includes(j.state)) continue
      assert.equal(j.state, 'ready', JSON.stringify(j))
      assert(j.bytes <= (params.maxBytes ?? 52428800))
      assert(Math.abs(j.duration - 2) < 0.16, JSON.stringify(j))
      const info = require('node:child_process').spawnSync(bin, ['-hide_banner', '-i', j.path], {
        encoding: 'utf8',
        windowsHide: true,
      }).stderr
      console.log(j.mime, j.strategy, j.bytes, info.match(/Duration: [\d:.]+/)?.[0])
      assert(/Duration: 00:00:0[12]\./.test(info))
      assert.equal(info.includes('Audio:'), params.audio !== false)
      assert.equal(info.includes('Video:'), name === 'video_clip')
      if (params.width)
        assert(info.includes(params.width + 'x' + params.height) && info.includes(params.fps + ' fps'), info)
      ff('-xerror', '-i', j.path, '-f', 'null', '-')
      const target = 9 - (params.start ?? baseArgs.start)
      if (params.audio !== false) {
        const pcm = ff('-i', j.path, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1')
        let start = 0
        while (start < pcm.length && Math.abs(pcm.readInt16LE(start)) < 400) start += 2
        assert(Math.abs(start / 16000 - target) < 0.13, 'audio onset ' + start / 16000 + ' expected ' + target)
      }
      if (name === 'video_clip') {
        const pixels = ff(
          '-i',
          j.path,
          '-an',
          '-vf',
          'fps=25,scale=16:16',
          '-pix_fmt',
          'gray',
          '-f',
          'rawvideo',
          'pipe:1',
        )
        const onset = Math.floor(pixels.findIndex((v) => v > 60) / 256) / 25
        assert(Math.abs(onset - target) < 0.23, 'video onset ' + onset + ' expected ' + target)
      }
      return j
    }
    throw Error('clip timeout')
  }
  requested.length = ranges.length = 0
  const movie = await clip('video_clip', {
    width: 320,
    height: 180,
    fps: 10,
    bitrate: 600,
    audioBitrate: 64,
    maxBytes: 250000,
  })
  assert.equal(movie.strategy, 'mp4-range')
  assert(ranges.reduce((s, [x, y]) => s + y - x + 1, 0) < fs.statSync(path.join(dir, 'source.mp4')).size)
  assert.equal((await fetch(movie.url)).status, 401)
  const res = await fetch(movie.url, { headers })
  assert.equal(res.status, 200)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), fs.readFileSync(movie.path))
  await clip('video_clip', { audio: false, height: 144 })
  const scaled = await clip('video_clip', {
    start: 8.36,
    end: 10.36,
    width: 256,
    height: 256,
    bitrate: 1800,
    audioBitrate: 64,
    fps: 5,
    maxBytes: 108000,
  })
  assert(scaled.bitrate < 1800)
  await run('clip_clear', { id: scaled.id })
  for (const format of ['mp3', 'm4a', 'wav'])
    await clip('audio_clip', format === 'wav' ? { format } : { format, bitrate: 96 })
  for (const kind of ['hls', 'dash']) {
    requested.length = 0
    await clip('video_clip', {
      start: 8.36,
      end: 10.36,
      video_id: media.find((m) => m.kind === kind).id,
      width: 320,
      height: 180,
      fps: 10,
    })
    console.log('requested', requested.slice(0, 10))
    if (kind === 'hls') assert(!requested.includes('stream0.ts'))
  }
  await assert.rejects(() => run('video_clip', { ...baseArgs, end: 7 }), /INVALID_ARGUMENT/)
  await run('clip_clear', { id: movie.id })
  assert.equal((await fetch(movie.url, { headers })).status, 404)
  await run('clip_clear', {})
  ignoreRange = true
  const fallback = await clip('video_clip', { width: 320, height: 180, fps: 10 })
  assert.equal(fallback.strategy, 'file-fallback')
  ignoreRange = false
  ff('-i', 'source.mp4', '-c', 'copy', '-movflags', '+faststart', 'fast.mp4')
  fs.copyFileSync(path.join(dir, 'fast.mp4'), path.join(dir, 'source.mp4'))
  const fast = await clip('video_clip', { width: 320, height: 180, fps: 10 })
  assert.equal(fast.strategy, 'mp4-range')
  const pending = await run('video_clip', { ...baseArgs, start: 0, end: 13 })
  await run('clip_cancel', { id: pending.id })
  assert.equal((await run('clip_status', { id: pending.id })).state, 'cancelled')
  await ui('extensions.set', 'video', false)
  const names = (await (await fetch(base + '?compact=1', { headers })).json()).map((t) => t.name)
  assert(!names.some((n) => n.startsWith('clip_') || n === 'audio_clip' || n === 'video_clip'))
  await wait(500)
  assert(!fs.existsSync(movie.path))
  assert(!fs.existsSync(fast.path))
  assert.equal((await fetch(fast.url, { headers })).status, 404)
}
const timeout = setTimeout(() => app.exit(2), 150000)
main()
  .then(() => console.log('PASS', 'clips', { calls, images, bytes }))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    clearTimeout(timeout)
    if (ui) await ui('ai.change', 'stop').catch(() => {})

    server?.close()
    app.exit(process.exitCode || 0)
  })
