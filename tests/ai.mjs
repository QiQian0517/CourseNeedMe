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
  const tools = await (await fetch(url + '/api/v1/tools', { headers })).json()
  console.log('REST:', tools.length)
  const client = new Client({ name: 'fixture', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers } }))
  assert.equal((await client.listTools()).tools.length, tools.length)
  const invoke = async (name, args = {}) => {
    const response = await client.callTool({ name, arguments: args })
    assert(!response.isError, JSON.stringify(response.content[0]).slice(0, 150))
    return JSON.parse(response.content[0].text)
  }
  assert((await invoke('browser_tabs')).some((t) => t.id === tab))
  assert((await invoke('page_text', { tab })).text.includes('运动与画面'))
  const snapshot = await invoke('page_snapshot', { tab })
  const target = { tab, snapshot: snapshot.snapshot }
  await invoke('browser_type', { ...target, element: 0, text: '测试课程' })
  await invoke('browser_click', { ...target, element: 1 })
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
  await invoke('browser_switch', { tab })
  assert((await invoke('browser_tabs')).some((t) => t.active && t.id === tab))
  const reopened = await invoke('browser_open', { tab, path: '/fixtures/ai.html?token=fixture' })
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
