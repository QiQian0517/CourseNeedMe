// Run the compiled dev app in a fresh profile. Never attach to a running browser.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http')
const wait = require('node:timers/promises').setTimeout
process.env.VD_SMOKE_USERDATA = fs.mkdtempSync(path.join(app.getPath('temp'), 'cnm-drawing-'))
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
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(`<style>body{margin:0}svg,canvas{position:absolute;inset:0}input{position:absolute;top:350px}</style>
 <canvas width=600 height=300></canvas><svg width="600" height="300"><rect width="600" height="300" fill="transparent"/></svg>
 <input aria-label="Width" type=number min=10 max=800>
 <script>
 window.log=[]
 const ctx=document.querySelector('canvas').getContext('2d')
 ctx.lineWidth=5;ctx.strokeStyle='#1064ec'
 const svg=document.querySelector('svg')
 svg.onpointerdown=e=>{svg.setPointerCapture(e.pointerId);log.push(['down',e.clientX,e.clientY]);ctx.beginPath();ctx.moveTo(e.clientX,e.clientY)}
 svg.onpointermove=e=>{if(e.buttons){log.push(['move',e.clientX,e.clientY]);ctx.lineTo(e.clientX,e.clientY);ctx.stroke()}}
 svg.onpointerup=e=>{log.push(['up',e.clientX,e.clientY]);ctx.lineTo(e.clientX,e.clientY);ctx.stroke()}
 </script>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await raw('browser_open', { url })
  await wait(550)
  tab = (await raw('browser_tabs')).find((t) => t.active).id
  const page = require('electron')
    .webContents.getAllWebContents()
    .find((c) => c.getURL() === url)
  const js = (s) => page.executeJavaScript(s)
  const run = (name, data) => raw(name, { tab, ...data })
  await js(`document.body.insertAdjacentHTML('beforeend', '<div id="demo" style="position:fixed;inset:0;background:linear-gradient(110deg,#111a39 50%,#eff4ff 50%);font: bold 3vw sans-serif"><section style="position:absolute;left:13%;top:34%;color:white">CourseNeedMe<br><small style="color:#95ceff">Dark surface</small></section><section style="position:absolute;left:63%;top:55%;color:#243569">Light surface<br><button style="font: bold 18px sans-serif;background:#5846d8;color:white;border:0;border-radius:10px;padding:12px 30px">Continue →</button></section></div>')`)
  await wait(250)
  const demo = await run('browser_screenshot', { grid:true, width:1200 })
  const preview = Buffer.from(demo.jpeg,'base64')
  if (process.env.GRID_PREVIEW) fs.writeFileSync(process.env.GRID_PREVIEW,preview)
  const bitmap = require('electron').nativeImage.createFromBuffer(preview).toBitmap()
  const { width:w, height:h } = demo.image
  const grey = (x,y) => bitmap[4*(Math.floor(y)*w+Math.floor(x))+1]
  const d = demo.parts[0].destination
  assert(d.x>0 && d.y>0 && d.width+d.x===w && d.height+d.y===h)
  const line = d.y+Math.round(d.height/Math.min(10,Math.floor(d.height/42)))
  assert(grey(w*.15,line)>180 && grey(w*.85,line)<80,'contrast on both surfaces')
  await assert.rejects(()=>run('browser_screenshot',{grid:11}))
  const beforeImages=images
  const batch=await run('browser_sequence',{steps:[0,50].map(x=>({
    action:'browser_screenshot',captureOnly:true,region:{x,y:0,width:50,height:100,unit:'percent'}
  }))})
  assert(batch.ok)
  const ids=batch.results.map(r=>r.result.imageId)
  const extra=await raw('browser_open',{url:url+'second'})
  await wait(550)
  const second=require('electron').webContents.getAllWebContents().find(c=>c.getURL()===url+'second')
  await second.executeJavaScript("document.body.innerHTML='<div style=\"background:#294980;color:white;font:bold 60px sans-serif;text-align:center;padding:30vh 0\">Second tab</div>'")
  await wait(200)
  const other=await raw('browser_screenshot',{tab:extra.id,captureOnly:true})
  assert(other.cached && !other.jpeg && images===beforeImages)
  const overview=await raw('image_sheet',{imageIds:[demo.imageId,...ids,other.imageId],tileWidth:360})
  assert.equal(overview.items[3].tab,extra.id)
  assert.equal(overview.items[0].index,1)
  if(process.env.SHEET_PREVIEW)fs.writeFileSync(process.env.SHEET_PREVIEW,Buffer.from(overview.jpeg,'base64'))
  const full=await raw('image_get',{sheetId:overview.sheetId,index:1})
  assert.equal(full.jpeg===demo.jpeg,true)
  const detail=await raw('image_get',{imageId:ids[0],region:{x:10,y:10,width:100,height:80}})
  assert.deepEqual([detail.width,detail.height],[100,80])
  await assert.rejects(()=>raw('image_get',{sheetId:overview.sheetId,index:5}))
  await raw('browser_close',{tab:extra.id})
  await wait(300)
  await assert.rejects(()=>raw('image_get',{imageId:other.imageId}))
  await raw('browser_switch',{tab})
  await wait(300)
  assert((await raw('image_get',{sheetId:overview.sheetId,index:2})).jpeg)
  console.log('Cross-tab sheet, deferred captures, indexed retrieval, crop and cleanup passed')
  await js("document.querySelector('#demo').remove()")
  await wait(100)
  const input = async () => {
    const r = await run('page_locate', { query: 'Width' })
    return { snapshot: r.snapshot, id: r.elements[0].id }
  }
  await run('browser_click', await input())
  for (const key of '512') await run('keyboard_press', { keys: [key] })
  assert.equal(await js("document.querySelector('input').value"), '512')
  assert((await run('browser_type', { ...(await input()), text: '256' })).verified)
  const field = await input()
  await assert.rejects(() => run('browser_type', { ...field, text: '1000' }))
  assert.equal(await js("document.querySelector('input').value"), '256')
  console.log('Number focus, typing, aliases and validity passed')
  const cases = {
    polyline: [
      [50, 60],
      [90, 190],
      [150, 90],
    ],
    smooth: [
      [80, 110],
      [130, 50],
      [180, 190],
      [220, 80],
    ],
    quadratic: [
      [240, 240],
      [300, 10],
      [360, 240],
    ],
    cubic: [
      [380, 120],
      [400, 10],
      [490, 280],
      [520, 120],
    ],
    arc: [
      [220, 120],
      [280, 60],
      [340, 120],
    ],
  }
  for (const [curve, points] of Object.entries(cases)) {
    await js('log.length=0')
    const result = await run('mouse_path', { curve, points, verify: true, record: true, durationMs: 400 })
    const log = await js('log')
    assert(result.changed && result.traceId, JSON.stringify(result))
    assert.deepEqual(log[0], ['down', ...points[0]])
    assert.deepEqual(log.at(-1), ['up', ...points.at(-1)])
    assert.equal(log.filter((e) => e[0] === 'down').length, 1)
    assert.equal(log.filter((e) => e[0] === 'up').length, 1)
    assert(log.length > 5)
    if (curve === 'arc') assert(Math.abs(Math.min(...log.map((e) => e[2])) - 60) < 4)
    console.log(curve, result.samples, log.length)
  }
  await js('log.length=0')
  const arcPath = (points) => run('mouse_path', { points, curve: 'arc' })
  await assert.rejects(() =>
    arcPath([
      [1, 1],
      [2, 2],
      [3, 3],
    ]),
  )
  await assert.rejects(() =>
    arcPath([
      [1, 2],
      [3, 4],
    ]),
  )
  await run('mouse_path', {
    points: [
      [10, 10],
      [20, 20],
    ],
    unit: 'percent',
    mode: 'move',
  })
  assert.equal(await js('log.length'), 0)
  const shot = await run('browser_screenshot', { grid: 4, region: { x: 20, y: 20, width: 240, height: 200 } })
  const {x:ox,y:oy} = shot.parts[0].destination
  await assert.rejects(()=>run('mouse_move',{imageId:shot.imageId,x:ox-1,y:oy+20}))
  const sheet = await run('browser_screenshot',{grid:true,regions:Array(4).fill({x:0,y:0,width:200,height:120})})
  const last = sheet.parts[3].destination
  assert(last.x>=200+2*ox && last.y>=120+2*oy)
  const square = await run('mouse_path', {
    imageId: shot.imageId,
    points: [
      [ox+10, oy+10],
      [ox+110, oy+10],
      [ox+110, oy+110],
    ],
    closed: true,
  })
  assert.equal(square.x, 30)
  assert.deepEqual(await js('log.at(-1)'), ['up', 30, 30])
  await js('log.length=0')
  await assert.rejects(
    () => run('mouse_drag', { x: 55, y: 200, toX: 55, toY: 360, durationMs: 900 }),
    /INVALID_POINT/,
  )
  await wait(150)
  const stopped = await js('log')
  assert.equal(stopped.at(-1)[0], 'up')
  assert.deepEqual(stopped.at(-1).slice(1), stopped.at(-2).slice(1))
  const unchanged = await run('mouse_drag', { x: 230, y: 320, toX: 310, toY: 320, verify: true })
  assert.equal(unchanged.code, 'NO_VISUAL_CHANGE')
  const seq = await run('browser_sequence', {
    steps: [
      { action: 'mouse_drag', x: 230, y: 320, toX: 310, toY: 320, verify: true },
      { action: 'mouse_path', points: cases.polyline },
    ],
  })
  assert.equal(seq.failedStep, 0)
  await js('log.length=0')
  const drawing = assert.rejects(
    () => run('mouse_path', { points: cases.cubic, curve: 'cubic', durationMs: 3200 }),
    /PAUSED/,
  )
  for (let i = 0; i < 50 && (await js('log.length')) < 5; i++) await wait(40)
  assert((await js('log.length')) >= 5)
  await ui('ai.change', 'pause', 0)
  await drawing
  await wait(150)
  const paused = await js('log')
  assert.equal(paused.at(-1)[0], 'up')
  assert.deepEqual(paused.at(-1).slice(1), paused.at(-2).slice(1))
  await ui('ai.change', 'resume', 0)
  await wait(300)
  assert.deepEqual(await js('log'), paused)
  await js("document.body.insertAdjacentHTML('beforeend','<input type=password>')")
  await assert.rejects(() => run('mouse_path', { points: cases.polyline }))
  assert.deepEqual(await js('log'), paused)
  console.log('Pause without replay, protected page and sequence stop passed')
  console.log('Hover, invalid paths, crop mapping, close, interruption and no-op checks passed')
}
const timeout = setTimeout(() => app.exit(2), 150000)
main()
  .then(() => console.log('PASS', 'drawing', { calls, images, bytes }))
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
