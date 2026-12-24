import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { writeFileSync, rmSync,createReadStream } from 'node:fs'
import { app } from 'electron'
import { join } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { catalog as allTools, tools, parseTool, failure } from './tools'

import { directory, quickGuide, ResponseHints } from './discovery'
const published=(t:{name:string})=>! /^(workflow|memory)_/.test(t.name)
const host = '127.0.0.1'
type Execute = (name: string, args: Record<string, any>) => Promise<any>
export class LocalApi {
  private secret = randomBytes(32).toString('hex')
  private tokenFile = ''
  url = ''
  private server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void this.handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(400)
      res.end()
    })
  })
  constructor(private execute: Execute, private visible: (name: string) => boolean, private clip?: (id: string) => { path: string; mime: string; bytes?: number } | undefined, private prompts: () => string[] = () => []) {}
  async start() {
    this.server.maxConnections = 12
    const bind = (port: number) =>
      new Promise<void>((resolve, reject) => {
        const onError = (e: Error) => {
          this.server.off('listening', onReady)
          reject(e)
        }
        const onReady = () => {
          this.server.off('error', onError)
          resolve()
        }
        this.server.once('error', onError)
        this.server.once('listening', onReady)
        this.server.listen({ port, host, exclusive: true })
      })
    try {
      await bind(17890)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (!this.secret || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw e
      await bind(0)
    }
    const addr = this.server.address()
    if (!addr || typeof addr === 'string' || !this.secret) throw Error('启动中止')
    this.url = 'http://' + host + ':' + addr.port
    const file = join(app.getPath('userData'), 'ai-' + randomBytes(12).toString('hex') + '.token')
    writeFileSync(file, this.secret, { flag: 'wx', mode: 0o600 })
    this.tokenFile = file
  }
  get prompt() {
    return `通过 CourseNeedMe 操作浏览器，本机服务地址为
${this.url}，支持 MCP 和 HTTP API。
请先读取服务提供的接入说明，再执行任务。`
  }
  private readonly hints = new ResponseHints()
  private get instructions() {
    const prompts = this.prompts().map((text) => text.trim()).filter(Boolean)
    return prompts.length ? quickGuide + '\n' + prompts.join('\n') : quickGuide
  }
  private connectionGuide() {
    const tools = this.url + '/api/v1/tools'
    return {
      service: 'CourseNeedMe',
      authentication: {
        tokenFile: this.tokenFile,
        instructions: '仅在本机读取当前会话文件，用其内容构造 Authorization: Bearer <token>。仅发往当前服务地址，不回显、不外传。重启后重新读取接入说明。'
      },
      mcp: { transport: 'Streamable HTTP', url: this.url + '/mcp', compact: this.url + '/mcp/compact' },
      http: {
        start: 'GET ' + tools + '?groups=1',
        group: 'GET ' + tools + '?group={id}',
        catalog: 'GET ' + tools + '?compact=1',
        schema: 'GET ' + tools + '/{name}',
        call: 'POST ' + tools + '/{name} (Content-Type: application/json)'
      },
      instructions: this.instructions
    }
  }
  close() {
    this.secret = ''
    this.url = ''
    this.server.close()
    this.server.closeAllConnections()
    if (this.tokenFile) {
      try {
        rmSync(this.tokenFile, { force: true })
      } catch {}
      this.tokenFile = ''
    }
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    const headers = req.headers
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    res.setHeader('Cache-Control', 'no-store')
    if (
      !this.url ||
      headers.host !== this.url.slice(7) ||
      headers.origin !== undefined ||
      headers['sec-fetch-site']
    )
      return json(403, { error: '仅支持本机客户端' })
    // Only discovery is public to local clients. All operations still require the session token.
    if (req.method === 'GET' && req.url === '/' && this.tokenFile)
      return json(200, this.connectionGuide())
    const auth = Buffer.from(headers.authorization ?? ''),
      expected = Buffer.from('Bearer ' + this.secret)
    if (!this.secret || auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return json(401, { error: '需要本次会话令牌' })
    const path = req.url ?? ''
    const clipId=req.method==='GET'&&path.match(/^\/api\/v1\/clips\/([0-9a-f-]{36})$/)?.[1]
    if(clipId){
      const file=this.clip?.(clipId)
      if(!file)return json(404,{error:'片段未就绪或已失效'})
      const stream=createReadStream(file.path)
      stream.on('error',()=>{if(!res.headersSent)json(404,{error:'片段已失效'});else res.destroy()})
      res.once('close',()=>stream.destroy())
      stream.once('open',()=>{
        res.writeHead(200,{'Content-Type':file.mime,'Content-Length':file.bytes,'X-Content-Type-Options':'nosniff'})
        stream.pipe(res)
      })
      return
    }
    const catalog = allTools.filter(published).filter(t => this.visible(t.name))
    const brief=({name,description,inputSchema}:typeof allTools[number])=>({
      name,description,required:(inputSchema as {required?:string[]}).required??[]
    })
    if(req.method==='GET' && path==='/api/v1/tools?groups=1')
      return json(200,directory(catalog).map(({id,label,tools})=>({id,label,count:tools.length})))
    if(req.method==='GET' && path.startsWith('/api/v1/tools?group=')){
      const group=directory(catalog).find(g=>g.id===path.split('=')[1])
      return group ? json(200,group.tools.map(brief)) :
        json(404,{error:'未知分组，请查 ?groups=1'})
    }
    if (req.method === 'GET' && path === '/api/v1/tools') return json(200, catalog)
    if (req.method === 'GET' && path === '/api/v1/tools?compact=1')
      return json(200,catalog.map(brief))
    if (req.method === 'GET' && path.startsWith('/api/v1/tools/')) {
      const item=catalog.find(t=>path==='/api/v1/tools/'+t.name)
      return item?json(200,item):json(404,{code:'UNKNOWN_TOOL',error:'工具不可用'})
    }
    if (req.method !== 'POST') return json(405, { error: '需要 POST' })
    if (headers['content-type']?.split(';')[0].trim() !== 'application/json')
      return json(415, { error: '需要 JSON' })
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > (/^\/api\/v1\/tools\/(memory|skill|fast_response|memory_save|workflow_save|workflow_run|workflow_validate)$/.test(path)||path==='/mcp'||path==='/mcp/compact'?1048576:65536)) return json(413, { error: '请求过大' })
      chunks.push(chunk)
    }
    let body:unknown
    try { body=JSON.parse(Buffer.concat(chunks).toString()) }
    catch { return json(400,{code:'INVALID_JSON',error:'请求体不是有效的 JSON'}) }
    const run = async (name: string, input: unknown) => {
      if (!this.secret || !Object.hasOwn(tools, name)) throw Error('工具不可用')
      if(['memory','skill','fast_response'].includes(name)){
        if(!this.visible(name))throw Error('EXTENSION_DISABLED')
        const {op,args,schema}=parseTool(name,input)
        const target=name==='memory'?'memory_'+op:op==='prepare'?'workflow_fast_response':'workflow_'+op
        if(schema){
          const spec=tools[target].inputSchema
          return {op,inputSchema:spec}
        }
        if(name==='memory'&&op==='find')args.kind='memory'
        if(name==='skill'&&op==='save'&&!args.markdown)throw Error('请传入 args.markdown，包含完整的 SKILL.md')
        if(name==='skill'&&op==='get'&&!args.part)args.part='guide'
        input=args
        name=target
      }
      const args=parseTool(name,input)
      const start=performance.now()
      const result=await this.execute(name,args)
      return this.visible('workflow_fast_response') ?
        this.hints.apply(name,args,result,start,performance.now()) : result
    }
    if (path === '/mcp' || path === '/mcp/compact') {
      const compact=path==='/mcp/compact'
      const primary=new Set(['browser_tabs','app_status','memory','skill','fast_response'])
      const routes:Tool[]=[
        {name:'tool_directory',description:'按任务找工具。空参数列分组，group 查组内用途，name 查参数。',
          inputSchema:{type:'object',properties:{group:{type:'string'},name:{type:'string'}},additionalProperties:false}},
        {name:'tool_call',description:'调用目录中的原生工具。name 是工具原名，args 是其参数对象。仍受页面、授权和暂停限制。',
          inputSchema:{type:'object',properties:{name:{type:'string'},args:{type:'object'}},required:['name','args'],additionalProperties:false}}
      ]
      const list=()=>allTools.filter(published).filter(t=>this.visible(t.name))
      const route=async(name:string,args:Record<string,unknown>)=>{
        if(!compact)return run(name,args)
        const items=list()
        if(name==='tool_directory'){
          if(args.name)return items.find(t=>t.name===args.name)??{error:'未找到可用工具'}
          const groups=directory(items)
          if(!args.group)return groups.map(({id,label,tools})=>({id,label,count:tools.length}))
          return groups.find(g=>g.id===args.group)?.tools.map(brief)??{error:'未知分组'}
        }
        const target=name==='tool_call'?args.name:name
        if(typeof target!=='string'||!items.some(t=>t.name===target))throw Error('工具不可用')
        return run(target,name==='tool_call'?args.args:args)
      }
      const mcp = new Server({ name: 'courseneedme', version: app.getVersion() }, { capabilities: { tools: {} },instructions: this.instructions + (compact?' 按需用 tool_directory({group}) 查任务组，tool_directory({name}) 查参数，再用 tool_call({name,args})。':'') })
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: compact ? [...routes,...list().filter(t=>primary.has(t.name)) as Tool[]] : list() as Tool[] }))
      mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
        try {
          const result = await route(req.params.name, req.params.arguments??{})
          const { jpeg, ...details } = result ?? {}
          return {
            content: jpeg
              ? [
                  { type: 'text', text: JSON.stringify(details) },
                  { type: 'image', mimeType: 'image/jpeg', data: jpeg }
                ]
              : [{ type: 'text', text: JSON.stringify(result) }]
          }
        } catch (err) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify(failure(err)) }] }
        }
      })
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      })
      res.once('close', () => void mcp.close().catch(() => {}))
      await mcp.connect(transport)
      await transport.handleRequest(req, res, body)
      return
    }
    const name = path.match(/^\/api\/v1\/tools\/([a-z_]+)$/)?.[1]
    if (!name) return json(404, { error: '未知路径' })
    try {
      return json(200, await run(name, body))
    } catch (err) {
      return json(400, failure(err))
    }
  }
}
