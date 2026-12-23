require('./learning-harness.cjs')(async (ctx) => {
  const { assert, fs, wait, shell, ui, view, ai, raw, headers } = ctx
  const server = ctx.serve((req, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8')
    res.end(
      '<table><tr><th>课程</th><th>得分</th><th>说明</th></tr>' +
        Array.from(
          { length: 24 },
          (_, i) => '<tr><td>研究课 ' + i + '</td><td>' + i + '</td><td>资料 ' + i + '</td></tr>',
        ).join('') +
        '</table>' +
        (req.url === '/inner' ? '' : '<iframe src="/inner" hidden></iframe>'),
    )
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  const tab = (await raw('browser_open', { url })).id
  await ctx.waitForPage(url)
  const help = await raw('workflow_help')
  let definition
  for (const card of help.templates) {
    const detail = await raw('workflow_help', { template: card.id })
    const report = await raw('workflow_validate', { tab, definition: detail.definition })
    assert(report.valid, card.title)
    definition = detail.definition
  }
  const memo = await raw('memory_save', {
    title: '课程表首列',
    body: '表头不是数据。只取可见数据行，不要把表头算进去。',
    category: '课程/数据',
    tags: ['表格'],
  })
  const flow = await raw('workflow_save', {
    title: '课程表首列提取',
    when: '需要取得表格的第一列',
    category: '课程/数据',
    memoryIds: [memo.id],
    definition,
  })
  require('gpt-tokenizer').encode('warmup')
  const stats = {}
  async function bench(name, fn) {
    let bytes = 0,
      tokens = 0,
      requests = 0,
      start = performance.now()
    const invoke = async (n, a) => {
      const reply = await raw(n, a)
      bytes += Buffer.byteLength(JSON.stringify(reply))
      tokens += require('gpt-tokenizer').encode(JSON.stringify(reply)).length
      requests++
      return reply
    }
    const value = await fn(invoke)
    assert.deepEqual(
      value,
      Array.from({ length: 24 }, (_, i) => '研究课 ' + i),
    )
    stats[name] = { requests, bytes, tokens, ms: Math.round(performance.now() - start) }
  }
  await bench('manual', async (call) => {
    await call('page_ready', { tab, until: 'text', text: '研究课' })
    return (await call('page_tables', { tab })).rows.map((r) => r.cells[0])
  })
  await bench('sequence', async (call) => {
    const s = await call('browser_sequence', {
      tab,
      steps: [{ action: 'page_ready', until: 'text', text: '研究课' }, { action: 'page_tables' }],
    })
    return s.results[1].result.rows.map((r) => r.cells[0])
  })
  const cards = await raw('memory_find', { query: '课程表首列', tab })
  assert(cards.items.some((r) => r.id === flow.id))
  await bench('workflow', async (call) => {
    const { runId } = await call('workflow_run', { id: flow.id, tab, compact: true })
    const state = await call('workflow_status', { runId, compact: true, waitMs: 3000 })
    assert.equal(state.state, 'completed', JSON.stringify(state))
    return (await call('workflow_result', { runId, compact: true })).outputs.firstColumn
  })
  console.log('response benchmark', stats)
  const child = await raw('workflow_run', {
    tab,
    definition: {
      schemaVersion: 1,
      watch: [{ id: 'child', source: 'dom.mutation', target: { selector: 'td' }, frame: 0, initial: true, once: true }],
      steps: [
        { op: 'wait', watch: 'child', as: 'r', timeoutMs: 2000 },
        { op: 'return', fields: ['r'] },
      ],
    },
  })
  const childState = await raw('workflow_status', { runId: child.runId, waitMs: 4000 })
  assert.equal(childState.state, 'completed', JSON.stringify(childState))
  const mcp = await fetch(ai.url + '/mcp', {
    method: 'POST',
    headers: { ...headers, Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'memory_find', arguments: { query: '课程表首列' } },
    }),
  })
  assert((await mcp.text()).includes(flow.id))
  await ui('ai.change', 'stop')
  await view("if(!document.querySelector('.learn'))document.querySelector('button.entry[title=工作流（SKILL）]').click()")
  await wait(450)
  const click = (label) =>
    view(
      "Array.from(document.querySelectorAll('.learn button')).find(b=>b.innerText.trim()===" +
        JSON.stringify(label) +
        ').click()',
    )
  assert(await view("document.querySelector('.learn').innerText.includes('课程表首列提取')"))
  await click('课程表首列提取')
  await wait(300)
  await click('只读预检 · 不执行')
  await wait(200)
  assert(await view("document.querySelector('.learn').innerText.includes('page_tables')"))
  await click('‹ 列表')
  await wait(200)
  await view("document.querySelector('button.entry[title=长期记忆]').click()")
  await wait(300)
  await click('＋ 记忆')
  await view(
    "let box=document.querySelector('.learn textarea');box.value='用户手写的独立技巧';box.dispatchEvent(new Event('input',{bubbles:true}))",
  )
  await click('保存')
  await wait(400)
  assert.equal((await ui('memory.request', 'memory_find', { query: '独立技巧' })).total, 1)
  if (process.env.LEARNING_VIEW) {
    const rect = await view("document.querySelector('.learn').getBoundingClientRect().toJSON()")
    const image = await shell.capturePage(
      Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, Math.round(rect[k])])),
    )
    fs.writeFileSync(process.env.LEARNING_VIEW, image.toPNG())
  }
  console.log('MCP, templates, iframe, UI editing without service passed')
}, false)
