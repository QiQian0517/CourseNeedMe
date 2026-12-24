require('./learning-harness.cjs')(async (ctx) => {
  const { assert, fs, path, wait, dir, ui, view, ai, raw, base, headers } = ctx
  const phase = process.argv.at(-1)
  const list = async () => (await (await fetch(base, { headers })).json()).map((t) => t.name)
  const library = (name, a) => ui(name.startsWith('workflow_')?'skill.request':'memory.request', name, a)
  if (phase === 'create') {
    const a = await raw('memory_save', {
      body: '等待画布停稳再选择角度',
      tags: ['经验'],
      favorite: true,
      category: '三维/视角',
    })
    assert.equal((await raw('memory_find', { query: '画布' })).total, 1)
    const b = await raw('memory_save', { id: a.id, expectedRevision: 1, body: '等待画布停稳再选择视角' })
    assert.equal(b.revision, 2)
    await assert.rejects(() => raw('memory_save', { id: a.id, body: '重复提交', expectedRevision: 1 }))
    await assert.rejects(() => raw('memory_save', { body: 'Bearer ' + 'a'.repeat(24) }))
    for(const id of ['memory','skill','fast_response'])await ui('extensions.set',id,false)
    assert(!(await list()).some(n=>['memory','skill','fast_response'].includes(n)))
  } else if (phase === 'disabled') {
    const names = await list()
    assert(['memory','skill','fast_response'].every(n=>names.includes('extension_'+n)) && !names.includes('memory'))
    for(const id of ['memory','skill','fast_response'])await ui('extensions.set',id,true)
    const r = (await library('memory_find', { query: '画布' })).items[0]
    assert.equal(r.revision, 2)
    assert(r.favorite && r.category === '三维/视角')
    const f = path.join(dir, 'learning', 'memories', r.id + '.md')
    fs.writeFileSync(f, '# 画布经验\n先等待稳定')
    const flow = await library('workflow_save', {
      title: '等待稳定',
      definition: { schemaVersion: 1, steps: [{ op: 'return', fields: [] }] },
      memoryIds: [r.id],
    })
    assert(flow.id)
    await ui('extensions.skillPolicy',{first:false,required:false,interval:457})
    await ui('extensions.memoryPolicy',{first:false,required:false,interval:137})
    const other = await library('memory_save', { body: '待删除' })
    await library('memory_manage', { id: other.id, expectedRevision: 1, action: 'trash' })
  } else {
    if (phase === 'restore') {
      assert.deepEqual(await ui('extensions.skillPolicy'),{first:false,required:false,interval:457})
      assert.deepEqual(await ui('extensions.memoryPolicy'),{first:false,required:false,interval:137})
      await ui('extensions.memoryPolicy',{first:false,required:true,interval:200})
    }
    const cards = await raw('memory_find', { query: '等待稳定' })
    assert.equal(cards.total, 2)
    const n = cards.items.find((x) => x.kind === 'memory')
    const r = await raw('memory_get', { id: n.id })
    assert.equal(r.body, '# 画布经验\n先等待稳定')
    assert.equal(r.references.length, 1)
    assert.equal((await raw('memory_get', { id: n.id, part: 'history' })).length, 3)
    assert.equal((await raw('memory_find', { query: '待删除' })).total, 0)
    const server = ctx.serve((_, res) => res.end('<!doctype html><p>Independent test</p>'))
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    const tab = (await raw('browser_open', { url })).id
    await ctx.waitForPage(url)
    const plan = cards.items.find((c) => c.kind === 'workflow')
    const job = await raw('workflow_run', { id: plan.id, tab })
    assert.equal((await raw('workflow_status', { runId: job.runId, waitMs: 1000 })).state, 'completed')
    assert.equal((await raw('memory_find', { query: '遥远星系' })).total, 0)
    await ui('ai.change', 'stop')
    await view("if(!document.querySelector('.learn'))document.querySelector('button.entry[title=长期记忆]').click()")
    await wait(500)
    assert(await view("document.querySelector('.learn')?.innerText.includes('等待稳定')"))
  }
}, false)
