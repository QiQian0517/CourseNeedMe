require('./learning-harness.cjs')(async (ctx) => {
  const { assert, fs, wait, raw } = ctx
  const server = ctx.serve((req, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8')
    res.end(`<body><button id="ack" style="position:absolute;top:24px;left:24px;width:140px;height:60px">Confirm</button>
      <div id="msg"></div><div id="swatch" style="position:absolute;left:0;top:140px;width:160px;height:100px;background:navy"></div>
      <span id="host"></span>
      <script>
       host.attachShadow({mode:'open'}).innerHTML='<span id="shadow"></span>'
       window.delays=[]
       let when=0
       function flash(t,i){
         when=performance.now();msg.textContent='Hit '+i
         if(t===0)msg.textContent=''
         else setTimeout(()=>msg.textContent='',t)
       }
       ack.onclick=()=>{delays.push(performance.now()-when);msg.textContent='';if(delays.length<50)setTimeout(()=>flash(50,delays.length),40)}
      </script></body>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  const tab = (await raw('browser_open', { url })).id
  await wait(450)
  const page = require('electron')
    .webContents.getAllWebContents()
    .find((w) => w.getURL() === url)
  const js = (code) => page.executeJavaScript(code, true)
  const start = async (d) => {
    const { runId } = await raw('workflow_run', { tab, definition: { schemaVersion: 1, ...d } })
    for (let i = 0; i < 100; i++) {
      const s = await raw('workflow_status', { runId })
      if (s.done) throw Error(JSON.stringify(s))
      if (s.armed) return runId
      await wait(10)
    }
    throw Error('arming timeout')
  }
  const done = async (runId) => {
    let afterSeq = 0
    for (let i = 0; i < 500; i++) {
      const s = await raw('workflow_status', { runId, afterSeq, waitMs: 300 })
      afterSeq = s.seq
      if (s.done) {
        assert.equal(s.state, 'completed', JSON.stringify(s).slice(-500))
        return raw('workflow_result', { runId })
      }
    }
    throw Error('timeout')
  }
  const watch = { source: 'dom.mutation', target: { selector: '#msg' }, condition: { text: 'Hit' }, id: 'prompt' }
  const summary = {}
  for (const t of [0, 10, 30, 50, 100, 300]) {
    const runId = await start({
      watch: [watch],
      limits: { timeoutMs: 30000, maxSteps: 700 },
      steps: [
        {
          op: 'forEach',
          items: Array.from({ length: 100 }, (_, i) => i),
          body: [
            { op: 'wait', watch: 'prompt', timeoutMs: 3000, as: 'notice' },
            { op: 'emit', value: { ref: 'notice.text' } },
          ],
        },
      ],
    })
    await js(
      `new Promise(resolve=>{let i=0;const timer=setInterval(()=>{flash(${t},i++);if(i===100){clearInterval(timer);resolve(true)}},30)})`,
    )
    const result = await done(runId)
    assert.equal(result.hits, 100)
    assert.equal(result.emitted.length, 100)
    assert.equal(result.emitted.at(-1), 'Hit 99')
    summary[t] = result.hits
    console.log('DOM', t, 'ms', result.hits)
    await wait(t + 25)
  }
  const loc = await raw('page_locate', { query: 'Confirm', tab })
  const id = await start({
    watch: [watch],
    steps: [
      {
        op: 'forEach',
        items: Array(50).fill(1),
        body: [
          { op: 'wait', watch: 'prompt', timeoutMs: 2500 },
          { op: 'call', tool: 'browser_click', args: { element: loc.elements[0].id, snapshot: loc.snapshot } },
        ],
      },
    ],
  })
  await js('flash(50,0)')
  await done(id)
  const time = await js('delays.slice().sort((a,b)=>a-b)')
  assert.equal(time.length, 50)
  summary.reactionMs = { P50: time[24], P95: time[47], P99: time[49] }
  console.log('reaction', summary.reactionMs)
  const sh = await start({
    watch: [{ ...watch, target: { selector: '#shadow' } }],
    steps: [{ op: 'wait', watch: 'prompt', timeoutMs: 1500 }],
  })
  await js("host.shadowRoot.querySelector('span').textContent='Hit';true")
  await done(sh)
  const area = { x: 0, y: 140, width: 160, height: 100 }
  for (const fps of [10, 15, 30, 60]) {
    const v = await start({
      watch: [{ id: 'color', source: 'color', region: area, color: '#00ff00', threshold: 0.5, fps, maxFires: 100 }],
      steps: [{ op: 'sleep', ms: 3500 }],
    })
    await js(`new Promise(resolve=>{
     let i=0
     function next(){
       swatch.style.background='lime'
       let count=i%3+1
       function turn(){if(--count)requestAnimationFrame(turn);else{
         swatch.style.background='navy'
         if(++i<12)setTimeout(next,155);else resolve(true)
       }}
       requestAnimationFrame(()=>requestAnimationFrame(turn))
     }next()
    })`)
    const r = await done(v)
    summary['fps' + fps] = { samples: r.stats.samples, maxGap: r.stats.maxGapMs, hits: r.hits, total: 12 }
    // Keep presenting frames so that a static page cannot inflate the sampling gap.
    await js(`swatch.style.background='navy';window.tick=setInterval(()=>{
      swatch.style.opacity=swatch.style.opacity==='0.99'?'1':'0.99'
    },16);true`)
    const cpu = process.cpuUsage()
    const began = performance.now()
    const fixed = await start({
      watch: [{ id: 'fixed', source: 'color', region: area, color: '#00ff00', threshold: 0.5, fps, maxFires: 100 }],
      steps: [{ op: 'sleep', ms: 4000 }],
    })
    try {
      await wait(450)
      assert.equal((await raw('workflow_status', { runId: fixed })).hits, 0, 'false positive on navy')
      for (let pulse = 1; pulse <= 3; pulse++) {
        await js("swatch.style.background='lime';true")
        await wait(500)
        assert.equal((await raw('workflow_status', { runId: fixed })).hits, pulse, 'missing sustained target')
        await js("swatch.style.background='navy';true")
        await wait(450)
        assert.equal((await raw('workflow_status', { runId: fixed })).hits, pulse, 'duplicate or false positive')
      }
      const control = await done(fixed)
      const usage = process.cpuUsage(cpu)
      assert.equal(control.hits, 3)
      Object.assign(summary['fps' + fps], {
        sustainedHits: control.hits, controlSamples: control.stats.samples,
        controlGapMs: Math.round(control.stats.maxGapMs),
        mainCpuPercentOfCore: Math.round((usage.user + usage.system) / (performance.now() - began) / 10),
      })
    } finally {
      await js("clearInterval(tick);swatch.style.opacity='';swatch.style.background='navy';true")
    }
    console.log(fps, summary['fps' + fps])
  }
  const idle = await start({
    watch: [{ id: 'guard', source: 'timer', delayMs: 1200 }],
    steps: [{ op: 'wait', watch: 'guard' }],
  })
  await raw('workflow_cancel', { runId: idle })
  for (let i = 0; i < 100; i++) {
    const { runId } = await raw('workflow_run', {
      tab,
      definition: { schemaVersion: 1, watch: [watch], steps: [{ op: 'sleep', ms: 5 }] },
    })
    await done(runId)
  }
  await wait(200)
  assert(await page.executeJavaScriptInIsolatedWorld(4271, [{ code: '!globalThis.cnmLearning' }]))
  console.log('benchmark', JSON.stringify(summary))
  if (process.env.WORKFLOW_METRICS) fs.writeFileSync(process.env.WORKFLOW_METRICS, JSON.stringify(summary, null, 2))
}, false)
