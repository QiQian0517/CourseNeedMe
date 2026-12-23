process.env.VD_SMOKE_MODELS ||= require('node:path').resolve('tests/fixtures/models')
require('./learning-harness.cjs')(async (ctx) => {
  const { assert, wait, ui, base, headers, raw, js, start, result, status, until, run } = ctx
  const bin = require('ffmpeg-static')
  const decode = (file, opts) =>
    require('node:child_process').execFileSync(bin, ['-nostdin', '-loglevel', 'error', '-i', file, ...opts, '-'], {
      maxBuffer: 5000000,
    })
  await js(
    'let ac=new AudioContext(),o=ac.createOscillator(),gain=ac.createGain();gain.gain.value=0;o.connect(gain);gain.connect(ac.destination);o.start();true',
  )
  // CI hosts can take seconds to open the output device. Verify the source clock
  // is actually running before timing capture. Never shift the trigger or the thresholds.
  await js('ac.resume().then(() => true)')
  for (let i = 0; i < 100 && !(await js('ac.currentTime > 0.25')); i++) await wait(50)
  const clock = await js('({state:ac.state, time:ac.currentTime, base:ac.baseLatency, output:ac.outputLatency})')
  console.log('Web Audio clock', clock)
  assert(clock.state === 'running' && clock.time > 0.25)
  for (const media of ['video', 'audio']) {
    await js("gain.gain.value=0;flash.style.background='black';true")
    const { runId } = await start({
      buffers: [
        {
          id: 'test',
          media,
          region: { x: 0, y: 110, width: 240, height: 120 },
          fps: 15,
          preMs: 600,
          warmup: true,
          width: 240,
        },
      ],
      watch: [
        {
          id: 'go',
          source: 'dom.mutation',
          target: { selector: '#notice' },
          condition: { text: 'Go' },
          once: true,
          onMatch: [{ op: 'freeze', buffer: 'test', postMs: 900 }],
        },
      ],
      steps: [{ op: 'wait', watch: 'go', timeoutMs: 3500 }],
    })
    await until(runId, true)
    await wait(400)
    await js("gain.gain.value=.035;flash.style.background='white';notice.textContent='Go';true")
    const r = await until(runId)
    assert.equal(r.state, 'completed', JSON.stringify(r))
    assert(Math.abs(r.clip.triggerMs - 600) < 2)
    const file = await result(runId, { artifact: 'media' })
    const samples = decode(file.path, ['-vn', '-ac', '1', '-ar', '8000', '-f', 's16le'])
    const audioAt =
      Array.from({ length: samples.length / 2 }, (_, i) => Math.abs(samples.readInt16LE(i * 2))).findIndex(
        (x) => x > 120,
      ) / 8
    assert(audioAt >= 0, JSON.stringify({media, clock, error:'No signal in decoded audio', bytes:samples.length}))
    let videoAt
    if (media === 'video') {
      const frames = decode(file.path, ['-an', '-vf', 'fps=30,scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo'])
      videoAt = (frames.findIndex((x) => x > 128) * 1000) / 30
      assert(Math.abs(audioAt - videoAt) < 220, JSON.stringify({ audioAt, videoAt }))
    }
    console.log(media, { audioAt, videoAt, durationMs: samples.length / 16, triggerMs: r.clip.triggerMs })
    assert(audioAt >= 0 && Math.abs(audioAt - 600) < 200, JSON.stringify({ media, audioAt, videoAt }))
    assert(Math.abs(samples.length / 16 - 1500) < 160)
    await js("gain.gain.value=0;notice.textContent='';true")
  }
  await js('o.stop();true')
  const combined = await run({
    watch: [
      { id: 'first', source: 'timer', delayMs: 25 },
      { id: 'next', source: 'timer', delayMs: 400 },
      { id: 'quiet', source: 'absence', watches: ['first'], windowMs: 70 },
    ],
    steps: [
      { op: 'race', watches: ['first', 'next'], as: 'win' },
      { op: 'wait', watch: 'quiet', as: 'e' },
      { op: 'return', fields: ['win', 'e'] },
    ],
  })
  assert.equal(combined.outputs.win.watch, 'first')
  assert.equal(combined.outputs.e.watch, 'quiet')
  const isolated = await start({
    watch: [{ id: 'signal', source: 'dom.event', event: 'click', target: { selector: '#start' } }],
    steps: [{ op: 'wait', watch: 'signal' }],
  })
  await until(isolated.runId, true)
  await js("document.body.insertAdjacentHTML('beforeend','<input type=password>');true")
  assert.equal((await until(isolated.runId)).state, 'failed')
  await js("document.querySelector('input').remove();true")
  const active = await start({ steps: [{ op: 'sleep', ms: 8000 }] })
  await until(active.runId, true)
  await ui('extensions.set', 'fast_response', false)
  await assert.rejects(() => status(active.runId))
  const list = await (await fetch(base, { headers })).json()
  assert(!list.some((t) => t.name.startsWith('workflow_') || t.name.startsWith('memory_')))
}, true)
