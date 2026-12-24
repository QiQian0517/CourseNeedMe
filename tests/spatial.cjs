// Run the compiled dev app in a fresh profile. Never attach to a running browser.
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http')
const wait = require('node:timers/promises').setTimeout
const lifecycle = process.argv.includes('--lifecycle')
const dir = lifecycle
  ? process.env.VD_SMOKE_USERDATA
  : fs.mkdtempSync(path.join(app.getPath('temp'), 'cnm-spatial-'))
process.env.VD_SMOKE_USERDATA = dir
const structure = process.argv.includes('--structure')
const online = process.argv.includes('--pdb') || structure
require('../out/main/index.js')
let ui,
  server,
  otherOrigin,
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
  let tab, canvasId, sceneId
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
  if (lifecycle) {
    const phase = Number(process.argv.at(-1))
    const check = async (video, spatial) => {
      const disabled = (await ui('app.snapshot')).settings.disabledExtensions ?? []
      const list = await (await fetch(base + '?compact=1', { headers })).json()
      for (const [id, name, on] of [
        ['video', 'video_list', video],
        ['spatial', 'scene_query', spatial],
      ]) {
        assert.equal(!disabled.includes(id), on)
        assert.equal(
          list.some((t) => t.name === name),
          on,
        )
        assert.equal((await fetch(base + '/' + name, { headers })).ok, on)
      }
    }
    if (phase === 0) {
      for (const [v, s] of [
        [true, true],
        [true, false],
        [false, true],
        [false, false],
      ]) {
        await ui('extensions.set', 'video', v)
        await ui('extensions.set', 'spatial', s)
        await check(v, s)
      }
    } else if (phase === 1) {
      await check(false, false)
      await ui('extensions.set', 'spatial', true)
    } else await check(false, true)
    return
  }
  const call = async (name, data = {}) => raw(name, { tab, canvasId, sceneId, ...data })
  const inspect = async () => raw('canvas_inspect', { tab, canvasId })
  const write = async (name, data) => call(name, { expectedRevision: (await inspect()).revision, ...data })
  await raw('browser_tabs')
  if (!online) {
    server = http.createServer((req, res) => {
      if (req.url === '/babylon.js') {
        res.setHeader('Content-Type', 'text/javascript')
        return res.end(fs.readFileSync(require.resolve('babylonjs')))
      }
      if (req.url.startsWith('/three.')) {
        res.setHeader('Content-Type', 'text/javascript')
        return res.end(
          fs.readFileSync(path.resolve('node_modules/three/build', req.url.slice(1).replace(/[^\w.]/g, ''))),
        )
      }
      res.setHeader('Content-Type', 'text/html;charset=utf-8')
      if (req.url === '/outer')
        return res.end(
          '<body style="margin:0"><div style="width:150px;height:140px;overflow:auto"><div style="height:350px"></div><iframe src="/inner" style="border:3px solid;padding:2px;width:115px;height:110px"></iframe></div>',
        )
      if (req.url === '/inner')
        return res.end(
          '<body style="margin:0"><div style="height:108px;overflow:auto"><div style="height:290px"></div><canvas width="90" height="80" onclick="window.clicked=[event.offsetX,event.offsetY]"></canvas></div>',
        )
      if (req.url === '/frame')
        return res.end(
          '<body style="margin:0"><canvas width="110" height="90" onclick="window.clicked=[event.offsetX,event.offsetY]"></canvas>',
        )
      res.end(fs.readFileSync(path.join(__dirname, 'spatial.html')))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  }
  const url = online ? 'https://www.rcsb.org/3d-view/4HHB' : 'http://127.0.0.1:' + server.address().port + '/'
  await raw('browser_open', { url })
  await wait(online ? 4500 : 450)
  tab = (await raw('browser_tabs')).find((t) => t.active).id
  let canvases, info
  for (let i = 0; i < (online ? 100 : 20); i++) {
    await wait(600)
    try {
      canvases = await raw('canvas_list', { tab })
      for (const s of canvases.filter((c) => c.kind === 'canvas')) {
        canvasId = s.canvasId
        info = await inspect()
        if (online ? ['visual', 'structure-loci'].includes(info.adapter) : info.adapter === 'three') break
      }
      if (online ? ['visual', 'structure-loci'].includes(info?.adapter) : info?.adapter === 'three') break
    } catch (e) {
      if (i % 10 === 0) console.log(e.message)
    }
  }
  console.log('adapter', info?.adapter, info?.count, info?.rect)
  if (!online) assert.equal(info?.adapter, 'three')
  sceneId = info.sceneId
  const initial = online ? null : (await call('camera_get')).camera
  if (online) {
    // Test oracle only: read the viewer's actual camera, never pass it to the tool under test.
    const wc = require('electron')
      .webContents.getAllWebContents()
      .find((c) => c.getURL().startsWith(url))
    const pose = () =>
      wc.executeJavaScript(`(async()=>{
    if(typeof viewerPromise==='undefined')return null
    const p=(await viewerPromise).plugin
    const c=p.canvas3d?.camera.getSnapshot()
    if(!c||!c.radius||p.isBusy)return null
    return {position:c.position,target:c.target,radius:c.radius}
  })()`)
    let before
    for (let i = 0; i < 80; i++) {
      before = await pose()
      if (before) break
      await wait(650)
    }
    assert(before, 'viewer ready')
    await wait(1000)
    if (structure) {
      await wc.executeJavaScript(
        `(async()=>{const s=(await viewerPromise).plugin.canvas3d;s.webgl.gl.canvas.scrollIntoView({block:"center"})})()`,
      )
      await wait(600)
      info = await inspect()
      console.log('structural capabilities', info.adapter, info.count, info.capabilities)
      assert.equal(info.adapter, 'structure-loci')
      sceneId = info.sceneId
      await require('./spatial-structure.cjs')({
        call,
        write,
        inspect,
        pose,
        wc,
        images: () => images,
        shot: async () => {
          const s = await raw('canvas_snapshot', { tab, canvasId, reveal: true })
          fs.mkdirSync('tests/artifacts', { recursive: true })
          fs.writeFileSync('tests/artifacts/pdb-focus.jpg', Buffer.from(s.jpeg, 'base64'))
          return require('electron').nativeImage.createFromBuffer(Buffer.from(s.jpeg, 'base64'))
        },
      })
      return
    }
    const input = { tab, canvasId }
    const capture = async (stage) => {
      const shot = await raw('canvas_snapshot', { ...input, scale: 0.85, reveal: stage === 'before' })
      const buf = Buffer.from(shot.jpeg.split(',').pop(), 'base64')
      fs.mkdirSync('tests/artifacts', { recursive: true })
      fs.writeFileSync('tests/artifacts/pdb-' + stage + '.jpg', buf)
      return buf
    }
    // Force only a redraw as the test stimulus. Product instrumentation sees WebGL calls only.
    await wc.executeJavaScript(
      `(async()=>{const c=(await viewerPromise).plugin.canvas3d;window.nDraw=0;window.testDraw=setInterval(()=>{window.nDraw++;c.requestDraw(true)},50)})()`,
    )
    const gl = await raw('canvas_trace', {
      ...input,
      details: true,
      screenOnly: false,
      limit: 16,
      durationMs: 500,
    })
    console.log('redraw attempts', await wc.executeJavaScript('clearInterval(window.testDraw);window.nDraw'))
    console.log(
      'PDB render batches',
      gl.batches.length,
      'projected origins',
      gl.batches.filter((v) => v.originPercent).length,
      'calls',
      gl.counts,
    )
    assert.equal(gl.identity, 'unknown')
    console.log(
      'intermediate states',
      gl.states.length,
      'with coordinates',
      gl.states.filter((v) => v.offscreenNdc || v.tentativeOriginPercent).length,
    )
    assert(gl.batches.length + gl.states.length > 0, 'missing render observation')
    const start = await capture('before')
    const hover = await raw('canvas_find', {
      ...input,
      region: [15, 15, 70, 70],
      query: '4hhb',
      samples: 8,
      spacing: 12,
      waitMs: 420,
    })
    console.log(
      'PDB visible labels',
      hover.results.map((v) => v.label.slice(0, 120)),
    )
    assert(hover.results.some((v) => /4HHB.*\|\s*[A-D]\s*\|\s*[A-Z]{3}\s*\d+/i.test(v.label)))
    await wait(500)
    const anchor = hover.results[0]
    const baseline = await pose()

    const shift = await raw('canvas_reframe', {
      ...input,
      x: anchor.x,
      y: anchor.y,
      toX: anchor.x + (anchor.x > 50 ? -6 : 6),
      toY: anchor.y,
      handle: [45, 72],
      settleMs: 700,
    })
    console.log('PDB translation', shift)
    const translated = await pose()

    assert(Math.hypot(...translated.target.map((v, i) => v - baseline.target[i])) > 0.01)
    assert(shift.verified)
    const landed = shift.history.at(-1)
    const probe = await raw('canvas_probe', { ...input, points: [[landed.x, landed.y]], waitMs: 500 })
    const identity = anchor.label.slice(anchor.label.indexOf('4HHB'))
    const matched = probe.results[0].addedText.join(' ')
    console.log('PDB hover after pan', matched.slice(0, 130))
    assert(matched.includes(identity), 'The tracked point must still identify the original residue')
    const turnStart = await pose()
    const turned = await raw('canvas_orbit', {
      ...input,
      x: landed.x,
      y: landed.y,
      label: identity,
      handle: [44, 72],
      dx: 2,
      probes: 12,
      waitMs: 500,
      settleMs: 700,
    })
    console.log('PDB orbit', turned)
    const turnEnd = await pose()
    assert(turned.verified)
    const afterLabel = await wc.executeJavaScript('document.body.innerText')
    assert(afterLabel.includes(identity), 'The same label must remain visible after rotation')
    const direction = (p) => p.position.map((v, i) => v - p.target[i])
    const u = direction(turnStart),
      v = direction(turnEnd)
    const degrees =
      (Math.acos(
        Math.max(
          -1,
          Math.min(1, u.reduce((sum, e, i) => sum + e * v[i], 0) / (Math.hypot(...u) * Math.hypot(...v))),
        ),
      ) *
        180) /
      Math.PI
    console.log('PDB angular change in degrees', degrees, 'confirmed identity', identity)
    assert(degrees > 0.1)
    before = await pose()
    assert((await raw('canvas_gesture', { ...input, x: 46, y: 48, toX: 64, toY: 57, action: 'rotate' })).changed)
    await wait(650)
    const rotated = await pose()
    const difference = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]))
    const moved = difference(before.position, rotated.position)
    console.log('native camera movement', moved)
    assert(moved > 0.1)
    assert((await raw('canvas_gesture', { ...input, x: 50, y: 50, action: 'zoom', deltaY: -120 })).changed)
    await wait(800)
    const zoomed = await pose()
    const zoom = difference(zoomed.position, zoomed.target) - difference(rotated.position, rotated.target)
    console.log('native distance change', zoom)
    assert(Math.abs(zoom) > 0.02)
    const after = await capture('after')
    assert(!start.equals(after))
    return
  }
  const mcp = async (method, params = {}) => {
    const r = await fetch(ai.url + '/mcp', {
      method: 'POST',
      headers: { ...headers, Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    const b = await r.json()
    assert(b.result, JSON.stringify(b.error))
    return b.result
  }
  const invoke = async (name, args) => mcp('tools/call', { name, arguments: args })
  const advertised = async () => (await mcp('tools/list')).tools.map((t) => t.name)
  assert((await advertised()).includes('scene_query'))
  const discovered = JSON.parse((await invoke('canvas_list', { tab })).content[0].text)
  assert.equal(discovered.length, canvases.length)
  assert.equal(JSON.parse((await invoke('canvas_inspect', { tab, canvasId })).content[0].text).adapter, 'three')
  assert.equal(canvases.length, 8)
  const childId = canvases.find((c) => c.frameDepth === 1).canvasId
  assert.equal((await raw('canvas_inspect', { tab, canvasId: childId })).adapter, 'visual')
  await raw('canvas_gesture', { tab, canvasId: childId, action: 'click', x: 50, y: 50 })
  const framePage = require('electron')
    .webContents.getAllWebContents()
    .find((c) => c.getURL().startsWith(url))
  const clicked = await framePage.executeJavaScript('frames[0].clicked')
  assert(Math.abs(clicked[0] - 55) <= 2 && Math.abs(clicked[1] - 45) <= 2)
  const nested = canvases.find((c) => c.frameDepth === 2)
  assert.equal(nested.clip.height, 0)
  const nestedClick = (reveal = false) =>
    raw('canvas_gesture', { tab, canvasId: nested.canvasId, action: 'click', x: 50, y: 50, reveal })
  await assert.rejects(() => nestedClick(), /OCCLUDED/)
  await nestedClick(true)
  const nestedPosition = await framePage.executeJavaScript('frames[1].frames[0].clicked')
  assert(
    Math.abs(nestedPosition[0] - 45) <= 2 && Math.abs(nestedPosition[1] - 40) <= 2,
    JSON.stringify(nestedPosition),
  )
  await framePage.executeJavaScript(
    `frames[1].document.body.insertAdjacentHTML('beforeend','<div id="cover" style="position:fixed;inset:0;z-index:100;background:white"></div>')`,
  )
  await assert.rejects(() => nestedClick(), /OCCLUDED/)
  await framePage.executeJavaScript("frames[1].document.getElementById('cover').remove()")
  for (const zoom of [125, 150, 100]) {
    await raw('browser_viewport', { tab, zoom })
    await wait(200)
    await framePage.executeJavaScript('frames[0].clicked=null')
    await raw('canvas_gesture', { tab, canvasId: childId, action: 'click', x: 35, y: 40 })
    const point = await framePage.executeJavaScript('frames[0].clicked')
    assert(Math.abs(point[0] - 38.5) <= 2 && Math.abs(point[1] - 36) <= 2, JSON.stringify({ zoom, point }))
  }
  otherOrigin = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      `<body style="margin:0"><canvas width="90" height="80" style="cursor:crosshair" onclick="window.clicked=[event.offsetX,event.offsetY]" onpointermove="document.querySelector('output').textContent=event.offsetX<30?'West':'Center'"></canvas><output></output>`,
    )
  })
  await new Promise((resolve) => otherOrigin.listen(0, '127.0.0.1', resolve))
  const changedURL = 'http://127.0.0.1:' + otherOrigin.address().port + '/replacement'
  await framePage.executeJavaScript(
    `new Promise(resolve=>{const frame=frames[1].document.querySelector('iframe');frame.onload=()=>resolve(true);frame.src=${JSON.stringify(changedURL)}})`,
  )
  await assert.rejects(() => nestedClick(), /STALE/)
  const replacement = (await raw('canvas_list', { tab })).find((c) => c.frameDepth === 2)
  assert(replacement && replacement.canvasId !== nested.canvasId)
  await raw('canvas_gesture', { tab, canvasId: replacement.canvasId, action: 'click', x: 50, y: 50, reveal: true })
  const remote = framePage.mainFrame.framesInSubtree.find((f) => f.url === changedURL)
  const remoteHit = await remote.executeJavaScript('window.clicked')
  assert(Math.abs(remoteHit[0] - 45) <= 2 && Math.abs(remoteHit[1] - 40) <= 2)
  await remote.executeJavaScript("document.querySelector('output').textContent='Initial'")
  const childProbe = await raw('canvas_probe', {
    tab,
    canvasId: replacement.canvasId,
    points: [
      [20, 30],
      [55, 30],
    ],
  })
  assert.equal(childProbe.results[0].cursor, 'crosshair')
  assert(childProbe.results[0].addedText.includes('West'), JSON.stringify(childProbe))
  assert(childProbe.results[1].addedText.includes('Center'))
  await remote.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<input type=password>')")
  assert(!(await raw('canvas_list', { tab })).some((c) => c.frameDepth === 2))
  await assert.rejects(() => raw('canvas_inspect', { tab, canvasId: replacement.canvasId }), /STALE/)
  await assert.rejects(
    () => raw('canvas_probe', { tab, canvasId: replacement.canvasId, points: [[20, 30]] }),
    /STALE/,
  )
  await remote.executeJavaScript("document.querySelector('input').remove()")
  console.log('Nested scroll, parent occlusion, cross-origin replacement and protected frame passed')
  info = await inspect()
  const rows = await call('scene_query')
  const groups = await call('scene_query', { groupBy: 'kind', limit: 1 })
  assert.deepEqual(groups.groups, [{ key: 'mesh', count: 4 }])
  assert.equal(groups.other, 1)
  const id = (label) => rows.items.find((x) => x.label === label).id
  const ids = [id('target'), id('behind')]
  assert.equal((await call('scene_get', { ids })).items[0].position[0], 0)
  const report = (await call('scene_visibility', { ids })).items
  assert.equal(report[0].centerHit, id('blocker'))
  assert(!report[1].inFrustum && report[0].blockers.includes(id('blocker')))
  assert.equal((await call('scene_pick', { x: 50, y: 50 })).hits[0].id, id('blocker'))
  assert.equal(
    (await call('scene_raycast', { origin: [0, 0, 10], direction: [0, 0, -1] })).hits[0].id,
    id('blocker'),
  )
  const sampled = await call('scene_visibility', { ids: [id('target')], method: 'rays' })
  assert.equal(sampled.items[0].blockers[0].id, id('blocker'))
  assert.equal(sampled.items[0].visibleRatio, 0)
  await framePage.executeJavaScript(
    `window.renderTimer=setInterval(()=>{const {renderer,scene,camera}=courseNeedMeScene;renderer.render(scene,camera)},30);void 0`,
  )
  const glTrace = await raw('canvas_trace', { tab, canvasId, details: true, geometry: true, durationMs: 350 })
  await framePage.executeJavaScript('clearInterval(renderTimer)')
  assert.equal(glTrace.identity, 'unknown')
  assert(
    glTrace.batches.some((v) => v.originPercent?.[0] === 50 && v.originPercent[1] === 50),
    JSON.stringify(glTrace),
  )
  const actualBatch = glTrace.batches.find((v) => v.geometry && v.originPercent?.[0] > 55)
  assert(actualBatch, JSON.stringify(glTrace))
  const region = actualBatch.geometry.region
  assert(region[2] > 5 && region[3] > 5)
  const filteredPoints = await raw('canvas_regions', {
    tab,
    canvasId,
    region,
    color: '#f39812',
    limit: 1,
    tolerance: 20,
  })
  assert.equal(filteredPoints.picks.length, 1)
  const pick = filteredPoints.picks[0]
  assert.equal((await call('scene_pick', { x: pick.x, y: pick.y })).hits[0].id, id('side'))
  const sidePoint = (await call('scene_project', { ids: [id('side')] })).items[0]
  assert(glTrace.batches.some((v) => Math.abs(v.originPercent?.[0] - sidePoint.x) < 0.01))
  const mask = await call('scene_visibility', { ids: [id('target')], method: 'pixels' })
  assert(mask.items[0].verified && mask.items[0].visibleRatio === 0)
  const savedRev = (await inspect()).revision
  await framePage.executeJavaScript(`{
    const mat=courseNeedMeScene.scene.getObjectByName('blocker').material
    mat.transparent=true;mat.opacity=0.4;mat.depthWrite=false
  }`)
  const transmission = await call('scene_visibility', { ids: [id('target')], method: 'pixels' })
  assert.equal(transmission.items[0].method, 'alpha_depth_mask')
  assert(Math.abs(transmission.items[0].visibleRatio - 0.6) < 0.01, JSON.stringify(transmission))
  await assert.rejects(
    () => call('camera_focus', { ids: [id('target')], method: 'pixels', expectedRevision: savedRev }),
    /STALE/,
  )
  await assert.rejects(() => call('scene_visibility', { ids: [id('blocker')], method: 'pixels' }), /UNSUPPORTED/)
  await framePage.executeJavaScript(`{
    const mat=courseNeedMeScene.scene.getObjectByName('blocker').material
    mat.transparent=false;mat.opacity=1;mat.depthWrite=true
  }`)
  console.log('Transparent blocker transmission', transmission.items[0].visibleRatio)
  const clearView = await write('camera_focus', { ids: [id('target'), id('side')], method: 'pixels' })
  assert(clearView.verified, JSON.stringify(clearView))
  assert((await write('scene_restore', { restoreId: clearView.restoreId })).restored)
  await framePage.executeJavaScript(`{
    const {scene,THREE:T}=courseNeedMeScene
    window.shellMesh=new T.Mesh(new T.SphereGeometry(1.15,32,24),new T.MeshBasicMaterial({side:T.DoubleSide}))
    shellMesh.name='enclosure';scene.add(shellMesh);void 0
  }`)
  const blocked = await write('camera_focus', { ids: [id('target')], method: 'pixels' })
  assert.equal(blocked.reason, 'OCCLUDED')
  assert.deepEqual((await call('camera_get')).camera, initial)
  const isolated = await write('scene_display', { ids: [id('target')], action: 'isolate' })
  assert.equal(
    (await call('scene_visibility', { ids: [id('target')], method: 'pixels' })).items[0].visibleRatio,
    1,
  )
  await framePage.executeJavaScript('shellMesh.visible=true')
  await assert.rejects(() => write('scene_restore', { restoreId: isolated.restoreId }), /CONFLICT/)
  assert(await framePage.executeJavaScript('shellMesh.visible'))
  await framePage.executeJavaScript('shellMesh.visible=false')
  assert((await write('scene_restore', { restoreId: isolated.restoreId })).restored)
  await framePage.executeJavaScript(
    'shellMesh.removeFromParent();shellMesh.geometry.dispose();shellMesh.material.dispose()',
  )
  const direct = await write('scene_select', { ids, mode: 'auto' })
  assert(direct.verified && direct.path === 'direct')
  assert.deepEqual((await call('camera_get')).camera, initial)
  assert.equal(images, 0)
  // Compare three independent answers to "is there a foreground object at the center?"
  const benchmark = []
  const { countTokens } = require('gpt-tokenizer/encoding/o200k_base')
  for (const name of ['browser_screenshot', 'canvas_snapshot', 'scene_pick']) {
    const start = Date.now(),
      previous = bytes
    const v =
      name === 'scene_pick'
        ? await call(name, { x: 50, y: 50 })
        : await raw(name, name === 'canvas_snapshot' ? { tab, canvasId } : { tab })
    let pixels = 0,
      ok = false
    if (v.jpeg) {
      const img = require('electron').nativeImage.createFromBuffer(Buffer.from(v.jpeg.split(',').pop(), 'base64'))
      const { width, height } = img.getSize()
      pixels = width * height
      const cx =
        name === 'canvas_snapshot'
          ? Math.floor(width / 2)
          : Math.round((220 * width) / (await framePage.executeJavaScript('innerWidth')))
      const cy =
        name === 'canvas_snapshot'
          ? Math.floor(height / 2)
          : Math.round((170 * height) / (await framePage.executeJavaScript('innerHeight')))
      const [b, g, r] = img.crop({ x: cx, y: cy, width: 1, height: 1 }).toBitmap()
      ok = b > 180 && r > 90 && g < 115
    } else ok = v.hits[0].id === id('blocker')
    const { jpeg, ...metadata } = v
    const row = {
      name,
      ok,
      ms: Date.now() - start,
      pixels,
      bytes: bytes - previous,
      calls: 1,
      textTokens: countTokens(JSON.stringify(metadata)),
      imagePatches32: jpeg ? Math.ceil(pixels / 1024) : 0,
    }
    benchmark.push(row)
    console.log('center', row)
    fs.mkdirSync('tests/artifacts', { recursive: true })
    fs.writeFileSync('tests/artifacts/spatial-cost.json', JSON.stringify(benchmark, null, 2))
    assert(ok)
  }
  const target = [id('target'), id('side')]
  assert.equal((await call('scene_measure', { ids: target })).value, 3)
  assert.deepEqual((await call('scene_compute', { ids: target, operation: 'centroid' })).value, [1.5, 0, 0])
  const compute = (script) => call('scene_compute', { ids: target, operation: 'script', script })
  assert.deepEqual(
    (await compute('return [points[1][0],typeof process,typeof require,typeof fetch,typeof document]')).value,
    [3, 'undefined', 'undefined', 'undefined', 'undefined'],
  )
  await assert.rejects(() => compute('while(true){}'), /BUDGET/)
  assert.equal((await call('scene_export', { limit: 1 })).next, 1)
  assert.equal((await call('scene_geometry', { ids })).items.length, 2)
  assert.equal((await call('scene_project', { ids })).items[1].x, null)
  assert.equal((await call('scene_tree', { parent: id('Group') })).items.length, 4)
  const plan = await call('camera_plan', { ids: target })
  assert(plan.meetsEstimate)
  const applied = await write('camera_focus', { ids: target })
  assert(applied.poseMatched)
  await assert.rejects(() => call('camera_fit', { ids: target, expectedRevision: info.revision }), /STALE/)
  assert((await write('scene_restore', { restoreId: applied.restoreId })).restored)
  for (const [op, params] of [
    ['camera_fit', { ids: target }],
    ['camera_orbit', { yaw: 80, pitch: 10 }],
    ['camera_set', { position: [8, 3, 10], target: [0, 0, 0], up: [0, 1, 0] }],
  ]) {
    const v = await write(op, params)
    assert(v.poseMatched, op)
    assert((await write('scene_restore', { restoreId: v.restoreId })).poseMatched)
  }
  for (const action of ['isolate', 'hide', 'opacity', 'highlight']) {
    const display = await write('scene_display', { ids: target, action })
    assert((await write('scene_restore', { restoreId: display.restoreId })).restored)
  }
  const b = { tab, canvasId: canvases.find((c) => c.width === 400 && c.kind === 'canvas').canvasId }
  const bi = await raw('canvas_inspect', b)
  assert.equal(bi.adapter, 'babylon')
  b.sceneId = bi.sceneId
  const cube = (await raw('scene_query', { ...b, query: 'cube' })).items[0]
  assert.equal((await raw('scene_pick', { ...b, x: 50, y: 50 })).hits[0].id, cube.id)
  const selectCube = { ...b, ids: [cube.id], expectedRevision: bi.revision }
  await assert.rejects(() => raw('scene_select', selectCube), /DIRECT_UNAVAILABLE/)
  const proposed = await raw('scene_select', { ...selectCube, mode: 'auto' })
  assert.equal(proposed.path, 'projection_only')
  assert.equal(proposed.applied, false)
  assert(proposed.candidates[0].inFrustum)
  const rayArgs = { ...b, method: 'rays', ids: [cube.id] }
  const rays = await raw('scene_visibility', rayArgs)
  assert(rays.items[0].verified && rays.items[0].visibleRatio === 1)
  await framePage.executeJavaScript(`{
    window.wall=B.MeshBuilder.CreateBox('wall',{size:2.5},bscene)
    wall.position.z=-3;wall.material=cube.material;bscene.render()
  }`)
  const blockedCube = await raw('scene_visibility', rayArgs)
  assert.equal(blockedCube.items[0].visibleRatio, 0)
  const newView = await raw('camera_focus', {
    ...rayArgs,
    expectedRevision: (await raw('scene_inspect', b)).revision,
  })
  assert(newView.verified, JSON.stringify(newView))
  assert(
    (await raw('scene_restore', { ...b, expectedRevision: newView.revision, restoreId: newView.restoreId }))
      .restored,
  )
  await framePage.executeJavaScript('wall.dispose();bscene.render()')
  const bc = await raw('camera_orbit', { ...b, expectedRevision: bi.revision, yaw: 30, pitch: 5 })
  assert(bc.poseMatched)
  assert(
    (await raw('scene_restore', { ...b, expectedRevision: bc.revision, restoreId: bc.restoreId })).poseMatched,
  )
  console.log('Babylon.js discovery, mesh pick, camera and restore passed')
  const generic = { tab, canvasId: canvases.find((c) => c.width === 120).canvasId }
  const custom = await raw('canvas_inspect', generic)
  assert.equal(custom.adapter, 'scene-v1')
  generic.sceneId = custom.sceneId
  const customQuery = await raw('scene_query', { ...generic, where: { group: 'polyline' } })
  assert.equal(customQuery.total, 2)
  const rw = { ...generic, ids: customQuery.items.map((o) => o.id), expectedRevision: custom.revision }
  assert((await raw('scene_select', rw)).verified)
  assert.equal((await raw('scene_measure', { ...rw, source: 'viewer' })).value, 5)
  const testPage = require('electron')
    .webContents.getAllWebContents()
    .find((c) => c.getURL().startsWith(url))
  await testPage.executeJavaScript(`{
    const canvas=[...document.querySelectorAll("canvas")].find(c=>c.width===120)
    window.reads=0;window.rev=1
    courseNeedMeScenes.set(canvas,{canvas,apiVersion:1,count:1000000,version:()=>window.rev,
    objectAt(i){window.reads++;return {label:i%10?'other':'Needle',kind:'sample',position:[i,0,0],visible:true,properties:{bucket:i%5}}}});void 0
  }`)
  const large = await raw('canvas_inspect', { tab, canvasId: generic.canvasId })
  assert.equal(large.count, 1000000)
  const bigBase = { ...generic, sceneId: large.sceneId, expectedRevision: large.revision }
  const filter = {
    ...bigBase,
    visible: true,
    query: 'need',
    where: { bucket: 0 },
    bounds: { min: [999800, 0, 0], max: [999999, 0, 0] },
  }
  const search = (args) => raw('scene_query', { ...filter, ...args })
  const started = Date.now()
  assert.equal(await testPage.executeJavaScript('window.reads'), 0)
  assert.equal((await search({ countOnly: true })).total, 20)
  const elapsed = Date.now() - started
  const first = await search({ fields: [] })
  const last = await search({ fields: [], offset: first.next })
  assert.equal(first.next, 10)
  assert.equal(last.next, null)
  assert.deepEqual(last.items[9], { id: 'r1:999990' })
  assert.equal(await testPage.executeJavaScript('window.reads'), 1000020)
  console.log('1M scan ms', elapsed, '10 IDs bytes', Buffer.byteLength(JSON.stringify(first)))
  const fullRows = await raw('scene_export', filter)
  const tokens = (o) => countTokens(JSON.stringify(o))
  console.log('o200k response tokens, same 10 matches: IDs', tokens(first), 'all fields', tokens(fullRows))
  assert(tokens(first) < tokens(fullRows) / 2)
  assert.deepEqual(
    (await raw('scene_get', { ...generic, sceneId: large.sceneId, ids: ['r1:999990'] })).items[0].position,
    [999990, 0, 0],
  )
  const close = await raw('scene_neighbors', { ...bigBase, id: 'r1:999990', radius: 2 })
  assert.deepEqual(
    close.items.map((x) => x.distance),
    [1, 1, 2, 2],
  )
  await testPage.executeJavaScript('window.rev++')
  await assert.rejects(() => search({ offset: 10 }), /STALE/)
  await testPage.executeJavaScript(`{
    const canvas=[...document.querySelectorAll('canvas')].find(c=>c.width===120)
    const api=courseNeedMeScenes.get(canvas)
    const src="onmessage=({data:q})=>{const total=q.kind==='sample'?3000000:0;postMessage({total,indices:Array.from({length:Math.min(total-q.offset,q.limit)},(_,i)=>q.offset+i)})}"
    const url=URL.createObjectURL(new Blob([src],{type:'text/javascript'}))
    window.spatialWorker=new Worker(url)
    URL.revokeObjectURL(url)
    api.count=3000000
    api.queryPage=q=>new Promise(resolve=>{
      spatialWorker.onmessage=e=>resolve(e.data)
      spatialWorker.postMessage(q)
    })
    window.reads=0
  }`)
  const tail = await raw('scene_query', {
    ...generic,
    sceneId: large.sceneId,
    kind: 'sample',
    offset: 2999998,
    fields: [],
  })
  assert.equal(tail.total, 3000000)
  assert.equal(tail.items[1].id, 'r2:2999999')
  assert.equal(await testPage.executeJavaScript('spatialWorker.terminate();window.reads'), 2)
  for (const indices of [
    [0, 0],
    [-1, 0],
    [1, 3000000],
  ]) {
    await testPage.executeJavaScript(
      `courseNeedMeScenes.get(document.getElementById('custom')).queryPage=()=>({total:2,indices:${JSON.stringify(indices)}});void 0`,
    )
    await assert.rejects(
      () => raw('scene_query', { ...generic, sceneId: large.sceneId, kind: 'sample' }),
      /INVALID_ARGUMENT/,
    )
  }
  await assert.rejects(() => raw('scene_get', { ...generic, sceneId: large.sceneId, ids: ['r1:999990'] }), /STALE/)
  await testPage.executeJavaScript(`{
    const {scene,THREE:T}=courseNeedMeScene
    const m=window.instances=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial(),20000)
    m.name="replica"
    for(let i=0;i<m.count;i++)m.setMatrixAt(i,new T.Matrix4().makeTranslation(i,0,0))
    m.instanceMatrix.needsUpdate=true
    scene.add(m)
    void 0
  }`)
  const copies = await call('scene_query', {
    query: 'replica',
    bounds: { min: [19997, -1, -1], max: [20000, 1, 1] },
    fields: ['instance', 'position'],
  })
  assert.equal(copies.total, 3)
  const vertices = await call('scene_geometry', { ids: [copies.items[2].id], vertices: true, limit: 2 })
  assert.equal(vertices.next, 2)
  assert.equal(Math.abs(vertices.vertices[0][0] - 19999), 0.5)
  assert.equal(copies.items[2].instance, 19999)
  assert.equal((await call('scene_get', { ids: [copies.items[2].id] })).items[0].position[0], 19999)
  await testPage.executeJavaScript(
    'instances.removeFromParent();instances.dispose();instances.geometry.dispose();instances.material.dispose()',
  )
  const visual = canvases.find((c) => c.kind === 'canvas' && c.canvasId !== canvasId && c.width === 800)
  const view = await raw('canvas_inspect', { tab, canvasId: visual.canvasId })
  assert.equal(view.adapter, 'visual')
  await testPage.executeJavaScript(
    `window.viewer={getCanvas:()=>document.querySelector('#other'),selectedAtoms:()=>[0,3].map((x,index)=>({x,y:0,z:0,index,model:1,chain:'C',resn:'demo',resi:5,atom:'P'+index,elem:'P',privateValue:'never-return'}))};void 0`,
  )
  const flat = { tab, canvasId: visual.canvasId }
  const meta = await raw('canvas_inspect', flat)
  assert.equal(meta.adapter, 'atom-list')
  const opts = { ...flat, sceneId: meta.sceneId }
  const pair = await raw('scene_query', { ...opts, where: { chain: 'C' }, fields: ['properties'] })
  assert.equal(pair.total, 2)
  assert(!JSON.stringify(pair).includes('never-return'))
  assert.equal((await raw('scene_measure', { ...opts, ids: pair.items.map((i) => i.id) })).value, 3)
  await testPage.executeJavaScript('delete window.viewer')
  await assert.rejects(() => raw('scene_query', opts), /STALE|UNSUPPORTED/)
  await testPage.executeJavaScript(`{
    const el=document.querySelector('#other'),g=el.getContext('2d')
    el.style.cssText='position:fixed;left:40px;top:40px;z-index:999'
    window.mark=140
    const draw=()=>{g.fillStyle='white';g.fillRect(0,0,800,600);g.fillStyle='#204080';g.fillRect(mark*2-24,268,48,64);g.fillStyle='orange';g.fillRect(mark*2-18,273,21,25)}
    draw()
    window.dragEvents=0
    let lastX
    el.onpointerdown=e=>{lastX=e.clientX}
    el.onpointermove=e=>{if(e.buttons===2){window.dragEvents++;mark+=.7*(e.clientX-lastX);lastX=e.clientX;draw()}}
    void 0
  }`)
  await wait(250)
  const reframe = { tab, canvasId: visual.canvasId, x: 35, y: 50, maxSteps: 3 }
  await assert.rejects(() => raw('canvas_reframe', { ...reframe, x: 75 }), /AMBIGUOUS/)
  const framed = await raw('canvas_reframe', reframe)
  console.log('visual alignment', framed, await testPage.executeJavaScript('[window.mark,window.dragEvents]'))
  assert(framed.verified && framed.steps >= 2)
  const stationary = await raw('canvas_reframe', { ...reframe, x: 50, toX: 65, button: 'left' })
  assert.equal(stationary.reason, 'NO_PROGRESS')
  assert.equal(stationary.steps, 1)
  assert(Math.abs((await testPage.executeJavaScript('window.mark')) - 200) <= 7)
  await testPage.executeJavaScript("document.querySelector('#other').style.cssText=''")
  await testPage.executeJavaScript(
    `window.originalDraw=CanvasRenderingContext2D.prototype.fillRect;window.tick=setInterval(()=>document.getElementById('other').getContext('2d').fillRect(0,0,1,1),15);void 0`,
  )
  const trace = await raw('canvas_trace', { tab, canvasId: visual.canvasId, details: true, limit: 1 })
  assert.deepEqual(trace.batches[0].corners[2], [0.125, 0.167])
  assert(trace.counts['CanvasRenderingContext2D.fillRect'] > 0)
  assert(
    await testPage.executeJavaScript(
      'clearInterval(window.tick);CanvasRenderingContext2D.prototype.fillRect===window.originalDraw',
    ),
  )
  const fallback = await raw('canvas_inspect', flat)
  assert.equal(fallback.adapter, 'visual')
  assert.notEqual(fallback.sceneId, view.sceneId)
  await assert.rejects(
    () => raw('scene_query', { tab, canvasId: visual.canvasId, sceneId: fallback.sceneId }),
    /UNSUPPORTED/,
  )
  const svg = await raw('canvas_inspect', { tab, canvasId: canvases.find((c) => c.kind === 'svg').canvasId })
  assert.equal(svg.adapter, 'svg')
  assert.equal(svg.count, 1)
  const act = (action, args = {}) => raw('canvas_gesture', { tab, canvasId, action, x: 50, y: 50, ...args })
  await assert.rejects(() => act('click', { x: 10, y: 10 }), /OCCLUDED/)
  await act('click', { unit: 'px', x: 400, y: 300 })
  const probe = await raw('canvas_probe', {
    tab,
    canvasId,
    points: [
      [30, 50],
      [45, 60],
    ],
  })
  assert.equal(probe.results.length, 2)
  await framePage.executeJavaScript(`{
    const {renderer,scene,camera,THREE:T}=courseNeedMeScene
    const el=renderer.domElement,group=scene.getObjectByName('side').parent
    const tag=document.createElement('div')
    tag.style.cssText='position:fixed;bottom:5px;left:5px;pointer-events:none';document.body.append(tag)
    let last
    el.onpointerdown=e=>last=e.clientX
    el.onpointermove=e=>{
      if(e.buttons===1){group.rotation.y+=(e.clientX-last)*.01;last=e.clientX;renderer.render(scene,camera)}
      const ray=new T.Raycaster()
      ray.setFromCamera({x:e.offsetX/200-1,y:1-e.offsetY/150},camera)
      tag.textContent=ray.intersectObjects(group.children)[0]?.object.name??''
    }
    void 0
  }`)
  const orbitArgs = {
    tab,
    canvasId,
    x: 50,
    y: 50,
    handle: [35, 75],
    dx: 3,
    steps: 2,
    waitMs: 160,
    settleMs: 200,
    label: 'blocker',
  }
  const wrong = await raw('canvas_orbit', { ...orbitArgs, label: 'wrong' })
  assert.equal(wrong.reason, 'LABEL_MISMATCH')
  assert.equal(wrong.steps, 0)
  const noTurn = await raw('canvas_orbit', { ...orbitArgs, button: 'middle' })
  assert.equal(noTurn.reason, 'NO_PROGRESS')
  const turn = await raw('canvas_orbit', orbitArgs)
  console.log('Local orbit', turn)
  assert(turn.verified && turn.steps === 2)
  assert.equal((await call('scene_pick', turn.point)).hits[0].id, id('blocker'))
  await act('rotate', { toX: 70, toY: 50 })
  await act('pan', { toX: 55, toY: 70 })
  await act('zoom', { deltaY: -100 })
  assert.notDeepEqual((await call('camera_get')).camera.position, initial.position)
  assert((await raw('canvas_snapshot', { tab, canvasId })).jpeg.length > 100)
  const list = async () => (await (await fetch(base + '?compact=1', { headers })).json()).map((t) => t.name)
  await framePage.executeJavaScript(`window.dragCount=0;window.released=false;
    const stage=document.getElementById('stage')
    stage.addEventListener('pointermove',e=>{if(e.buttons)window.dragCount++})
    document.addEventListener('pointerup',()=>window.released=true,true)`)
  const drag = assert.rejects(() => act('rotate', { toX: 85, toY: 60, durationMs: 2200 }), /PAUSED/)
  for (let i = 0; i < 60 && (await framePage.executeJavaScript('window.dragCount')) < 3; i++) await wait(30)
  assert(await framePage.executeJavaScript('window.dragCount>=3'))
  framePage.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' })
  framePage.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' })
  await drag
  const interrupted = await raw('app_status')
  assert.equal(interrupted.pauseReason, 'interrupted')
  assert(interrupted.remainingSeconds > 0 && interrupted.remainingSeconds <= 15)
  await wait(150)
  const stopped = await framePage.executeJavaScript('window.dragCount')
  await wait(250)
  assert.equal(await framePage.executeJavaScript('window.dragCount'), stopped)
  await ui('ai.change', 'resume', 0)
  await wait(180)
  assert.equal(await framePage.executeJavaScript('window.dragCount'), stopped)
  console.log('Keyboard takeover stopped drag, no replay after resume')
  await ui('ai.change', 'pause', 0)
  assert.equal((await call('scene_query')).items.length, 5)
  await assert.rejects(() => act('click'), /PAUSED/)
  await assert.rejects(() => write('camera_orbit', { yaw: 20, pitch: 0 }), /PAUSED/)
  await assert.rejects(() => raw('canvas_find', { tab, canvasId }), /PAUSED/)
  await assert.rejects(() => raw('canvas_orbit', orbitArgs), /PAUSED/)
  await assert.rejects(() => raw('canvas_trace', { tab, canvasId, details: true }), /PAUSED/)
  await ui('ai.change', 'resume', 0)
  const lost = await framePage.executeJavaScript(`(async()=>{
    const {renderer}=courseNeedMeScene
    const ext=renderer.getContext().getExtension('WEBGL_lose_context')
    if(!ext)return false
    window.lossController=ext
    const done=new Promise(r=>renderer.domElement.addEventListener('webglcontextlost',e=>{e.preventDefault();r(true)},{once:true}))
    ext.loseContext()
    return done
  })()`)
  assert(lost)
  await assert.rejects(() => call('scene_query'), /STALE/)
  await wait(300)
  await framePage.executeJavaScript(`new Promise(resolve=>{
    courseNeedMeScene.renderer.domElement.addEventListener('webglcontextrestored',()=>resolve(true),{once:true})
    window.lossController.restoreContext()
  })`)
  await assert.rejects(() => call('scene_query'), /STALE/)
  const fresh = await inspect()
  assert.notEqual(fresh.sceneId, sceneId)
  sceneId = fresh.sceneId
  await assert.rejects(() => call('scene_get', { ids }), /STALE/)
  assert.equal((await call('scene_query')).total, 5)
  await ui('extensions.set', 'spatial', false)
  let names = await list()
  assert(!(await advertised()).includes('scene_query'))
  assert((await invoke('scene_query', { tab, canvasId, sceneId })).isError)
  assert(names.includes('extension_spatial') && names.includes('video_list') && !names.includes('scene_query'))
  await assert.rejects(() => call('scene_query'))
  await assert.rejects(() => raw('extension_spatial', { action: 'enable' }))
  await ui('ai.change', 'allowExtensions', 0)
  assert((await raw('extension_spatial', { action: 'enable' })).enabled)
  await assert.rejects(() => call('scene_query'), /STALE/)
  assert((await advertised()).includes('scene_query'))
  await send('tabs.private')
  await wait(300)
  const hidden = (await ui('app.snapshot')).tabs.tabs.find((t) => t.incognito)
  assert(hidden)
  assert(!(await raw('browser_tabs')).some((t) => t.id === hidden.id))
  const oldImages = images
  for (const [tool, data] of [
    ['canvas_list', {}],
    ['canvas_snapshot', { canvasId }],
    ['scene_query', { canvasId, sceneId: fresh.sceneId }],
  ]) {
    await assert.rejects(() => raw(tool, { tab: hidden.id, ...data }))
  }
  assert.equal(images, oldImages)
  await send('tabs.close', hidden.id)
  console.log('Private tab isolation passed')
  await wait(350)
  await ui('ai.change', 'denyExtensions', 0)
  await ui('extensions.set', 'spatial', false)
  await assert.rejects(() => raw('extension_spatial', { action: 'enable' }))
  await ui('extensions.set', 'spatial', true)
  const prior = canvasId
  const loaded = new Promise((resolve) => framePage.once('did-finish-load', resolve))
  framePage.reload()
  await loaded
  await wait(750)
  await assert.rejects(() => raw('canvas_inspect', { tab, canvasId: prior }), /STALE|INVALID|NOT_FOUND/)
  for (const c of await raw('canvas_list', { tab })) {
    canvasId = c.canvasId
    if ((await inspect()).adapter === 'three') break
  }
  assert.equal((await inspect()).adapter, 'three')
  await framePage.executeJavaScript(`window.dragCount=0;window.released=false;
    document.addEventListener('pointermove',e=>{if(e.buttons)window.dragCount++},true)
    document.addEventListener('pointerup',()=>window.released=true,true)`)
  const pending = assert.rejects(
    () => act('rotate', { toX: 85, toY: 60, durationMs: 2200 }),
    (e) => {
      console.log('drag stopped', e.message)
      return true
    },
  )
  for (let i = 0; i < 60 && (await framePage.executeJavaScript('window.dragCount')) < 3; i++) await wait(30)
  assert(await framePage.executeJavaScript('window.dragCount>=3'))
  await ui('ai.change', 'stop')
  await pending
  await wait(300)
  assert(await framePage.executeJavaScript('window.released'))
  const finalCount = await framePage.executeJavaScript('window.dragCount')
  await wait(350)
  assert.equal(await framePage.executeJavaScript('window.dragCount'), finalCount)
  console.log('Reload, permission revocation and shutdown during drag passed')
  console.log('MCP discovery, revoke, enable and rediscovery passed')
}
const timeout = setTimeout(() => app.exit(2), 150000)
main()
  .then(() => console.log('PASS', online ? 'PDB Mol*' : 'spatial', { calls, images, bytes }))
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(async () => {
    clearTimeout(timeout)
    if (ui) await ui('ai.change', 'stop').catch(() => {})
    otherOrigin?.close()
    server?.close()
    app.exit(process.exitCode || 0)
  })
