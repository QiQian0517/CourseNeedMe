import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import electron from 'electron'
import { createServer } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import assert from 'node:assert/strict'
import { startTestServer } from './server.mjs'

const root = resolve('tests/artifacts')
await mkdir(root, { recursive: true })
const dir = await mkdtemp(join(root, 'ai-'))
const user = join(dir, 'userdata'),
  downloads = join(dir, 'downloads')
await mkdir(user)
await mkdir(downloads)
const server = await startTestServer()
const occupied = createServer((socket) => socket.destroy())
await new Promise((resolve, reject) => {
  occupied.once('error', (e) => (e.code === 'EADDRINUSE' ? resolve() : reject(e)))
  occupied.listen(17890, '127.0.0.1', resolve)
})
const env = {
  ...process.env,
  VD_AI_FIXTURE: '1',
  VD_SMOKE_ONLY: 'AI 控制：本机客户端',
  VD_SMOKE_A: server.a,
  VD_SMOKE_B: server.b,
  VD_SMOKE_USERDATA: user,
  VD_SMOKE_OUT: dir,
  VD_SMOKE_DOWNLOADS: downloads,
  VD_SMOKE_MODELS: resolve('tests/fixtures/models'),
  VD_SMOKE_ASR: resolve('tests/fixtures/asr')
}
const launch = () => spawn(electron, ['.', '--smoke'], { env, stdio: 'inherit' })
const ready = join(dir, 'ready.json')
console.log('test directory:', dir)
const child = launch()
const done = once(child, 'exit')
try {
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    if (
      await access(ready).then(
        () => true,
        () => false
      )
    )
      break
    await wait(150)
  }
  const { url, file, tab } = JSON.parse(await readFile(ready, 'utf8'))
  const token = await readFile(join(user, file), 'utf8')
  const headers = { Authorization: 'Bearer ' + token }
  const discovery = await fetch(url + '/')
  assert.equal(discovery.status, 200)
  assert.equal(discovery.headers.get('cache-control'), 'no-store')
  const guide = await discovery.json()
  assert(!JSON.stringify(guide).includes(token))
  assert.equal(guide.authentication.tokenFile, join(user, file))
  assert.equal(guide.mcp.url, url + '/mcp')
  assert.equal(guide.http.catalog, 'GET ' + url + '/api/v1/tools?compact=1')
  assert(guide.instructions.includes('memory') && guide.instructions.includes('skill') && guide.instructions.includes('browser_tabs'))
  assert.equal((await fetch(url + '/', { headers: { Origin: 'https://example.org' } })).status, 403)
  assert.equal((await fetch(url + '/', { method: 'POST' })).status, 401)
  assert.equal((await fetch(url + '/mcp', { method: 'POST' })).status, 401)
  const tools = await (await fetch(url + '/api/v1/tools', { headers })).json()
  console.log('REST:', tools.length)
  const compactCatalog = await (await fetch(url + '/api/v1/tools?compact=1', {headers})).json()
  assert.equal(compactCatalog.length,tools.length)
  const toolInfo = await (await fetch(url + '/api/v1/tools/mouse_probe', {headers})).json()
  assert(toolInfo.inputSchema.properties.points)
  const bytes = value => Buffer.byteLength(JSON.stringify(value))
  console.log('catalog bytes full/compact:',bytes(tools),bytes(compactCatalog))
  const client = new Client({ name: 'fixture', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers } }))
  assert.equal(client.getInstructions(), guide.instructions)
  const advertised = (await client.listTools()).tools
  assert.equal(advertised.length, tools.length)
  assert([tools, advertised].every(list => list.some(t => t.name === 'history_list')))
  const deniedHistory = await client.callTool({ name: 'history_list', arguments: {} })
  assert(deniedHistory.isError && deniedHistory.content[0].text.includes('用户未授权'))
  console.log('history authorization, discovery and revocation passed')
  const invoke = async (name, args = {}) => {
    let response = await client.callTool({ name, arguments: args })
    if (response.isError && JSON.parse(response.content[0].text).code === 'PAUSED') {
      const deadline = Date.now() + 30000
      let status
      do {
        await new Promise(resolve => setTimeout(resolve, 2000))
        status = JSON.parse((await client.callTool({name:'app_status', arguments:{}})).content[0].text)
      } while (status.paused && Date.now() < deadline)
      assert.equal(status.paused, false)
      assert((await invoke('browser_tabs')).some(t => t.id === tab && t.active))
      await invoke('page_snapshot', {tab})
      response = await client.callTool({ name, arguments: args })
    }
    assert(!response.isError, JSON.stringify(response.content[0]).slice(0, 150))
    return JSON.parse(response.content[0].text)
  }
  assert((await invoke('browser_tabs')).some((t) => t.id === tab))
  assert.equal((await invoke('model_list')).length,6)
  const deniedModel = await client.callTool({ name:'model_select', arguments:{id:'whisper-tiny'} })
  assert(deniedModel.isError && deniedModel.content[0].text.includes('用户未授权'))
  assert((await invoke('page_text', { tab })).text.includes('运动与画面'))
  const readyState = await invoke('page_ready', {tab, until:'text',text:'运动与画面'})
  assert(readyState.ready)
  const initial = await invoke('browser_screenshot', { tab, cursor: true })
  assert.equal(initial.cursor.x, Math.round(initial.viewport.width / 2))
  assert.equal(initial.cursor.y, Math.round(initial.viewport.height / 2))
  const viewport = (opts = {}) => invoke('browser_viewport', { tab, ...opts })
  assert.equal((await viewport()).mode, 'window')
  const portrait = await viewport({ mode: 'ratio', width: 9, height: 16, zoom: 125 })
  assert.equal(portrait.zoom, 125)
  const stale = await client.callTool({name:'mouse_click',arguments:{tab,x:10,y:5,imageId:initial.imageId}})
  assert(stale.isError && stale.content[0].text.includes('STALE_STATE'))
  assert(Math.abs(portrait.bounds.width - portrait.bounds.height * 9 / 16) <= 1)
  const point = async (opts, expected) => {
    await invoke('browser_click_point', { tab, ...opts })
    const text = (await invoke('page_text', { tab })).text
    assert(text.includes('hit ' + expected + ' down-up-click'), text.slice(0, 120))
  }
  await wait(300)
  const size = (await invoke('browser_screenshot', { tab })).viewport
  await point({ unit: 'percent', x: 50, y: 5 }, [Math.floor(size.width / 2), Math.floor(size.height / 20)])
  await viewport({ mode: 'fixed', width: 1280, height: 720, zoom: 100 })
  await wait(300)
  assert.equal((await viewport()).width, 1280)
  const screen = await invoke('browser_screenshot', { tab })
  assert.deepEqual(screen.viewport, { width: 1280, height: 720 })
  await point({ unit: 'percent', x: 62.5, y: 5 }, [800, 36])
  await wait(1500)
  const annotated = await invoke('browser_screenshot', { tab, cursor: true })
  assert.deepEqual(annotated.cursor, { x: 800, y: 36, xPercent: 62.5, yPercent: 5 })
  assert.equal((await invoke('browser_screenshot', { tab })).cursor, undefined)
  await point({ x: 12, y: 7 }, [12, 7])
  assert((await client.callTool({ name: 'browser_click_point', arguments: { tab, unit: 'percent', x: 101, y: 5 } })).isError)
  console.log('percent and pixel clicks passed')
  const mouse = (op, extra = {}) => invoke('mouse_' + op, {tab, x: 120, y: 30, ...extra})
  const readMouse = async expected => {
    await wait(100)
    const out = (await invoke('page_text', {tab})).text
    assert(out.includes(expected), expected + ' missing: ' + out.slice(0, 100))
  }
  await mouse('move', {x: 50, y: 5, unit: 'percent'})
  await readMouse('hover 640,36')
  await mouse('wheel', {deltaX: -60, deltaY: 100})
  await readMouse('wheel -1,1')
  await mouse('click', {count: 2})
  await readMouse('double click')
  await mouse('click', {button: 'right'})
  await readMouse('right click')
  await mouse('click', {holdMs: 400})
  await readMouse('long press')
  await mouse('down')
  await mouse('move', {x: 240})
  await readMouse('drag 240,30')
  assert.equal((await mouse('up',{x: 240})).pressed, null)
  assert.equal((await mouse('drag',{toX: 420, toY: 30})).pressed, null)
  assert.equal((await invoke('app_status')).paused, false)
  console.log('native mouse passed')
  const reset = await viewport({ mode: 'window' })
  assert.equal(reset.fit, 1)
  assert.equal(reset.zoom, 100)
  console.log('viewport passed')
  for (const [label, expected, canvas] of [
    ['div test', 'div OK'], ['shadow test', 'shadow OK'],
    ['canvas test', 'canvas 150,25', { x: 300, y: 50, unit: 'px' }]
  ]) {
    const snap = await invoke('page_snapshot', { tab })
    const element = snap.elements.find(e => e.label === label)
    assert(element, label)
    await invoke('browser_click', { tab, snapshot: snap.snapshot, element: element.id, canvas })
    assert((await invoke('page_snapshot', { tab })).elements.some(e => e.label === expected), expected)
  }
  const frames = (await invoke('page_snapshot', { tab })).frames
  const frame = frames[0].id
  const embeddedSnap = await invoke('page_snapshot', { tab, frame })
  const childButton = embeddedSnap.elements.find(e => e.label === 'frame test')
  await invoke('browser_click', { tab, snapshot: embeddedSnap.snapshot, element: childButton.id })
  assert((await invoke('page_snapshot', { tab, frame })).elements.some(e => e.label === '123'))
  console.log('div, shadow, canvas and iframe passed')
  const snapPage = () => invoke('page_snapshot', { tab })
  const byLabel = (s, label) => s.elements.find(e => e.label === label)
  const clickLabel = (s, label, extra = {}) => invoke('browser_click',
    { tab, snapshot: s.snapshot, element: byLabel(s, label).id, ...extra })
  const closed = await snapPage()
  const panel = closed.scrollers.find(p => p.label === '内层列表')
  assert(!byLabel(closed, '内层操作'))
  assert(!byLabel(closed, '展开选项').inViewport)
  await clickLabel(closed, '展开选项')
  const opened = await snapPage()
  assert(byLabel(opened, '展开选项').state.expanded)
  assert(opened.scrollers[panel.id].top > 0)
  await clickLabel(opened, '学期', { option: 1 })
  const selected = await snapPage()
  assert(byLabel(selected, '学期').options[1].selected)
  await invoke('browser_scroll', { tab, snapshot: selected.snapshot, scroller: panel.id, pixels: -500 })
  const hidden = await snapPage()
  assert(!byLabel(hidden, '内层操作').inViewport)
  await clickLabel(hidden, '内层操作')
  const revealed = await snapPage()
  assert(byLabel(revealed, '内层已点击').inViewport)
  const blocked = await client.callTool({ name: 'browser_click', arguments: {
    tab, snapshot: revealed.snapshot, element: byLabel(revealed, '被遮挡').id } })
  assert(blocked.isError)
  console.log('nested scrolling, disclosure, select and occlusion passed')
  const detail = await invoke('page_snapshot', { tab })
  const entries = detail.elements.filter(e => e.label === '进入')
  assert.equal(entries.length, 2)
  const drawing = entries.find(e => detail.groups[e.group].label === '绘画')
  assert.equal(detail.groups[detail.groups[drawing.group].parent].label, '课程列表')
  assert.equal(entries[0].state.disabled, true)
  assert.equal(drawing.state.expanded, false)
  assert(drawing.rect.width > 0 && drawing.rect.height > 0 && detail.viewport.width > 0)
  await invoke('browser_click', { tab, snapshot: detail.snapshot, element: drawing.id })
  const updated = await invoke('page_snapshot', { tab })
  assert.equal(updated.elements[drawing.id].state.expanded, true)
  assert.equal(updated.elements[drawing.id].inViewport, true)
  const snapshot = await invoke('page_snapshot', { tab, compact: true })
  assert.equal(snapshot.groups, undefined)
  assert.equal(snapshot.elements[drawing.id].rect, undefined)
  console.log('snapshot hierarchy, state, position and compact mode passed')
  const target = { tab, snapshot: snapshot.snapshot }
  const field = snapshot.elements.find(e => e.role === 'input' && e.label === '课程名')
  const submit = snapshot.elements.find(e => e.role === 'button' && e.label === '选择课程')
  await invoke('browser_type', { ...target, element: field.id, text: '测试课程' })
  await invoke('browser_click', { ...target, element: submit.id })
  assert((await invoke('page_text', { tab })).text.includes('已选择 测试课程'))
  const { media, players } = await invoke('video_list', { tab })
  const embedded = players.find((p) => p.embedded)
  assert(embedded, 'embedded player')
  console.log('iframe found', embedded.index)
  const recording = media.find((m) => m.name === '课堂录音')
  assert(recording)
  const transcript = await invoke('transcript_start', { tab, video_id: recording.id })
  const task = await invoke('video_frames', { tab, start: 1, end: 11, count: 6 })
  const args = { tab, id: task.id }
  for (let i = 0; i < 100; i++) {
    const status = await invoke('task_status', args)
    if (status.status !== 'running') {
      assert.equal(status.status, 'done')
      break
    }
    await wait(200)
  }
  for (const options of [{ sheet: true }, { sheet: false, offset: 3 }]) {
    const result = await client.callTool({ name: 'task_result', arguments: { ...args, ...options } })
    assert.equal(result.content.length, 2)
    assert.equal(result.content[1].type, 'image')
    assert.equal(JSON.parse(result.content[0].text).count, options.sheet ? 6 : 1)
  }
  for (let i = 0; i < 120; i++) {
    const result = await invoke('transcript_get', { tab, id: transcript.id, format: 'txt' })
    if (result.status === 'done') {
      assert(/lecture/i.test(result.data))
      break
    }
    assert(i < 119 && result.status !== 'error')
    await wait(400)
  }
  const clip = await invoke('transcript_start', { tab, video_id: recording.id, start: 4.25, end: 8.75 })
  assert.deepEqual(clip.range, { start: 4.25, end: 8.75 })
  assert.notEqual(clip.id, transcript.id)
  for (let i = 0; i < 80; i++) {
    const output = await invoke('transcript_get', { tab, id: clip.id })
    if (output.status === 'done') {
      assert(output.data.length && output.data.every((s) => s.start >= 4.25 && s.end <= 8.751))
      break
    }
    assert(i < 79 && output.status !== 'error')
    await wait(250)
  }
  console.log('MCP partial transcript passed')
  const search = await invoke('transcript_get', {
    tab,
    id: transcript.id,
    queries: ['lecture', 'lecture'],
    topic: true,
    context: 2
  })
  assert(search.tokens.source >= search.tokens.returned && search.tokens.returned > 0)
  assert(search.hits > 0 && search.data.length <= search.total && search.characters <= search.source_characters)
  const videoArgs = { tab, index: embedded.index }
  const subtitles = await invoke('video_subtitles', videoArgs)
  assert(Array.isArray(subtitles.tracks))
  console.log('embedded subtitle lookup passed')
  const speed = await invoke('video_speed', { ...videoArgs, rate: 1.5 })
  assert.equal(speed.rate, 1.5)
  const seek = await invoke('video_seek', { ...videoArgs, time: 2 })
  assert(Math.abs(seek.time - 2) < 0.3)
  const single = await client.callTool({ name: 'video_frame', arguments: { ...videoArgs, time: 3, width: 360 } })
  assert.equal(single.content[1]?.type, 'image')
  const childFrames = await invoke('video_frames', { tab, index: embedded.index, start: 1, end: 5, count: 3 })
  const frameArgs = { tab, id: childFrames.id }
  for (let i = 0; i < 120; i++) {
    const state = await invoke('task_status', frameArgs)
    if (state.status !== 'running') {
      assert.equal(state.status, 'done', JSON.stringify(state))
      break
    }
    await wait(150)
  }
  const sheet = await client.callTool({ name: 'task_result', arguments: frameArgs })
  assert.equal(sheet.content[1]?.type, 'image')
  assert.equal(JSON.parse(sheet.content[0].text).count, 3)
  console.log('MCP embedded contact sheet passed')
  const broken = media.find((m) => m.name === '分片测试')
  assert(broken)
  const partial = await invoke('transcript_start', { tab, video_id: broken.id })
  async function settle(args) {
    for (let i = 0; i < 240; i++) {
      const r = await invoke('transcript_get', args)
      if (!['running', 'waiting'].includes(r.status)) return r
      await wait(200)
    }
    throw Error('transcript timeout')
  }
  const request = { tab, id: partial.id }
  const incomplete = await settle(request)
  console.log('gap status', incomplete.status, incomplete.error, incomplete.covered, incomplete.missing)
  assert(incomplete.retryable && incomplete.error_code === 'HTTP 500')
  assert.equal(incomplete.covered.length, 2)
  assert.equal(incomplete.missing.length, 1)
  assert(incomplete.data.some((s) => s.start < 13.68) && incomplete.data.some((s) => s.start >= 27.36))
  await wait(850)
  const saved = JSON.parse(await readFile(join(user, 'transcripts.json'), 'utf8')).jobs.find(
    (j) => j.id === partial.id
  )
  assert.deepEqual(saved.covered, incomplete.covered)
  assert.deepEqual(saved.segments, incomplete.data)
  const before = server.requests.length
  await invoke('transcript_retry', request)
  const complete = await settle(request)
  assert.equal(complete.status, 'done')
  assert.deepEqual(complete.missing, [])
  assert(complete.data.length > incomplete.data.length)
  assert.deepEqual(
    server.requests
      .slice(before)
      .filter((r) => r.path.includes('/interrupted/seg'))
      .map((r) => r.path.split('/').pop()),
    ['seg1.ts']
  )
  console.log('MCP recover only missing segment passed')
  const table = await invoke('page_tables', { tab, query: '新课程' })
  assert.equal(table.total, 1)
  const clicked = await invoke('browser_click', {
    tab,
    snapshot: table.snapshot,
    element: table.rows[0].actions[0].id
  })
  assert.equal(clicked.new_tabs.length, 1)
  const other = { id: clicked.new_tabs[0] }
  assert.equal(other.id, clicked.active_tab)
  assert((await invoke('browser_wait', { tab: other.id })).ready)
  assert.deepEqual(await invoke('transcript_list', { tab: other.id }), [])
  const found = await invoke('tabs_find', { queries: ['新课程'] })
  assert(found.results.some((r) => r.tab === tab))
  console.log('tables, click and tab search passed')
  await wait(750)
  assert((await invoke('browser_tabs')).some((t) => t.active && t.id === other.id))
  const beforeSwitch = await invoke('browser_screenshot', { tab: other.id, cursor: true })
  await invoke('browser_switch', { tab })
  const afterSwitch = await invoke('browser_screenshot', { tab, cursor: true })
  assert(beforeSwitch.cursor && afterSwitch.cursor)
  assert(Math.abs(beforeSwitch.cursor.xPercent - afterSwitch.cursor.xPercent) < 0.3)
  assert(Math.abs(beforeSwitch.cursor.yPercent - afterSwitch.cursor.yPercent) < 0.3)
  console.log('AI pointer startup and cross-tab position passed')
  assert((await invoke('browser_tabs')).some((t) => t.active && t.id === tab))
  const withObservation = await invoke('browser_open', {tab,url:'/fixtures/ai.html?token=fixture',
    observe:{wait:'text',text:'运动与画面',queries:['运动与画面']}})
  assert(withObservation.ok && withObservation.observed.matches[0].at>=0)
  const reopened = withObservation.result
  await wait(1400)
  const oldJobs = await invoke('transcript_list', { tab: reopened.id })
  assert(
    oldJobs.some((j) => j.id === transcript.id),
    'preserve transcripts across signed query changes'
  )
  await invoke('browser_close', { tab: reopened.id })
  await invoke('browser_switch', { tab })
  console.log('MCP read, click, input, contact sheet, detail, signed page and tabs passed')
  await client.close()
  if (process.argv.includes('--manual')) {
    await writeFile(join(root, 'ai-current.txt'), dir)
    console.log('ready for local client')
    for (let i = 0; i < 300 && child.exitCode === null; i++) {
      if (
        await access(join(dir, 'complete')).then(
          () => true,
          () => false
        )
      )
        break
      await wait(1000)
    }
  }
} catch (error) {
  console.error('AI test client failed', error)
  throw error
} finally {
  await writeFile(join(dir, 'complete'), '1')
  const [code] = await done
  try {
    assert.equal(code, 0)
    env.VD_AI_REOPEN = '1'
    const [next] = await once(launch(), 'exit')
    assert.equal(next, 0)
    env.VD_AI_REOPEN = '2'
    const [last] = await once(launch(), 'exit')
    assert.equal(last, 0)
  } finally {
    if (occupied.listening) occupied.close()
    await server.close()
  }
}
