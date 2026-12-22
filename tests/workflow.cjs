require('./learning-harness.cjs')(async (ctx) => {
  const { assert, fs, path, wait, ui, ai, raw, url, tab, page, js, start, result, status, until, run } = ctx
  const loc = await raw('page_locate', { tab, query: 'Start' })
  const input = { inputs: { snapshot: loc.snapshot, buttonId: loc.elements[0].id }, requestId: 'once' }
  const sample = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../docs/workflow-plan.md'), 'utf8').split('```json')[1].split('```')[0],
  )
  const plan = await raw('workflow_validate', {
    ...input,
    requestId: undefined,
    tab,
    definition: sample,
    mode: 'locate',
  })
  assert(plan.valid && plan.located[0].found)
  const r = await run(sample, input)
  assert.equal(r.state, 'completed', JSON.stringify(r).slice(0, 800))
  assert.equal(r.outputs.hit.text, '已完成 1')
  assert.equal(r.outputs.outcome, 'success')
  assert(r.images > 1)
  assert((await result(r.runId, { artifact: 'sheet' })).jpeg)
  assert.equal((await start(sample, input)).runId, r.runId)
  assert.equal(await js('count'), 1)
  console.log('example passed', r.ms, r.images, r.stats)
  await assert.rejects(() => start({ steps: [{ op: 'call', tool: 'vault_fill', args: {} }] }))
  await assert.rejects(() =>
    start({
      steps: [
        { op: 'sleep', ms: 1 },
        { op: 'return', value: { ref: 'missing' } },
      ],
    }),
  )
  const algorithm = {
    steps: [
      { op: 'let', key: 'n', value: 0 },
      {
        op: 'while',
        test: { lt: [{ ref: 'n' }, 3] },
        maxIterations: 4,
        body: [{ op: 'compute', code: 'return input.n+1', input: { n: { ref: 'n' } }, as: 'n' }],
      },
      {
        op: 'forEach',
        items: [1, 2, 3],
        body: [
          { op: 'if', test: { eq: [{ ref: 'item' }, 2] }, then: [{ op: 'continue' }] },
          { op: 'emit', value: { ref: 'item' } },
        ],
      },
      { op: 'extract', source: [4, 7, 1], aggregate: 'max', as: 'max' },
      { op: 'timer', key: 'due', ms: 10, wait: true },
      { op: 'return', fields: ['n', 'max'] },
    ],
  }
  const computed = await run(algorithm)
  assert.deepEqual(computed.outputs, { n: 3, max: 7 }, JSON.stringify(computed))
  assert.deepEqual(computed.emitted, [1, 3])
  const note = await raw('memory_save', { body: '测试记忆' })
  const saved = await raw('workflow_save', {
    definition: { schemaVersion: 1, ...algorithm },
    title: '计算模板',
    memoryIds: [note.id],
  })
  const update = await raw('workflow_save', {
    id: saved.id,
    expectedRevision: 1,
    definition: { schemaVersion: 1, steps: [{ op: 'return', value: { max: 7 } }] },
    note: '去除多余步骤',
  })
  assert.equal(update.revision, 2)
  await assert.rejects(() => raw('workflow_save', { id: saved.id, expectedRevision: 1, definition: sample }))
  const child = await run({
    steps: [
      { op: 'invoke', workflow: saved.id, revision: 2, as: 'sub' },
      { op: 'return', fields: ['sub'] },
    ],
  })
  assert.equal(child.outputs.sub.max, 7)
  console.log('logic, updates and invoke passed')
  for (const source of ['while(true){}', 'return process.env', 'return new Array(10000000).fill(1)']) {
    const bad = await run({ steps: [{ op: 'compute', code: source, input: {} }] })
    assert.equal(bad.state, 'failed')
  }
  const recovered = await run({
    steps: [
      {
        op: 'compute',
        code: 'const items=input.items;return items.length',
        input: { items: [2, 4, 8] },
        output: { type: 'integer' },
        as: 'n',
      },
      { op: 'return', fields: ['n'] },
    ],
  })
  assert.equal(recovered.outputs.n, 3)
  const clock = await run({
    watch: [
      { id: 'one', source: 'timer', delayMs: 20 },
      { id: 'two', source: 'timer', delayMs: 50 },
      { id: 'both', source: 'sequence', watches: ['one', 'two'], windowMs: 300 },
    ],
    steps: [
      { op: 'all', watches: ['one', 'two'], as: 'allEvents' },
      { op: 'wait', watch: 'both', as: 'hit' },
      { op: 'return', fields: ['allEvents', 'hit'] },
    ],
  })
  assert.equal(clock.outputs.hit.children.length, 2)
  const seen = await start({
    watch: [{ id: 'found', source: 'tool', tool: 'page_find', phase: 'success' }],
    steps: [
      { op: 'wait', watch: 'found', as: 'e' },
      { op: 'return', fields: ['e'] },
    ],
  })
  await until(seen.runId, true)
  await raw('page_find', { tab, query: 'Start' })
  assert.equal((await until(seen.runId)).outputs.e.tool, 'page_find')
  console.log('sandbox, timers, composition and tool events passed')
  const region = { x: 0, y: 110, width: 240, height: 120 }
  const visual = {
    buffers: [{ id: 'ring', preMs: 260, warmup: true, region, fps: 20 }],
    watch: [
      {
        id: 'green',
        source: 'color',
        buffer: 'ring',
        color: '#18B45B',
        threshold: 0.8,
        once: true,
        onMatch: [{ op: 'freeze', buffer: 'ring', postMs: 200, as: 'proof' }],
      },
    ],
    steps: [
      { op: 'wait', watch: 'green', timeoutMs: 1800, as: 'hit' },
      { op: 'return', fields: ['hit', 'proof'] },
    ],
  }
  const v = await start(visual)
  await until(v.runId, true)
  await js("flash.style.background='#18B45B';setTimeout(()=>flash.style.background='navy',250);true")
  const answer = await until(v.runId)
  assert.equal(answer.state, 'completed', JSON.stringify(answer))
  const match = await result(v.runId, { artifact: 'frame', index: answer.outputs.proof.matched })
  assert.equal(match.items[0].frameId, answer.outputs.hit.frameId)
  // Convert the JPEG's embedded color profile before comparing with CSS sRGB.
  const rgb = await ctx.view(`(async () => {
    const image = new Image()
    image.src = 'data:image/jpeg;base64,' + ${JSON.stringify(match.jpeg)}
    await image.decode()
    const canvas = document.createElement('canvas')
    const c = canvas.getContext('2d', {colorSpace:'srgb'})
    c.drawImage(image, 0, 0)
    return Array.from(c.getImageData(0, 0, 1, 1).data).slice(0,3)
  })()`)
  assert(rgb.every((value, i) => Math.abs(value - [24,180,91][i]) <= 16), JSON.stringify(rgb))
  console.log('same frame and pre/post capture passed', answer.images, answer.stats)
  const change = await start({
    watch: [{ id: 'diff', source: 'change', region, threshold: 0.25 }],
    steps: [
      { op: 'wait', watch: 'diff', timeoutMs: 1000, as: 'hit' },
      { op: 'return', fields: ['hit'] },
    ],
  })
  await until(change.runId, true)
  await js("flash.style.background='gold'")
  assert((await until(change.runId)).outputs.hit.ratio > 0.95)
  const stable = await start({
    watch: [{ id: 'lag', source: 'dom.mutation', target: { selector: '#notice' }, debounceMs: 80 }],
    steps: [
      { op: 'wait', watch: 'lag', as: 'matched', timeoutMs: 1600 },
      { op: 'return', fields: ['matched'] },
    ],
  })
  await until(stable.runId, true)
  await js("notice.textContent='First';setTimeout(()=>notice.textContent='Last',20);true")
  assert.equal((await until(stable.runId)).outputs.matched.text, 'Last')
  const badTimeout = await run({ steps: [{ op: 'sleep', ms: 400 }], limits: { timeoutMs: 100 } })
  assert.equal(badTimeout.state, 'timed_out')
  const fail = await run({
    watch: [{ id: 'never', source: 'timer', delayMs: 300 }],
    steps: [{ op: 'wait', watch: 'never', timeoutMs: 40 }],
    onError: [{ op: 'return', fields: ['error'] }],
  })
  assert.equal(fail.outputs.error, 'TRIGGER_TIMEOUT')
  const deferred = await run({
    steps: [
      { op: 'timer', key: 'abc', ms: 80 },
      { op: 'awaitTimer', key: 'abc' },
      { op: 'return', fields: ['abc'] },
    ],
  })
  assert(deferred.ms >= 75)
  const loopLimit = await run({
    steps: [{ op: 'while', test: true, maxIterations: 3, body: [{ op: 'sleep', ms: 5 }] }],
  })
  assert.equal(loopLimit.error, 'LOOP_LIMIT')
  const timed = await run({
    watch: [{ id: 'ready', source: 'timer', delayMs: 30 }],
    steps: [
      { op: 'wait', watch: 'ready' },
      { op: 'sleep', ms: 50 },
      { op: 'call', tool: 'mouse_click', args: { x: 12, y: 20 }, deadlineMs: 10 },
    ],
  })
  assert.equal(timed.error, 'TOO_LATE')
  const pending = await start({
    steps: [
      { op: 'sleep', ms: 5000 },
      { op: 'call', tool: 'mouse_click', args: { x: 40, y: 20 } },
    ],
  })
  await until(pending.runId, true)
  await ui('ai.change', 'pause', 0)
  assert.equal((await status(pending.runId)).state, 'interrupted')
  await ui('ai.change', 'resume', 0)
  assert.equal(await js('count'), 1)
  const cancel = await start({ steps: [{ op: 'sleep', ms: 5000 }] })
  await raw('workflow_cancel', { runId: cancel.runId })
  assert.equal((await status(cancel.runId)).state, 'cancelled')
  const frame = await run({
    buffers: [{ id: 'film', media: 'video', warmup: true, preMs: 300, fps: 8, width: 320 }],
    steps: [
      { op: 'sleep', ms: 350 },
      { op: 'freeze', buffer: 'film', postMs: 400 },
    ],
  })
  assert.equal(frame.state, 'completed', JSON.stringify(frame))
  const file = await result(frame.runId, { artifact: 'media' })
  assert(file.bytes > 0)
  console.log('media, pause, cancellation and pixel delta passed')
  await js("document.body.insertAdjacentHTML('beforeend','<input type=password>')")
  await assert.rejects(() => start({ steps: [{ op: 'sleep', ms: 100 }] }))
}, true)
