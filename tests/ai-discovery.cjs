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
  for(const n of ['memory','skill','fast_response'])assert(catalog.some(t=>t.name===n))
  assert(!catalog.some(t=>/^(workflow|memory)_/.test(t.name)))
  const groups=await (await fetch(url+'/api/v1/tools?groups=1',{headers})).json()
  assert.equal(groups.reduce((n,g)=>n+g.count,0),catalog.length)
  const fast=await (await fetch(url+'/api/v1/tools?group=fast',{headers})).json()
  assert(fast.some(t=>t.name==='fast_response'))
  assert.match(guide.instructions,/fast_response/)
  assert.match(guide.instructions,/【密码和登录】[\s\S]*vault_options[\s\S]*passwordInput[\s\S]*requestLogin:true/)
  const client = new Client({ name: 'discovery', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(guide.mcp.url), { requestInit: { headers } }))
  try {
    assert.equal(client.getInstructions(), guide.instructions)
    assert.equal((await client.listTools()).tools.length, catalog.length)
  } finally {
    await client.close()
  }
  const slim=new Client({name:'compact',version:'1'})
  await slim.connect(new StreamableHTTPClientTransport(new URL(guide.mcp.compact),{requestInit:{headers}}))
  try {
    const list=(await slim.listTools()).tools
    assert(list.length<=11 && list.some(t=>t.name==='fast_response'))
    const invoke=async(name,args)=>slim.callTool({name,arguments:args})
    for(const n of ['memory','skill','fast_response']){
      const r=await invoke(n,{})
      assert(!r.isError,r.content[0].text)
    }
    const info=await invoke('tool_directory',{group:'fast'})
    assert.match(info.content[0].text,/validate/)
    const via=await invoke('tool_call',{name:'browser_tabs',args:{}})
    assert(Array.isArray(JSON.parse(via.content[0].text)))
    assert((await invoke('tool_call',{name:'tool_call',args:{}})).isError)
  } finally {await slim.close()}
  await ui('ai.change', 'stop')
  assert(!fs.existsSync(file))
  const next = await ui('ai.change', 'start')
  const updated = await (await fetch(next.url)).json()
  assert.notEqual(updated.authentication.tokenFile, file)
  assert.equal((await fetch(next.url + '/api/v1/tools', { headers })).status, 401)
})
