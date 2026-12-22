require('./learning-harness.cjs')(async (ctx) => {
  const { assert, wait, ui, ai, raw, url, tab, page, js, start, result, status, until, run } = ctx
  const viewSettings = await raw('browser_viewport', { tab, mode: 'fixed', width: 1280, height: 800, zoom: 125 })
  assert(viewSettings)
  await wait(350)
  await js(
    `document.body.insertAdjacentHTML('beforeend','<div id="scroller" style="position:absolute;top:100px;left:50px;width:240px;height:120px;overflow:hidden"><div style="height:120px"></div><div id="target" style="width:300px;height:120px;background:lime"></div></div>');scroller.scrollTop=60;true`,
  )
  const track = { id: 'area', target: { selector: '#target' }, fps: 15, exact: true }
  const snap = await run({
    buffers: [track],
    watch: [
      { id: 'alsoGreen', source: 'color', buffer: 'area', threshold: 0.7, color: '#00ff00', once: true },
      { id: 'red', source: 'color', buffer: 'area', threshold: 0.7, color: '#ff0000', once: true },
      {
        id: 'test',
        source: 'color',
        buffer: 'area',
        threshold: 0.8,
        color: '#00ff00',
        once: true,
        onMatch: [{ op: 'freeze', buffer: 'area' }],
      },
    ],
    steps: [
      { op: 'wait', watch: 'test', timeoutMs: 1800, as: 'found' },
      { op: 'wait', watch: 'alsoGreen', timeoutMs: 1800, as: 'second' },
      { op: 'return', fields: ['found', 'second'] },
    ],
  })
  assert.equal(snap.state, 'completed', JSON.stringify(snap))
  assert.equal(snap.hits, 2)
  assert.equal(snap.outputs.found.frameId, snap.outputs.second.frameId)
  assert(Math.abs(snap.outputs.found.region.height - 60) <= 1)
  assert(Math.abs(snap.outputs.found.region.width - 240) <= 1)
  const shrunk = await run({
    buffers: [{ id: 'small', preMs: 1000, maxBytes: 100000, fps: 15 }],
    steps: [
      { op: 'sleep', ms: 300 },
      { op: 'freeze', buffer: 'small' },
    ],
  })
  assert(shrunk.stats.regions.small.scaledForBudget)
  assert(shrunk.stats.ringPeakBytes <= 100000)
  const overflow = await run({
    buffers: [{ id: 'large', exact: true, maxBytes: 65536 }],
    steps: [{ op: 'sleep', ms: 20 }],
  })
  assert.equal(overflow.error, 'BUFFER_OVERFLOW')
  await js(
    "window.keys=[];for(const type of ['mousedown','mouseup','keydown','keyup'])document.addEventListener(type,()=>keys.push(type),true);true",
  )
  const holding = await start({
    steps: [
      { op: 'call', tool: 'keyboard_down', args: { keys: ['Shift'] } },
      { op: 'call', tool: 'mouse_down', args: { x: 70, y: 170 } },
      { op: 'sleep', ms: 5000 },
    ],
  })
  await until(holding.runId, true)
  for (let i = 0; i < 30; i++) {
    if ((await js('keys')).includes('mousedown')) break
    await wait(60)
  }
  await ui('ai.change', 'pause', 0)
  await wait(180)
  const keys = await js('keys')
  console.log('release observed', keys)
  for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup']) assert(keys.includes(type))
  assert.equal((await status(holding.runId)).state, 'interrupted')
  await ui('ai.change', 'resume', 0)
  const missing = await start({ buffers: [track], steps: [{ op: 'sleep', ms: 1500 }] })
  await until(missing.runId, true)
  await js('target.remove();true')
  assert.equal((await until(missing.runId)).state, 'failed')
  const pending = await start({
    steps: [
      { op: 'sleep', ms: 2000 },
      { op: 'call', tool: 'mouse_click', args: { x: 25, y: 25 } },
    ],
  })
  await until(pending.runId, true)
  await page.loadURL(url + 'new')
  await wait(150)
  await assert.rejects(() => status(pending.runId))
  assert.equal(await js('count'), 0)
  console.log('crop, 125% zoom, nested scroll, cache budgets, target loss, navigation passed')
}, true)
