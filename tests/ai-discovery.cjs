require('./learning-harness.cjs')(async ({ assert, fs, dir, path, ai, ui }) => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const { url, prompt } = ai
  assert.equal(prompt, `通过 CourseNeedMe 操作浏览器，本机服务地址为
${url}，支持 MCP 和 HTTP API。
请先读取服务提供的接入说明，再执行任务。`)
  const guide = await (await fetch(url)).json()
  const file = guide.authentication.tokenFile
  assert.equal(path.dirname(file), dir)
  assert.match(path.basename(file), /^ai-[0-9a-f]+\.token$/)
  const token = fs.readFileSync(file, 'utf8')
  assert(!JSON.stringify(guide).includes(token))
  for (const endpoint of ['/mcp', '/api/v1/tools', '/api/v1/tools/browser_tabs']) {
    assert.equal((await fetch(url + endpoint)).status, 401)
  }
  assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403)
  const headers = { Authorization: 'Bearer ' + token }
  const catalog = await (await fetch(url + '/api/v1/tools?compact=1', { headers })).json()
  const client = new Client({ name: 'discovery', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(guide.mcp.url), { requestInit: { headers } }))
  try {
    assert.equal(client.getInstructions(), guide.instructions)
    assert.equal((await client.listTools()).tools.length, catalog.length)
  } finally {
    await client.close()
  }
  await ui('ai.change', 'stop')
  assert(!fs.existsSync(file))
  const next = await ui('ai.change', 'start')
  const updated = await (await fetch(next.url)).json()
  assert.notEqual(updated.authentication.tokenFile, file)
  assert.equal((await fetch(next.url + '/api/v1/tools', { headers })).status, 401)
})
