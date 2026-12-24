// Run the compiled dev app in a fresh profile. Never attach to a running browser.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http')
const wait = require('node:timers/promises').setTimeout
process.env.VD_SMOKE_USERDATA = fs.mkdtempSync(path.join(app.getPath('temp'), 'cnm-record-'))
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
  await ui('extensions.set','spatial',true)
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
    res.end(`<style>body{margin:0}button{position:absolute;top:260px;width:120px;height:60px;background:orange}</style>
      <canvas width=400 height=220></canvas><button onclick="this.style.left='240px'">Move</button>
      <script>const c=document.querySelector('canvas').getContext('2d')
      setInterval(()=>{c.fillStyle='hsl('+Date.now()/10%360+',60%,40%)';c.fillRect(0,0,400,220);c.fillStyle='white';c.font='bold 25px Arial';c.fillText('CourseNeedMe',26,65);c.fillRect(26,170,348,3);c.beginPath();c.arc(26+(Date.now()%1500)*348/1500,171,12,0,Math.PI*2);c.fill()},40)
      </script>`)
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const url='http://127.0.0.1:'+server.address().port+'/'
  tab=(await raw('browser_open',{url})).id
  await wait(600)
  const page=require('electron').webContents.getAllWebContents().find(w=>w.getURL()===url)
  const js=code=>page.executeJavaScript(code,true)
  const run=(name,data={})=>raw(name,{tab,...data})
  const bin=require('ffmpeg-static')
  const done=async id=>{
    for(let i=0;i<70;i++){
      const r=await run('record_status',{id})
      if(r.state==='failed')throw Error(r.error)
      if(r.state==='ready')return run('record_result',{id})
      await wait(150)
    }
    throw Error('record timeout')
  }
  const noiseTab=(await raw('browser_open',{url:url+'other'})).id
  await wait(450)
  const noise=require('electron').webContents.getAllWebContents().find(w=>w.getURL()===url+'other')
  await noise.executeJavaScript("let ac=new AudioContext(),o=ac.createOscillator(),g=ac.createGain();o.frequency.value=900;g.gain.value=.05;o.connect(g);g.connect(ac.destination);o.start();true",true)
  await raw('browser_switch',{tab})
  await wait(300)
  await js("let ac=new AudioContext();let osc=ac.createOscillator();let gain=ac.createGain();gain.gain.value=.05;osc.connect(gain);gain.connect(ac.destination);osc.start();true")
  for(const [name,opts] of [['screen_record',{region:{x:0,y:0,width:400,height:220},width:320,height:180,fps:8}],
    ['screen_audio',{}],['screen_record',{audio:false,region:{x:0,y:0,width:50,height:50,unit:'percent'},duration:8}]]){
    const {id}=await run(name,{duration:1.6,...opts})
    if(opts.audio===false){
      await wait(650)
      await run('record_stop',{id})
    }
    const r=await done(id)
    const result=require('node:child_process').spawnSync(bin,['-hide_banner','-i',r.path,'-af','volumedetect','-f','null','-'],{encoding:'utf8'})
    const log=result.stderr
    console.log(name,r.elapsed,r.bytes,r.frames,log.match(/Video: .*/)?.[0],log.match(/max_volume: .*/)?.[0])
    assert.equal(result.status,0,log)
    assert.equal(log.includes('Video:'),name==='screen_record')
    assert.equal(log.includes('Audio:'),opts.audio!==false)
    if(opts.audio!==false)assert(Number(log.match(/max_volume: ([-.0-9]+)/)?.[1])>-60,log)
    if(opts.audio!==false){
      const pcm=require('node:child_process').execFileSync(bin,['-loglevel','error','-i',r.path,'-vn','-ac','1','-ar','8000','-f','s16le','-'])
      const energy=f=>{
        let re=0,im=0
        for(let i=0;i<pcm.length/2;i++){
          const angle=2*Math.PI*i*f/8000,v=pcm.readInt16LE(i*2)
          re+=v*Math.cos(angle);im+=v*Math.sin(angle)
        }
        return Math.hypot(re,im)
      }
      assert(energy(440)>10*energy(900),'other tab audio leakage')
    }
    if(opts.width)assert(log.includes('320x180'))
    if(opts.audio===false)assert(r.elapsed<4)
    assert.equal((await fetch(r.url)).status,401)
    assert.equal((await (await fetch(r.url,{headers})).arrayBuffer()).byteLength,r.bytes)
    await run('record_clear',{id})
    await wait(300)
    assert(!fs.existsSync(r.path))
  }
  await js("osc.stop();true")
  await noise.executeJavaScript("o.stop();true")
  const silent=await run('screen_record',{duration:1,width:320})
  const silentFile=await done(silent.id)
  assert(silentFile.bytes>500)
  await run('record_clear',{id:silent.id})
  const limited=await run('screen_frames',{duration:3,interval:.1,maxBytes:65536})
  await assert.rejects(()=>done(limited.id),/大小上限/)
  await run('record_clear',{id:limited.id})
  const switched=await run('screen_frames',{duration:8,interval:.1})
  await raw('browser_switch',{tab:noiseTab})
  await wait(250)
  await raw('browser_switch',{tab})
  assert.equal((await run('record_status',{id:switched.id})).state,'failed')
  await run('record_clear',{id:switched.id})
  console.log('Audio isolation, silent video, size limit and tab interruption passed')
  const target=await run('page_locate',{query:'Move'})
  const area={snapshot:target.snapshot,element:target.elements[0].id}
  const {id}=await run('screen_frames',{...area,duration:2.4,interval:.3})
  await run('browser_click',{snapshot:area.snapshot,id:area.element})
  await run('page_snapshot')
  const result=await done(id)
  assert(result.jpeg&&result.items[0].region.x!==result.items.at(-1).region.x,JSON.stringify(result.items))
  const one=await run('record_result',{id,index:2})
  assert(one.jpeg&&one.items.length===1)
  const canvasId=(await run('canvas_list'))[0].canvasId
  const canvas=await run('screen_frames',{canvasId,duration:.7,interval:.2})
  const canvasSheet=await done(canvas.id)
  assert.equal(canvasSheet.items[0].region.width,400)
  if(process.env.RECORD_PREVIEW)fs.writeFileSync(process.env.RECORD_PREVIEW,Buffer.from(canvasSheet.jpeg,'base64'))
  const all=await run('screen_frames',{duration:.6,interval:.2})
  assert((await done(all.id)).frames>=2)
  await assert.rejects(()=>run('screen_frames',{duration:200,interval:.1}))
  const interrupted=await run('screen_record',{audio:false,duration:8})
  await ui('ai.change','pause',0)
  assert.equal((await run('record_status',{id:interrupted.id})).state,'failed')
  await ui('ai.change','resume',0)
  await js("document.body.insertAdjacentHTML('beforeend','<input type=password>')")
  await assert.rejects(()=>run('screen_audio'))
  await assert.rejects(()=>run('screen_frames'))
  await ui('extensions.set','video',false)
  const list=await (await fetch(base,{headers})).text()
  assert(!list.includes('screen_record')&&!list.includes('record_status')&&list.includes('extension_video'))
  console.log('DOM tracking, live interaction, canvas, viewport, single frame, pause and protected page passed')
}
const timeout = setTimeout(() => app.exit(2), 150000)
main()
  .then(() => console.log('PASS', 'record', { calls, images, bytes }))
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
