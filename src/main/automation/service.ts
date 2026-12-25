import {parseSkill} from './workflows/skill'
import { Approvals } from './approval'
import { bulkKeys, permissionKeys, permissionModes, permissions, type Mode, type Modes, type Permission, type PermissionInfo } from '../../shared/permissions'
import type { PluginLearningPack, PluginPermissionGroup } from '../../shared/plugins'
import { isGameFrame } from '../classic'
import { Runtime } from './workflows/runner'
import { domWatch } from './workflows/dom'
import { templates } from './workflows/templates'
import { sources } from './workflows/compiler'
import { compile } from './workflows/compiler'
import type { Host } from './workflows/events'
import { pending } from './network'
import { LearningLibrary } from './workflows/library'
import { join } from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { app, nativeImage, type NativeImage, type WebFrameMain, type WebContents } from 'electron'
import { searchTranscript } from '../../shared/transcriptSearch'
import type { AiAction, AiState, TranscribeJobInfo } from '../../shared/types'
import { delta as pixelDelta } from './screen'
import { spatialRead } from './spatialTools'
import { spatialCompute } from './spatialCompute'
import { sceneBridge } from './sceneBridge'
import { structurePort } from './spatialStructure'
import { spatialOrbit } from './spatialOrbit'
import { trackingFrame,visualAnchor } from './spatialTrack'
import { spatialRegions } from './spatialRegions'
import { spatialDraw } from './spatialDraw'
import { spatialPixels } from './spatialPixels'
import { spatialMath } from './spatialMath'
import { NativeExtensions } from '../extensions'
import { extensions, ownerOfTool, entryName } from '../../shared/extensions'
import type { IpcDeps } from '../ipc'
import type { Passwords } from '../passwords'
import { toSrt, toText } from '../transcribe/formats'
import { Sheets } from './sheets'
import { Observer, Memory, diff } from './observe'
import { actions, navigation, parseTool, failure, tools, MemoryRequired, SkillRequired } from './tools'
import { Usage } from './stats'
import { AiKeyboard } from './keyboard'
import { AiMouse } from './mouse'
import { Recordings } from './recorder'
import { Clips } from './clips'
import { Frames } from './frames'
import { pageCommand } from './page'
import { LocalApi } from './http'

type PageContext = {
  memory?: Memory
  id: number
  origin: string
  wc: WebContents
  loginAllowed?: boolean
  loginAuth?: Promise<void>
  frameSnapshot?: { token: string; frame: WebFrameMain; origin: string }
  frameList?: WebFrameMain[]
  spatialFrames?: Map<string,WebFrameMain>
  dispose: () => void
}
const loginApprovalRequired = (error: unknown) =>
  String(error instanceof Error ? error.message : error).includes('LOGIN_PAGE_APPROVAL_REQUIRED')
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
function site(url: string) {
  try {
    const u = new URL(url)
    if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return u.origin
  } catch {}
  return ''
}
// 仅在本机匹配；保留课程和资源标识，不使用临时签名作主键。
function stableUrl(raw: string) {
  try {
    const u = new URL(raw)
    if (!site(raw)) return ''
    for (const name of [...u.searchParams.keys()]) {
      if (
        /^(token|signature|expires|policy|key-pair-id|x-amz-signature|x-amz-date|x-amz-expires|x-amz-security-token)$/i.test(
          name
        )
      )
        u.searchParams.delete(name)
    }
    u.searchParams.sort()
    return u.href
  } catch {
    return ''
  }
}
function sameMedia(left: string, right: string) {
  if (!left || !right) return false
  if (left === right) return true
  const stable = stableUrl(left)
  if (!stable || stable !== stableUrl(right)) return false
  const u = new URL(stable)
  return !!u.search || /[a-z0-9_-]{12,}/i.test(u.pathname)
}
function publicStatus(job: TranscribeJobInfo) {
  const { id, status, percent, model, range, covered, missing, segmentCount, retryable } = job
  const error = job.error
  const code = error?.match(/HTTP\s*\d{3}|ERR_[A-Z_]+/i)?.[0] ?? null
  const reason = !error
    ? null
    : code
      ? '网络请求失败（' + code + '）'
      : /模型/.test(error)
        ? '识别模型不可用'
        : /清单|分片/.test(error)
          ? '清单或分片读取失败'
          : /音轨|解码|音频|区间/.test(error)
            ? '音频解码或定位失败'
            : '转写中断，请检查来源或本地设置'
  const silent = status === 'done' && segmentCount === 0
  return {
    id,
    status,
    percent,
    model,
    range,
    covered,
    missing,
    segmentCount,
    retryable,
    silent,
    ...(silent ? { hint: '该区间已完整解码但没有检测到人声，无需重试；可换到有人声的时间段。' } : {}),
    error: reason,
    error_code: code
  }
}
export class Automation {
  private api?: LocalApi
  private starting = false
  private sheets = new Sheets()
  private contexts = new Map<number, PageContext>()
  private downloads = new Map<number, PageContext>()
  private historyAllowed = false
  private approvals = new Approvals()
  async confirmDeveloperMode(autoApprove: boolean) {
    const parent=this.browser.window
    if(!parent)return false
    const detail=autoApprove
      ? '「自动同意询问」已保存为开启。确认后将立即恢复自动同意，请仅在可信环境中使用。'
      : '确认后将在右侧栏显示开发者选项。你可以随时在设置中关闭，停用所有开发者功能。'
    return (await this.approvals.show(parent,'developer',detail,false))===true
  }
  private ask = new Set<string>()
  private extra=new Set<string>()
  private pluginGroups: () => PluginPermissionGroup[] = () => []
  private pluginPromptList: () => string[] = () => []
  private pluginPackList: () => PluginLearningPack[] = () => []
  private pluginAutoApprove: (key: string) => boolean = () => false
  private pluginSetAutoApprove: (key: string, value: boolean) => Promise<void> = async () => {}
  usePlugins(
    groups: () => PluginPermissionGroup[],
    prompts: () => string[],
    autoApprove: (key: string) => boolean = () => false,
    setAutoApprove: (key: string, value: boolean) => Promise<void> = async () => {},
    packs: () => PluginLearningPack[] = () => [],
  ) {
    this.pluginGroups=groups
    this.pluginPromptList=prompts
    this.pluginAutoApprove=autoApprove
    this.pluginSetAutoApprove=setAutoApprove
    this.pluginPackList=packs
  }
  private pluginSignature=''
  pluginsChanged() {
    const packs=this.pluginPackList()
    const signature=JSON.stringify([this.pluginGroups(),this.pluginPromptList(),
      packs.map(pack=>[pack.id,pack.name,pack.revision,pack.enabled,
        pack.memory.map(item=>[item.file,item.hash]),pack.skills.map(item=>[item.file,item.hash])])])
    if(signature===this.pluginSignature)return
    this.pluginSignature=signature
    this.prunePermissionState()
    this.library?.syncPacks(packs)
    this.publish()
  }
  resetPluginLearning(pack: PluginLearningPack, kind: 'memory' | 'skill') {
    const library=this.learning
    library.syncPacks(this.pluginPackList())
    return { count: library.resetPack(pack.id, kind==='memory'?'memory':'workflow') }
  }
  pluginFeatureChanged(){
    if(this.bulkMode==='off')return
    this.clearBulkMode()
    this.publish()
  }
  private prunePermissionState() {
    const active=new Map<string,PermissionInfo>()
    for(const key of permissionKeys)active.set(key,permissions[key])
    for(const group of this.pluginGroups())for(const permission of group.permissions)active.set(permission.key,permission)
    const keep=(current:Set<string>,mode:Mode)=>{
      const next=new Set([...current].filter(key=>{
        const info=active.get(key)
        return !!info&&permissionModes(info).includes(mode)
      }))
      return next.size===current.size?undefined:next
    }
    const extra=keep(this.extra,'allow')
    if(extra){
      this.deps.settings.writeExtraPermissions([...extra])
      this.extra=extra
    }
    const ask=keep(this.ask,'ask')
    if(ask){
      this.deps.settings.writeAsk([...ask])
      this.ask=ask
    }
  }
  private permissionInfo(key:string):PermissionInfo|undefined {
    if(Object.hasOwn(permissions,key))return permissions[key as Permission]
    for(const group of this.pluginGroups()){
      const permission=group.permissions.find(item=>item.key===key)
      if(permission)return permission
    }
  }
  private modes():Modes {
    const allowed:Partial<Record<Permission,boolean>>={vault:this.fullVault,uploads:this.browser.uploadsAllowed,history:this.historyAllowed,extensions:this.extensionsAllowed}
    const entries:Record<string,Mode>={}
    for(const k of permissionKeys)entries[k]=this.ask.has(k)?'ask':(allowed[k]??this.extra.has(k))?'allow':'off'
    for(const group of this.pluginGroups())for(const p of group.permissions){
      const available=permissionModes(p)
      entries[p.key]=available.includes('ask')&&this.ask.has(p.key)?'ask':available.includes('allow')&&this.extra.has(p.key)?'allow':'off'
    }
    return entries as Modes
  }
  private setAsk(key:string,value:boolean) {
    const next=new Set(this.ask)
    if(value)next.add(key)
    else if(!next.delete(key))return
    this.deps.settings.writeAsk([...next])
    this.ask=next
  }
  private bulkMode:Mode='off'
  private setBulkMode(mode:Mode){
    this.bulkMode=mode
    this.deps.settings.writeBulkMode(mode)
  }
  private clearBulkMode(){
    if(this.bulkMode!=='off')this.setBulkMode('off')
  }
  private isBulkKey(key:string){
    return bulkKeys.includes(key as Permission)||
      this.pluginGroups().some(group=>group.permissions.some(permission=>permission.key===key))
  }
  private bulkPermissionKeys(){
    return [
      ...bulkKeys,
      ...this.pluginGroups().flatMap(group=>group.permissions.map(permission=>permission.key)),
    ]
  }
  private async applyBulk(mode:Mode){
    const pluginKeys=new Set(
      this.pluginGroups().flatMap(group=>group.permissions.map(permission=>permission.key)),
    )
    for(const key of this.bulkPermissionKeys()){
      const info=this.permissionInfo(key)
      if(!info)continue
      const available=permissionModes(info)
      let target:Mode=mode
      if(!available.includes(mode)){
        target=mode==='allow'&&available.includes('ask')?'ask':'off'
      }
      this.applyMode(key,target)
      if(pluginKeys.has(key))await this.pluginSetAutoApprove(key,mode==='allow'&&target==='ask')
    }
  }
  private changing=false
  async permission(key:string,mode:Mode) {
    if(this.changing)throw Error('请等待上次授权完成')
    this.changing=true
    try{return await this.updatePermission(key,mode)}finally{this.changing=false}
  }
  private async updatePermission(key:string,mode:Mode) {
    if(key==='all'){
      if(!['allow','ask','off'].includes(mode))throw Error('无效权限')
      if(mode==='allow' && !await this.approvals.show(this.browser.window!,'all',
          '同时开启密码管理。将覆盖内置权限和插件注册的权限；叉号可全部关闭。单独修改一项将退出总模式，其余权限保持不变。',false))return this.state()
      this.approvals.clear()
      await this.applyBulk(mode)
      this.setBulkMode(mode)
      this.publish()
      return this.state()
    }
    if(!['allow','off','ask'].includes(mode))throw Error('无效权限')
    const info=this.permissionInfo(key)
    if(!info)throw Error('无效权限')
    if(!permissionModes(info).includes(mode))throw Error(mode==='allow'?'该权限不能永久授权':'无效权限')
    if(this.modes()[key]===mode){
      if(this.isBulkKey(key)&&this.bulkMode!=='off'){
        this.clearBulkMode()
        this.publish()
      }
      return this.state()
    }
    if(mode==='allow' && info.risk!=='safe') {
      const detail=key==='loginPages'
        ? '开启后所有已连接的 AI 均可操作包含登录、密码或验证码的页面，可读取页面内容、DOM、截图、录制和交互，重启后仍有效。'
        : '开启后所有已连接的 AI 均可使用这项权限，重启后仍有效。'+
          (key==='vault'&&!this.deps.settings.get().passwordManagerEnabled?'将同时开启密码管理。':'')
      if(!await this.approvals.show(this.browser.window!,key,detail,false))return this.state()
    }
    this.approvals.clear()
    if(this.isBulkKey(key))this.clearBulkMode()
    this.applyMode(key,mode)
    this.publish()
    return this.state()
  }
  private applyMode(key:string,mode:Mode){
    const info=this.permissionInfo(key)
    if(!info||!permissionModes(info).includes(mode))throw Error(mode==='allow'?'该权限不能永久授权':'无效权限')
    if(key==='loginPages')for(const g of this.contexts.values())g.loginAllowed=false
    const enabled=mode==='allow'
    if(key==='vault'){
      if(mode!=='off'&&!this.deps.settings.get().passwordManagerEnabled){
        this.deps.settings.update({passwordManagerEnabled:true})
        this.deps.broadcastSettings()
      }
      this.saveVault(enabled?'full':null)
    } else if(key==='history'){
      this.browser.history.setAiAccess(enabled)
      this.historyAllowed=enabled
      if(!enabled)this.resetHistorySession()
    } else if(key==='extensions'){
      this.deps.settings.setAiExtensionsAllowed(enabled)
      this.extensionsAllowed=enabled
      if(!enabled)this.deps.transcribe.pauseAiDownloads()
    } else if(key==='uploads')this.browser.setUploadsAllowed(enabled)
    else {
      const next=new Set(this.extra)
      if(enabled)next.add(key)
      else next.delete(key)
      this.deps.settings.writeExtraPermissions([...next])
      this.extra=next
    }
    this.setAsk(key,mode==='ask')
    this.browser.permissionRevision++
  }
  private requestOnce(key:string,action:string,detail:string,run:()=>Promise<unknown>,decline?:()=>void) {
    const tab=this.browser.activeTab, api=this.api, revision=this.revision
    const wc=tab?.wc, url=wc?.getURL(), frame=wc?.mainFrame
    return this.approvals.start(this.browser.window!,key,action,detail,
      ()=>!!api?.url&&api===this.api&&!this.pauseReason&&revision===this.revision&&this.ask.has(key)&&
        tab===this.browser.activeTab&&!!wc&&!wc.isDestroyed()&&wc.mainFrame===frame&&wc.getURL()===url,
      ()=>this.execution.run(revision,run),mode=>{
        if(this.isBulkKey(key))this.clearBulkMode()
        this.applyMode(key,mode)
        this.publish()
      },decline)
  }
  readonly native: NativeExtensions
  private workflows=new Runtime()
  private workflowGuard=new AsyncLocalStorage<()=>void>()
  private library?:LearningLibrary
  private get learning(){
    if(!this.library){
      const library=new LearningLibrary(join(app.getPath('userData'),'learning'),id=>this.deps.settings.enabled(id))
      library.syncPacks(this.pluginPackList())
      this.library=library
    }
    return this.library
  }
  private skillSteps={read:0}
  skillPolicy(change?:{required:boolean;interval:number;first?:boolean}){
    const policy=this.learning.reviewPolicy(change,'skill')
    if(!policy.required)this.skillSteps={read:0}
    return policy
  }
  private skillStatus(){
    if(!this.deps.settings.enabled('skill'))return undefined
    const policy=this.learning.reviewPolicy(undefined,'skill')
    return policy.required?{...policy,readRemaining:Math.max(0,policy.interval-this.skillSteps.read)}:policy
  }
  private memorySteps={read:0,write:0}
  memoryPolicy(change?:{required:boolean;interval:number;first?:boolean}){
    const policy=this.learning.reviewPolicy(change)
    if(!policy.required)this.memorySteps={read:0,write:0}
    return policy
  }
  private memoryStatus(){
    if(!this.deps.settings.enabled('memory'))return undefined
    const policy=this.learning.reviewPolicy()
    if(!policy.required)return policy
    return {...policy,readRemaining:Math.max(0,policy.interval-this.memorySteps.read),
      writeRemaining:Math.max(0,policy.interval-this.memorySteps.write)}
  }
  // Only the external HTTP/MCP boundary advances these counters.
  private async externalTool(name:string,args:Record<string,any>){
    if(this.approvals.waiting ||
       ['app_status','workflow_cancel','workflow_status','workflow_result','keyboard_up','mouse_up',
        'page_snapshot','transcript_get','transcript_list','video_list','download_list','task_status',
        'task_result','clip_status','record_status','record_result','session_stats'].includes(name))
      return this.record(name,args)
    const skills=this.skillStatus()
    const memory=this.memoryStatus()
    if(!memory?.required&&!skills?.required)return this.record(name,args)
    const interval=memory?.required?memory.interval:Infinity
    const skillSteps=this.skillSteps
    const review=name==='workflow_find'||name==='workflow_get'
    const steps=this.memorySteps
    const read=name==='memory_find'||name==='memory_get'
    const write=name==='memory_save'
    if(!read&&!write&&!review){
      const due=[]
      if(steps.read>=interval)due.push('读取 memory({op:"find",args:{query:"相关关键词"}}) 或 get')
      if(steps.write>=interval)due.push('新建或更新 memory({op:"save",args:{body:"经验证的通用经验"}})，先查重，不存隐私，不编造')
      const skillDue=skills?.required && skillSteps.read>=skills.interval
      const prompt='用 skill({op:"find",args:{query:"任务关键词"}}) 或 get 查阅技能。只需查阅，建议按需新增、更新或调用技能。'
      if(due.length)throw new MemoryRequired('请先'+due.join('，并')+'。'+(skillDue?'同时请'+prompt+'顺序不限。':'')+'完成后重试原调用。')
      if(skillDue)throw new SkillRequired(prompt)
      if(skills?.required)skillSteps.read++
      if(memory?.required){steps.read++;steps.write++}
      return this.record(name,args)
    }
    const result=await this.record(name,args)
    if(typeof result?.total==='number'||result?.id||Array.isArray(result)){
      if(read)steps.read=0
      if(review)skillSteps.read=0
    }
    if(write && result?.id && result?.revision)steps.write=0
    return result
  }
  writingPreference(id:'memory'|'skill',allow?:boolean){
    if(!['memory','skill'].includes(id)||(allow!==undefined&&typeof allow!=='boolean'))throw Error('无效拓展设置')
    return this.learning.config(allow,id).autoLearn
  }
  panelRequest(id:'memory'|'skill'|'fast_response',name:string,args:Record<string,any>){
    if(!this.deps.settings.enabled(id))throw Error('EXTENSION_DISABLED')
    if(id!=='fast_response'){
      if(name==='active'||name==='autoLearn')return this.learning.config(name==='active'?undefined:args.enabled,id)
      if(name==='purge'){
        if(this.learning.lookup(args.id).kind!==(id==='skill'?'workflow':'memory'))throw Error('条目类型不符')
        return this.learning.purge(args.id,args.revision)
      }
    }
    if(ownerOfTool(name)?.id!==id && !(id==='skill'&&name==='parseSkill') &&
       !(id==='fast_response'&&['validate','active','cancel','runs'].includes(name)))throw Error('拓展接口不匹配')
    if(name==='memory_find')args.kind='memory'
    return this.learningRequest(name,args,true)
  }
  private learningRequest(name:string,args:Record<string,any>,local=false):any{
    if(name==='workflow_fast_response'){
      const a=args
      const options={
        next:'fast_response({op:"validate",args:{tab,definition}}) 校验，valid=true 后 op=run，随后 status、result 只传 args.runId。捕捉瞬间先监听再触发。',
        visual:'单个可区分色块：传 region:{x,y,width,height,unit:百分比用percent或像素用px},color:#RRGGBB，默认 observe。只在确认命中唯一且授权点击时指定 action=click。返回定义只监听一次。多个同色物体不能点击平均中心，按候选区分开监听。mode=locate 可同帧试测多个颜色，查看匹配像素、区域占比和视口中心，不会执行点击。',
        more:'DOM 出现查 fast_response({op:"help",args:{template:"builtin-1"}})，颜色监听 builtin-4，表格 builtin-5。重复任务用有界 while，先监听再触发，设置超时与退出条件。'
      }
      if(!a.region || !a.color)return options
      const watch={id:'target',source:'color',region:a.region,color:a.color,tolerance:a.tolerance,
        threshold:a.threshold,once:true,fps:30}
      const steps:any[]=[{op:'wait',watch:'target',timeoutMs:10000,as:'hit'}]
      if(a.action==='click')steps.push({op:'call',tool:'mouse_click',args:{
        x:{ref:'hit.viewportCenter.x'},y:{ref:'hit.viewportCenter.y'}}})
      steps.push({op:'return',value:{ref:'hit.viewportCenter'}})
      return {...options,definition:{schemaVersion:1,limits:{timeoutMs:12000,maxActions:1},watch:[watch],steps}}
    }
    if(name==='workflow_help'){
      if(args.template)return templates.find(t=>t.id===args.template)??{error:'模板不存在'}
      return {templates:templates.map(({id,title,when})=>({id,title,when})),sources,
        format:'{schemaVersion:1,metadata:{name},inputs:JSONSchema,limits:{timeoutMs,maxSteps,maxActions},buffers:[],watch:[],steps:[]}',
        watch:'{id,source,target:{selector},condition:{textContainsAny,exists,visible},since:"step.begin",once:true,onMatch:[extract,freeze,emit,set,mark,release]}。工具事件指定 tool,phase=begin/success/failure；视觉可指定 region 或 buffer，color=#RRGGBB，threshold 为 0–1。',
        nodes:'{op,as}。call(tool,args),if(test,then,elif,else),while(test,body,maxIterations),forEach(items,body),break,continue,wait(watch,timeoutMs),all/race(watches),set(key,value),timer(key,ms),awaitTimer(key),sleep(ms),mark(key),capture(region),freeze(buffer,postMs),extract(source,path,fields,column,aggregate),compute(code,input),emit/return(fields 或 value),invoke(workflow,revision,inputs),fail。',
        conditions:'{eq:[{ref:"inputs.name"},"A"]}，支持 ne lt gt lte gte contains in match exists truthy all any not。引用仅通过 {ref:"变量.路径"}。先校验再运行，不保存临时句柄。'}
    }
    if(local&&name==='parseSkill')return parseSkill(args.markdown)
    if(local&&name==='validate')return compile(args.definition,undefined,n=>this.visible(n),(id,rev)=>this.learning.lookup(id,rev).definition)
    if(local&&name==='active')return {active:this.workflows.status()??null,generation:this.learning.generation}
    if(local&&name==='cancel')return this.workflows.read('workflow_cancel',args,this.browser.window!.webContents)
    if(local&&name==='runs')return this.learning.runs()
    if(!/^(memory|workflow)_(find|get|save|manage)$/.test(name))throw Error('未知操作')
    const a=local?parseTool(name,args):args
    if(name==='memory_find'&&!this.deps.settings.enabled('skill'))a.kind='memory'
    if(!local&&a.tab&&name.endsWith('_find'))a.scope=new URL(this.context(a.tab).wc.getURL()).hostname
    if(name==='workflow_save'&&!a.definition&&!a.markdown)throw Error('请提供 SKILL.md 或可执行定义')
    if(name==='workflow_save'&&a.definition===null){a.capabilities=[];a.writes=false}
    if(name==='workflow_save'&&a.definition&&!a.draft){
      const plan=compile(a.definition,undefined,n=>this.visible(n),(id,rev)=>this.learning.lookup(id,rev).definition)
      a.capabilities=plan.required
      a.writes=plan.writes
    }
    if(!local&&name.endsWith('_find'))a.unavailable=Object.keys(tools).filter(n=>!this.visible(n))
    return this.learning.request(name,a,local)
  }
  private spatialSession=randomUUID()
  private extensionsAllowed = false
  private visible(name: string) {
    const owner = ownerOfTool(name)
    return !owner || this.deps.settings.enabled(owner.id)
  }
  private historyRevision = 0
  private historyIds = new Set<number>()
  private grant: ReturnType<Passwords['readGrant']> = null
  private get fullVault() { return this.grant === 'full' }
  private vaultRevision = 0
  private tokens?: AiState['tokens']
  private last = ''
  private recent: string[] = []
  private transcripts = new Map<string, PageContext>()
  private detachWindow?: () => void
  private keyboard: AiKeyboard
  private mouse: AiMouse
  private recordings=new Recordings()
  private clips=new Clips()
  private frames?: Frames
  private usage = new Usage()
  private busy = false
  private suspended = false
  private get browser() {
    return this.deps.browser
  }
  constructor(
    private deps: IpcDeps,
    private passwords: Passwords
  ) {
    this.approvals.describe = (key) => this.permissionInfo(key)
    this.native = new NativeExtensions(deps, () => {
      if(this.workflows.active?.plan.required.some((n:string)=>ownerOfTool(n)?.id==='video'))this.workflows.stop()
      this.recordings.clear()
      this.clips.clear()
      this.frames?.cancel()
      this.frames = undefined
      if (ownerOfTool(this.last)?.id === 'video') this.revision++
    }, () => {
      if(this.workflows.active?.plan.required.some((n:string)=>ownerOfTool(n)?.id==='spatial'))this.workflows.stop()
      this.spatialSession=randomUUID()
      if (ownerOfTool(this.last)?.id === 'spatial') {
        this.revision++
        this.mouse.release()
        this.keyboard.release()
      }
    },id=>{
      if(id==='skill')this.skillSteps={read:0}
      if(id==='memory')this.memorySteps={read:0,write:0}
      if(id==='fast_response')this.workflows.clear()
      if(id==='skill'&&this.workflows.active?.a.id)this.workflows.stop()
      if(!(['memory','skill','fast_response'] as const).some(key=>deps.settings.enabled(key))){
        this.library?.close()
        this.library=undefined
      }
    })
    this.extra=new Set(deps.settings.readExtraPermissions())
    this.approvals.autoApprove = (key) => {
      const settings = this.deps.settings.get()
      return (settings.developerMode && settings.autoApproveAsk) || this.pluginAutoApprove(key)
    }
    this.ask=new Set(deps.settings.readAsk())
    for(const keys of [this.extra,this.ask]){
      if(keys.delete('media')){
        keys.add('camera')
        keys.add('microphone')
        if(keys===this.extra)deps.settings.writeExtraPermissions([...keys])
        else deps.settings.writeAsk([...keys])
      }
    }
    this.browser.approveAction=async(wc,key,detail)=>{
      if(!this.api?.url||this.pauseReason||wc!==this.browser.activeTab?.wc||this.browser.activeTab.incognito)return false
      const mode=this.modes()[key]
      if(mode!=='ask')return mode==='allow'
      return new Promise<boolean>(resolve=>{
        this.requestOnce(key,'browser_permission',detail,async()=>{
          resolve(true)
          return {ok:true,authorized:true}
        },()=>resolve(false))
      })
    }
    this.browser.askUpload=(origin,valid)=>{
      if(!this.ask.has('uploads')||!this.api?.url||this.pauseReason)return undefined
      return new Promise<boolean>(resolve=>{
        this.requestOnce('uploads','file_upload','接收网站：'+origin+'。本次允许浏览目录并提交一次选中的文件。',async()=>{
          if(!valid())throw Error('页面已变化')
          resolve(true)
          return {ok:true, message:'请读取文件选择器快照'}
        },()=>resolve(false))
      })
    }
    this.extensionsAllowed = deps.settings.aiExtensionsAllowed
    try { this.historyAllowed = this.browser.history.hasAiAccess() } catch { this.historyAllowed = false }
    try { this.grant = passwords.readGrant() } catch { this.grant = null }
    this.bulkMode = deps.settings.readBulkMode()
    if(deps.settings.freshProfile && Object.values(this.modes()).every(m=>m==='off')){
      const initialAsk=bulkKeys.filter(key=>key!=='loginPages')
      deps.settings.writeAsk(initialAsk)
      this.ask=new Set(initialAsk)
      this.setBulkMode('ask')
      deps.settings.update({passwordManagerEnabled:true})
    }
    this.keyboard = new AiKeyboard(this.browser)
    this.mouse = new AiMouse(this.browser)
    this.browser.aiControlsPage = () => !!this.api?.url && !this.pauseReason &&
      !!this.browser.activeTab && !this.browser.activeTab.incognito && !this.browser.activeTab.historyPage
    this.browser.onUserInput = () => this.pause('interrupted')
  }
  private pauseReason: AiState['pauseReason'] = null
  private pauseUntil = 0
  private pauseTimer?: ReturnType<typeof setTimeout>
  private revision = 0
  private execution = new AsyncLocalStorage<number>()
  private pause(reason: 'manual' | 'interrupted') {
    if (!this.api?.url || this.pauseReason === 'manual') return
    const first = !this.pauseReason
    if (this.pauseReason !== reason) this.usage.summary[reason]++
    this.pauseReason = reason
    const ms = reason === 'manual' ? 120000 : 15000
    this.pauseUntil = Date.now() + ms
    clearTimeout(this.pauseTimer)
    this.pauseTimer = setTimeout(() => reason === 'manual' ? this.stop() : this.resume(), ms)
    if (first) {
      this.approvals.interrupt()
      this.workflows.stop()
      this.recordings.interrupt()
      this.clips.pause()
      this.revision++
      this.frames?.cancel()
      this.mouse.release()
      this.keyboard.release()
      this.browser.aiPointer.pause()
      this.browser.send('ai-address', null)
    }
    this.publish()
  }
  private clearPause() {
    clearTimeout(this.pauseTimer)
    this.pauseReason = null
    this.pauseUntil = 0
  }
  private resume() {
    if (!this.api?.url || !this.pauseReason) return
    this.clearPause()
    this.browser.startPointer()
    this.publish()
  }
  private guard() {
    this.workflowGuard.getStore()?.()
    const revision = this.execution.getStore()
    if (revision === undefined) return
    if (this.pauseReason) throw Error((this.pauseReason === 'manual' ? '用户主动暂停' : '用户操作打断，已自动暂停') +
      '，仅可读取，请等待并轮询服务状态')
    if (revision !== this.revision) throw Error('操作已取消，请重新确认页面')
  }
  state(): AiState {
    return {
      url: this.api?.url ?? '',
      prompt: this.api?.url ? this.api.prompt : '',
      pauseReason: this.pauseReason,
      pauseUntil: this.pauseUntil,
      allAllowed:this.bulkMode==='allow', bulkMode:this.bulkMode,
      permissions:this.modes(),
      pluginPermissions:this.pluginGroups(),
      historyAllowed: this.historyAllowed,
      uploadsAllowed: this.browser.uploadsAllowed,
      extensionsAllowed: this.extensionsAllowed,
      fullVault: this.fullVault,
      tokens: this.tokens,
      last: this.last,
      recent: this.recent,
      stats:this.api?.url ? this.usage.summary : undefined,
    }
  }
  private publish() {
    this.browser.send('ai', this.state())
  }
  private remove(id: number) {
    this.workflows.clear(id)
    this.recordings.clear(id)
    this.sheets.clear(id)
    this.clips.clear(id)
    const g = this.contexts.get(id)
    if (g) { this.mouse.release(g.wc); this.keyboard.release(g.wc) }
    g?.dispose()
    this.contexts.delete(id)
    if (this.frames?.tab === id) {
      this.frames.cancel()
      this.frames = undefined
    }
    for (const [n, owner] of this.transcripts) if (owner === g) this.transcripts.delete(n)
    for (const [n, owner] of this.downloads) if (owner === g) this.downloads.delete(n)
    this.publish()
  }
  stop() {
    this.approvals.clear()
    this.browser.cancelUploads()
    this.recordings.clear()
    this.workflows.clear()
    this.sheets.clear()
    this.revision++
    this.clearPause()
    this.mouse.release()
    this.keyboard.release()
    this.spatialSession=randomUUID()
    this.browser.aiPointer.destroy()
    this.detachWindow?.()
    this.detachWindow = undefined
    this.deps.transcribe.pauseAiDownloads()
    this.api?.close()
    this.api = undefined
    this.browser.setDevAiAddress('')
    this.resetHistorySession()
    this.vaultRevision++
    this.tokens = undefined
    this.last = ''
    this.recent = []
    for (const id of this.contexts.keys()) this.remove(id)
    this.publish()
  }
  accountRemoved() {
    this.vaultRevision++
    this.publish()
  }
  resetVault() {
    this.clearBulkMode()
    this.approvals.clear()
    this.saveVault(null)
    this.publish()
  }
  private saveVault(grant: ReturnType<Passwords['readGrant']>) {
    this.setAsk('vault',false)
    this.passwords.saveGrant(grant)
    this.grant = grant
    this.vaultRevision++
  }

  // 页面上下文只用于绑定异步操作的目标，标签页本身无需单独授权。
  private modalContexts = new WeakMap<WebContents,PageContext>()
  private context(id: number, background = false) {
    const tab = background
      ? this.browser.ordinaryTab(id)
      : (this.browser.activeTab?.id === id ? this.browser.activeTab : undefined)
    if (!tab || tab.id !== id || tab.incognito || tab.failedUrl || tab.wc.isDestroyed())
      throw Error('请选择普通网页')
    const wc = tab.wc,
      origin = site(wc.getURL())
    if (!origin || origin !== wc.mainFrame.origin) throw Error('请先打开普通网页')
    if (tab.dialogs?.question?.private) throw Error('用户正在处理私密对话框，请等待')
    const surface=tab.dialogs?.wc
    if (surface) {
      let ctx=this.modalContexts.get(surface)
      if (!ctx) {
        ctx={id,wc:surface,origin:'null',dispose:()=>{}}
        this.modalContexts.set(surface,ctx)
      }
      return ctx
    }
    const current = this.contexts.get(id)
    if (current?.origin === origin && current.wc === wc) return current
    if (current) this.remove(id)
    const revoke = () => this.remove(id)
    const nav = (_: unknown, url: string) => {
      this.workflows.clear(id)
      this.recordings.clear(id)
      this.clips.clear(id)
      this.mouse.release(wc)
      this.keyboard.release(wc)
      if (site(url) !== origin) return revoke()
      const g = this.contexts.get(id)
      if (g) {
        this.sheets.clear(id)
        g.memory = undefined
        g.loginAllowed = false
        g.frameSnapshot = undefined
        g.frameList = undefined
        this.publish()
      }
      if (this.frames?.tab === id) {
        this.frames.cancel()
        this.frames = undefined
      }
    }
    wc.on('did-navigate', nav)
    wc.once('destroyed', revoke)
    this.contexts.set(id, {
      id,
      origin,
      wc,
      loginAllowed: false,

      dispose: () => {
        wc.off('did-navigate', nav)
        wc.off('destroyed', revoke)
      }
    })
    return this.contexts.get(id)!
  }
  async accounts() {
    const tab = this.browser.activeTab
    const origin = this.passwords.site()?.origin
    if (!tab || tab.incognito || !origin || !this.deps.settings.get().passwordManagerEnabled)
      return []
    return (await this.passwords.list(origin)).map(({ id, username, description, wildcard }) => ({
      id,
      username,
      description,
      wildcard
    }))
  }
  async change(action: AiAction, _id = 0, _value = 0): Promise<AiState> {
    if (action === 'stop') this.stop()
    else if (action === 'pause') this.pause('manual')
    else if (action === 'resume') this.resume()
    else if (action === 'start') {
      if (this.starting || this.api) throw Error('服务正在运行')
      this.usage = new Usage()
      const skill=this.skillStatus()
      const memory=this.memoryStatus()
      const initial=memory?.required&&memory.first?memory.interval:0
      this.skillSteps={read:skill?.required&&skill.first?skill.interval:0}
      this.memorySteps={read:initial,write:initial}
      this.starting = true
      const api: LocalApi = new LocalApi((name, args) => {
        if (this.api !== api) throw Error('会话已结束')
        return this.externalTool(name, args)
      }, name => this.visible(name),id=>this.visible('clip_status')?(this.clips.file(id)??this.recordings.file(id)):undefined,()=>this.pluginPromptList())
      this.api = api
      const win = this.browser.window!
      const close = () => {
        if (this.api === api) this.stop()
      }
      win.once('closed', close)
      this.detachWindow = () => {
        win.off('closed', close)
      }
      try {
        await api.start()
        if (this.api !== api || win.isDestroyed()) throw Error('已停止')
        this.browser.startPointer()
        this.browser.setDevAiAddress(api.url)
      } catch {
        api.close()
        if (this.api === api) this.stop()
        throw Error('启动失败，请确认当前页面及本机端口')
      } finally {
        this.starting = false
      }
    } else {
      const legacy = {allowUploads:'uploads',denyUploads:'uploads',allowExtensions:'extensions',denyExtensions:'extensions',
        allowHistory:'history',denyHistory:'history',resetVault:'vault',fullVault:'vault'} as const
      if(Object.hasOwn(legacy,action))return this.permission(legacy[action],action.startsWith('allow')||action==='fullVault'?'allow':'off')
    }
    this.publish()
    return this.state()
  }
  private check(g: PageContext, requireService = true) {
    this.guard()
    const tab = this.browser.activeTab
    if (
      (requireService && !this.api?.url) ||
      (this.contexts.get(g.id) !== g && this.modalContexts.get(g.wc)!==g) ||
      !tab ||
      tab.dialogs?.question?.private || tab.surface !== g.wc ||
      tab.incognito ||
      tab.failedUrl ||
      g.wc.isDestroyed() ||
      (!this.modalContexts.has(g.wc) && site(g.wc.getURL()) !== g.origin) ||
      g.wc.mainFrame.origin !== g.origin
    )
      throw Error('请切换到目标普通网页')
  }
  private pageAccess(g?: PageContext) {
    const mode=this.modes().loginPages
    if(mode==='allow'||(mode==='ask'&&g?.loginAllowed))
      return {loginAccess:true,loginGate:false}
    return {loginAccess:false,loginGate:mode==='ask'}
  }
  private async authorizeLoginPage(g: PageContext) {
    if(g.loginAuth)return g.loginAuth
    const task=this.promptLoginPageAccess(g)
    g.loginAuth=task
    try{await task}finally{if(g.loginAuth===task)g.loginAuth=undefined}
  }
  private async promptLoginPageAccess(g: PageContext) {
    this.check(g)
    const url=g.wc.getURL(), frame=g.wc.mainFrame
    const ensure=()=>{
      this.check(g)
      if(g.wc.getURL()!==url||g.wc.mainFrame!==frame)throw Error('页面已变化，请重新确认')
    }
    if(this.approvals.autoApprove('loginPages')){
      if(this.modes().loginPages==='ask')g.loginAllowed=true
      return
    }
    const parent=this.browser.window
    if(!parent||parent.isDestroyed())throw Error('无法确认页面访问权限')
    ensure()
    const detail=g.origin+' · 当前页面包含登录、密码或验证码输入。允许后，本次打开期间可在该页面使用截图、DOM、录制和交互；刷新、跳转或重新打开后需要重新确认。'
    const choice=await this.approvals.show(parent,'loginPages',detail,true)
    ensure()
    if(choice==='never'){
      this.rememberLoginPagePermission('off')
      throw Error('用户已关闭登录和密码相关页面操作权限')
    }
    if(choice!==true&&choice!=='always')throw Error('用户未允许操作登录和密码相关页面')
    if(choice==='always'){
      const persistent=await this.approvals.show(parent,'loginPages',
        '将持续允许所有已连接的 AI 操作包含登录、密码或验证码的页面，包括截图、DOM、录制和交互，重启后仍有效。确认后也会放行当前页面。',false)
      ensure()
      if(persistent!==true)throw Error('未开启登录和密码相关页面操作权限，本次也未放行')
      this.rememberLoginPagePermission('allow')
      return
    }
    if(this.modes().loginPages==='ask')g.loginAllowed=true
  }
  private rememberLoginPagePermission(mode:'allow'|'off'){
    if(this.isBulkKey('loginPages'))this.clearBulkMode()
    this.applyMode('loginPages',mode)
    this.publish()
  }
  private async execute(g: PageContext, name: string, args: Record<string, any>, prompt = true) {
    this.check(g)
    const frame = g.wc.mainFrame, url = g.wc.getURL()
    args={...args,internalFilePicker:!!this.browser.activeTab?.filesReady?.()}
    const run = async () => {
      const pageArgs={...args,...this.pageAccess(g),...(prompt?{}:{loginGate:false})}
      const code =
        '(' + pageCommand.toString() + ')(' + [g.origin, name, pageArgs].map((v) => JSON.stringify(v)).join(',') + ')'
      return await g.wc.executeJavaScriptInIsolatedWorld(4271, [{ code }])
    }
    let value
    try { value = await run() } catch (error) {
      if(!prompt||!loginApprovalRequired(error))throw error
      await this.authorizeLoginPage(g)
      this.check(g)
      if (g.wc.mainFrame !== frame || g.wc.getURL() !== url) throw Error('页面已变化')
      value = await run()
    }
    this.check(g)
    if (g.wc.mainFrame !== frame) throw Error('页面已变化')
    return value
  }
  private async childCommand(g: PageContext, frame: WebFrameMain, op: string, args: Record<string, any>) {
    this.check(g)
    const origin = site(frame.url)
    if (!origin || origin !== frame.origin || frame.detached || frame.top !== g.wc.mainFrame)
      throw Error('内嵌页面已变化')
    const send = async () => {
      const id = randomUUID(),
        channel = 'course:player:' + id,
        ipc = frame.ipc
      return await new Promise<any>((resolve, reject) => {
        const timer = setTimeout(
          () => {
            ipc.removeListener(channel, reply)
            reject(Error(op==='spatial_surface'||args.spatial?'内嵌画布响应超时':'内嵌播放器响应超时'))
          },
          (op==='spatial_surface' && args.canvasId)||(op==='frame_rect'&&args.spatial)
            ? (args.reveal?6000:2500)
            : op === 'video_list' || op === 'spatial_surface'|| op === 'safe_view' ? 1200 : 12000
        )
        function reply(_: Electron.IpcMainEvent, response: any) {
          clearTimeout(timer)
          if (response.error) reject(Error(response.error))
          else resolve(response.value)
        }
        ipc.once(channel, reply)
        try {
          frame.send('course:player', { id, origin, op, args:{...args,...this.pageAccess(g)} })
        } catch (err) {
          clearTimeout(timer)
          ipc.removeListener(channel, reply)
          reject(err)
        }
      })
    }
    let value
    try { value = await send() } catch (error) {
      if(!loginApprovalRequired(error))throw error
      await this.authorizeLoginPage(g)
      this.check(g)
      if (frame.isDestroyed() || frame.detached || frame.top !== g.wc.mainFrame) throw Error('内嵌页面已变化')
      value = await send()
    }
    this.check(g)
    if (frame.isDestroyed() || frame.detached || frame.origin !== origin) throw Error('内嵌页面已变化')
    return value
  }
  private async players(g: PageContext) {
    const main = g.wc.mainFrame
    const children = main.framesInSubtree.filter((f) => f !== main && site(f.url)).slice(0, 48)
    const groups = await Promise.all(
      [main, ...children].map(async (frame) => {
        const list =
          frame === main
            ? await this.execute(g, 'video_list', {})
            : await this.childCommand(g, frame, 'video_list', {}).catch(() => [])
        return list.map((player: any) => ({ frame, local: player.index, player }))
      })
    )
    return groups
      .flat()
      .slice(0, 101)
      .map(({ frame, local, player }, index) => ({
        frame,
        local,
        player: { ...player, index, embedded: frame !== main }
      }))
  }
  private async playerOp(g: PageContext, op: string, args: Record<string, any>) {
    const entry = args.binding ?? (await this.players(g))[args.index]
    if (!entry) throw Error('未找到播放器，请重新调用 video_list')
    const { frame, local } = entry
    const { binding, ...options } = args
    if (frame === g.wc.mainFrame) {
      const value = await this.execute(g, op, { ...options, index: local })
      if (value && typeof value.index === 'number') value.index = args.index
      return value
    }
    if (!(await this.execute(g, 'safe_view', {}))) throw Error('登录页禁止操作视频')
    let value = await this.childCommand(g, frame, op, { ...options, index: local, embedded: true })
    if (op === 'video_rect' || (op === 'video_frame' && !value.jpeg)) {
      let current: WebFrameMain = frame
      while (current !== g.wc.mainFrame) {
        const parent = current.parent
        if (!parent) throw Error('内嵌页面已变化')
        const rect = { rect: value, child: parent.frames.indexOf(current) }
        value =
          parent === g.wc.mainFrame
            ? await this.execute(g, 'frame_rect', rect)
            : await this.childCommand(g, parent, 'frame_rect', rect)
        current = parent
      }
    }
    if (value && typeof value.index === 'number') value.index = args.index
    return value
  }
  private async watching(g: PageContext, args?: Record<string, any>) {
    const rect = args ? await this.playerOp(g, 'video_rect', args).catch(() => undefined) : undefined
    this.check(g)
    const tab = this.browser.activeTab!
    return this.browser.aiPointer.watchVideo(tab.view.getBounds(), tab.fit * g.wc.getZoomFactor(), rect)
      .catch(() => () => {})
  }

  private async capture(g: PageContext, args: Record<string, any>, video: boolean) {
    const page = g.wc.getURL()
    const region = video
      ? await this.playerOp(g, 'video_frame', args)
      : await this.execute(g, 'browser_screenshot', args)
    if (!region?.jpeg && !this.pageAccess(g).loginAccess) {
      const children = g.wc.mainFrame.framesInSubtree.filter((f) => f !== g.wc.mainFrame && site(f.url))
      const results = await Promise.all(children.map((f) => this.childCommand(g, f, 'safe_view', {}).catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        // A frame without our preload response cannot expose protected inputs to the host; do not block ordinary pages.
        return /响应超时|内嵌页面已变化/.test(message)
      })))
      if (children.length > 48 || !results.every(Boolean)) throw Error('内嵌页面不允许截图')
    }
    if (!region || g.wc.getURL() !== page) throw Error('此页面不可截图')
    if(args.audioOnly)return {time:0,viewport:region,image:nativeImage.createEmpty()}
    if (region.jpeg) {
      const image = nativeImage.createFromDataURL(region.jpeg)
      if (image.isEmpty()) throw Error('无法获取视频帧')
      return { time: region.time, viewport: undefined, image }
    }
    const zoom = g.wc.getZoomFactor() * (this.browser.activeTab?.fit ?? 1)
    if (video && !(await this.execute(g, 'safe_view', {}))) throw Error('登录页禁止截屏')
    const crop = video
      ? {
          x: Math.max(0, Math.round(region.x * zoom)),
          y: Math.max(0, Math.round(region.y * zoom)),
          width: Math.round(region.width * zoom),
          height: Math.round(region.height * zoom)
        }
      : undefined
    let image: NativeImage | undefined
    for (let attempt = 0; attempt < 24; attempt++) {
      this.check(g)
      if (g.wc.isDestroyed()) throw Error('请切换到目标普通网页')
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const shot = await Promise.race([g.wc.capturePage(crop), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('画面读取超时，请等待页面就绪')), 9000)
        })]).finally(() => clearTimeout(timer))
        if (!shot.isEmpty()) {
          image = shot
          break
        }
      } catch (error) {
        if (error instanceof Error && /超时/.test(error.message)) throw error
      }
      await delay(50 + attempt * 10)
    }
    this.check(g)
    if (!image || g.wc.getURL() !== page) throw Error('无法获取当前画面')
    return {
      time: region.time,
      viewport: video ? undefined : region,
      image: image.getSize().width > args.width ? image.resize({ width: args.width }) : image
    }
  }
  private async record(name:string,a:Record<string,any>) {
    const usage=this.usage, start=Date.now()
    try {
      this.workflows.tool(name,'begin',0)
      const output=await this.run(name,a)
      const result=this.approvals.waiting && name!=='app_status'?this.approvals.notice():output
      this.workflows.tool(name,result?.ok===false?'failure':'success',Date.now()-start)
      usage.record(name,Date.now()-start,result)
      return result
    } catch(error) {
      this.workflows.tool(name,'failure',Date.now()-start)
      usage.record(name,Date.now()-start,null,error)
      throw error
    } finally { if(this.api?.url) this.publish() }
  }
  private observer(g:PageContext){
    return new Observer(g.memory??=new Memory(),g.wc,this.browser.window!.webContents,
      (n,args)=>this.execute(g,n,args),()=>this.capture(g,{width:Infinity},false),()=>this.check(g),
      (w,h)=>this.browser.aiPointer.coordinates(w,h),
      (id,jpeg,w,h)=>this.sheets.save(g.id,id,jpeg,w,h))
  }
  private async sequence(a:Record<string,any>){
    const allowed=new Set([...actions,'page_text','page_tables','page_find','page_ready','page_locate','page_snapshot',
      'page_assert','page_diff','page_hit_test','mouse_probe','mouse_hover','browser_screenshot','browser_screenshot_region'])
    let images=0
    const plan=a.steps.map(({action,...args}:any,index:number)=>{
      if(!allowed.has(action)||args.password || (args.tab!==undefined && args.tab!==a.tab)) throw Error('序列包含不允许的操作')
      const parsed=parseTool(action,{...args,tab:a.tab})
      const capture=action.startsWith('browser_screenshot')?parsed:parsed.observe?.screenshot
      if(capture&&!capture.captureOnly) {
        if(++images>1 || index!==a.steps.length-1) throw Error('仅序列末尾可返回一张图片')
      }
      return {action,args:parsed}
    })
    const results:any[]=[]
    let index=0, jpeg:string|undefined
    const g=this.context(a.tab),start=Date.now(),initial=g.wc.getURL()
    try {
      for(const step of plan) {
        this.check(g)
        if(g.wc.getURL()!==initial||g.wc.isLoadingMainFrame()) throw Error('页面已变化，请核对后继续')
        if(Date.now()-start>60000) throw Error('序列超时')
        this.workflows.tool(step.action,'begin',0)
        const stepTime=performance.now()
        const result=await this.perform(step.action,step.args).catch(e=>{
          this.workflows.tool(step.action,'failure',performance.now()-stepTime);throw e
        })
        this.workflows.tool(step.action,result?.ok===false?'failure':'success',performance.now()-stepTime)
        this.guard()
        const failed=result?.ok===false||result?.ready===false
        if(failed || !a.returnSteps || a.returnSteps.includes(index)) {
          if(result?.jpeg){jpeg=result.jpeg;delete result.jpeg}
          results.push({index,action:step.action,result})
        }
        if(failed)return {ok:false,code:result.code,failedStep:index,completed:index,results,jpeg}
        index++
      }
      return {ok:true,completed:index,results,jpeg}
    }catch(error){
      return {ok:false,failedStep:index,completed:index,results,...failure(error)}
    }finally{
      this.mouse.release()
      this.keyboard.release()
    }
  }
  private async perform(name:string,a:Record<string,any>):Promise<any>{
    this.guard()
    if(name==='browser_sequence') return this.sequence(a)
    if((!a.expect && !a.observe) || (!actions.has(name) && !navigation.has(name)))return this.operation(name,a)
    const o=a.observe??{}
    const before=(o.diff||o.wait==='changed')?await this.observer(this.context(a.tab)).baseline(o):{image:undefined,state:undefined}
    const result=await this.operation(name,a)
    this.guard()
    const observed:Record<string,any>={}
    try {
      const tab=name==='browser_open'?result.id:a.tab
      if(navigation.has(name) || result?.navigated) {
        if(!await this.waitReady(tab,o.timeoutMs??5000))return {ok:false,code:'TIMEOUT',actionCompleted:true,result}
        this.guard()
      }
      const observer=this.observer(this.context(tab))
      if(o.wait) {
        const ready=await observer.waitFor({...o,until:o.wait},before.image)
        observed.ready=ready
        if(!ready.ready) return {ok:false,code:'TIMEOUT',actionCompleted:true,result,observed}
      }
      if(o.diff && before.state) observed.diff=diff(before.state,await observer.state())
      if(o.queries)observed.matches=(await this.operation('page_find',{tab,queries:o.queries,offset:0,context:80})).matches
      if(o.snapshot)observed.snapshot=await this.operation('page_snapshot',{tab})
      const assertion=a.expect?await observer.assert(a.expect):undefined
      const screenshot=o.screenshot?await observer.screenshot(o.screenshot):{}
      return {ok:assertion?.ok??true,actionCompleted:true,code:assertion&&!assertion.ok?'ASSERTION_FAILED':undefined,
        result,observed,assertion,...screenshot}
    } catch(error){return {ok:false,actionCompleted:true,result,...failure(error)}}
  }
  private async run(name: string, a: Record<string, any>) {
    if(name==='session_stats') return this.usage.report()
    if(name==='app_status')return this.operation(name,a)
    if(this.approvals.waiting)return this.approvals.notice()
    const read = spatialRead(name,a) || (extensions.some(e => entryName(e.id) === name) && a.action !== 'enable') || ['workflow_fast_response','workflow_help','memory_find','memory_get','workflow_find','workflow_get','workflow_status','workflow_result','record_status','record_result','image_sheet','image_get','app_status', 'model_list', 'model_status', 'browser_tabs', 'browser_wait', 'browser_screenshot',
      'browser_screenshot_region','page_checkpoint','page_locate','page_hit_test','page_assert','page_ready','page_diff',
      'tabs_find', 'page_text', 'page_snapshot', 'page_find', 'page_select', 'page_markdown',
      'page_links', 'page_images', 'page_tables', 'video_list', 'task_status', 'task_result','clip_status',
      'download_list', 'transcript_list', 'transcript_get', 'vault_options'].includes(name) ||
      (name === 'browser_viewport' && !a.mode && a.zoom === undefined)
    if (this.pauseReason && name === 'history_list' && this.historyAllowed)
      return this.browser.history.forAI(a.query, a.offset, a.limit)
    if (!read && this.pauseReason) this.execution.run(this.revision, () => this.guard())
    // Library access must not move the pointer, release held keys or close a page during a run.
    if(['memory_find','memory_get','memory_save','workflow_find','workflow_get'].includes(name) && this.visible(name))
      return this.learningRequest(name,a)
    if(['workflow_status','workflow_cancel','workflow_result'].includes(name)&&this.visible(name)){
      const result=await this.workflows.read(name,a,this.browser.window!.webContents)
      if(name==='workflow_result' && !this.pauseReason && !a.compact && !a.artifact && !a.eventId &&
          result.done && this.deps.settings.enabled('memory') && ['completed','failed','timed_out'].includes(result.state)) {
        return {...result,learningHint:result.state==='completed'
          ? '执行结束不代表目标达成。核实页面结果后，若有新经验，结束前用 memory 查重并保存经验，复用步骤由 skill 保存。'
          : '检查失败原因。可复现的坑用 memory 查重，再用 save 记录条件和纠正方法，不保存隐私或临时句柄。'}
      }
      return result
    }
    if(this.workflows.active?.plan.writes&&!read&&!name.startsWith('workflow_'))throw Error('WORKFLOW_BUSY')
    if (this.busy) throw Error('请等待上次调用完成')
    if (!read && name!=='canvas_gesture' && !name.startsWith('mouse_') && !name.startsWith('keyboard_')) {
      this.mouse.release()
      this.keyboard.release()
    }
    this.busy = true
    try {
      this.last = name
      this.recent = [
        new Date().toLocaleTimeString('zh-CN') + ' · ' + name + (a.tab ? ' · #' + a.tab : ''),
        ...this.recent
      ].slice(0, 20)
      this.publish()
      if (!read) this.browser.revealWindow()
      if (read && this.pauseReason) return await this.operation(name, a)
      const t=this.browser.activeTab
      const layer=t?.dialogs
      if (!layer || t.incognito || (name==='browser_type' && a.password) || (a.tab!==undefined && a.tab!==t.id) ||
          !/^(page_|browser_|keyboard_|mouse_)/.test(name) || navigation.has(name))
        return await this.execution.run(this.revision, () => this.perform(name, a))
      const changed = () => ({ok:false,code:layer.wc?'DIALOG_PENDING':'DIALOG_CLOSED',
        modal:!!layer.wc,suggestion:'重新读取 page_snapshot 或 browser_screenshot'})
      const before=layer.wc
      if(before) await layer.ready
      if(before!==layer.wc) return changed()
      let notify!:()=>void
      const signal = new Promise<any>(resolve=>{
        notify=()=>{
          this.revision++
          resolve(layer.wc?changed():{ok:true,modal:false,dialogClosed:true})
        }
        layer.once('change',notify)
      })
      try {
        return await Promise.race([signal,this.execution.run(this.revision, () => this.perform(name,a))])
      } finally {layer.off('change',notify)}
    } finally {
      this.busy = false
    }
  }
  private async waitReady(id: number, timeout: number) {
    const start = Date.now()
    while (this.api?.url && Date.now() - start < timeout) {
      this.guard()
      const tab = this.browser.ordinaryTab(id)
      if (!tab || this.browser.activeTab !== tab) return false
      const origin = site(tab.wc.getURL())
      if (origin && origin === tab.wc.mainFrame.origin && (tab.dialogs?.wc || !tab.wc.isLoadingMainFrame())) return true
      await delay(50)
    }
    return false
  }
  private historyPage() {
    return this.browser.tabsState().tabs.find(t => t.historyPage === 'ai')
  }

  private resetHistorySession() {
    this.historyRevision++
    this.historyIds.clear()
    const page = this.historyPage()
    if (page && this.browser.window && !this.browser.window.isDestroyed()) this.browser.closeTab(page.id)
  }

  private async closeHistoryPreview() {
    const page = this.historyPage()
    this.historyIds.clear()
    if (!page) return
    const win = this.browser.window
    try {
      if (win) await this.browser.aiPointer.toolbar(win, this.browser.activeTab?.id === page.id ?
        'history' : { history: page.id, close: true }).catch(() => {})
      this.guard()
      if (this.historyPage()?.id === page.id) this.browser.closeTab(page.id)
    } finally {
      this.browser.endToolbarAction()
    }
  }

  private async historyAction(name: string, a: Record<string, any>,once=false) {
    const revision = this.historyRevision
    const check = (id?: number) => {
      this.guard()
      if ((!once && !this.historyAllowed) || revision !== this.historyRevision)
        throw Error('用户未授权查看浏览记录，请用户在 AI权限管理中开启浏览记录权限')
      if (id !== undefined && this.browser.activeTab?.id !== id) throw Error('浏览记录页面已切换')
    }
    check()
    if (this.suspended) throw Error('正在截帧')
    const win = this.browser.window!
    const pointer = this.browser.aiPointer
    const existing = this.historyPage()
    try {
      if (name === 'history_open') {
        if (!existing || !this.historyIds.has(a.id)) throw Error('请先搜索并选择当前页中的记录')
        check(existing.id)
        await pointer.toolbar(win, { history: existing.id, row: a.id }).catch(() => {})
        check(existing.id)
        const record = this.browser.history.byId(a.id)
        if (!record || !site(record.url)) throw Error('浏览记录已不可用')
        return { id: this.browser.newTab(record.url, { ai: true }).id }
      }
      if (!existing || this.browser.activeTab?.id !== existing.id) {
        const previous = this.browser.activeTab?.id
        await pointer.toolbar(win, existing?.id ?? 'history').catch(() => {})
        check(previous)
      }
      this.historyIds.clear()
      const tab = this.browser.openHistory('ai')
      await delay(90)
      check(tab.id)
      if (a.query || existing) {
        const search = await pointer.toolbar(win, { history: tab.id }).catch(() => undefined)
        if (search) pointer.keyHint(a.query || '清空搜索', search)
        check(tab.id)
      }
      const result = this.browser.history.forAI(a.query, a.offset, a.limit)
      this.browser.send('history-preview', { tab: tab.id, query: a.query, ...result })
      await delay(a.query ? 500 : 180)
      check(tab.id)
      this.historyIds = new Set(result.items.map(item => item.id))
      return result
    } finally {
      this.browser.endToolbarAction()
    }
  }

  private workflowHost(g:PageContext,key:string):Host{
    const {wc}=g,origin=wc.getURL(),frame=wc.mainFrame,service=this.api
    const children=frame.framesInSubtree.filter(f=>f!==frame&&site(f.url))
    const check=()=>{
      this.check(g)
      if(service!==this.api||wc.getURL()!==origin||wc.mainFrame!==frame||!this.deps.settings.enabled('fast_response'))throw Error('STALE_DOCUMENT')
    }
    const dom=async(op:string,args:any,index=-1)=>{
      if(op!=='dispose')check()
      const run=async()=>{
        let result
        if(index>=0){
          const child=children[index]
          if(!child||child.isDestroyed()||child.detached)throw Error('STALE_DOCUMENT')
          if(op==='dispose'){child.send('course:learning-dispose',key);return}
          result=await this.childCommand(g,child,'workflow_dom',{key,op,args})
        }else{
          const access=this.pageAccess(g)
          const code='('+domWatch.toString()+')(...'+JSON.stringify([key,op,args,!!access.loginAccess,!!access.loginGate])+')'
          result=await wc.executeJavaScriptInIsolatedWorld(4271,[{code}])
        }
        if(op!=='dispose')check()
        return result
      }
      try{return await run()}catch(error){
        if(op==='dispose'||!loginApprovalRequired(error))throw error
        await this.authorizeLoginPage(g)
        check()
        return await run()
      }
    }
    return {check,dom,pending:()=>pending(wc.session,wc.id),
      keepActive:()=>{
        check()
        const previous=wc.getBackgroundThrottling()
        if(previous)wc.setBackgroundThrottling(false)
        return ()=>{if(previous&&!wc.isDestroyed())wc.setBackgroundThrottling(true)}
      },
      repaint:()=>{check();wc.invalidate()},
      subscribe:listener=>{
        check()
        wc.beginFrameSubscription(false,image=>{if(!image.isEmpty())listener(image)})
        return ()=>{if(!wc.isDestroyed())wc.endFrameSubscription()}
      },
      inspect:async()=>{
        const {viewport}=await this.capture(g,{audioOnly:true,width:Infinity},false)
        return viewport
      },
      area:async b=>{
        if(b.canvasId)return this.operation('canvas_snapshot',{tab:g.id,canvasId:b.canvasId},true)
        if(b.target?.selector)return dom('rect',b.target.selector)
        return b.region
      },
      screenshot:async()=>{
        const {image,viewport}=await this.capture(g,{width:Infinity},false)
        return {image,viewport}
      },
      call:async(name,args,deadline)=>{
        check()
        if(args.password||args.tab!=null)throw Error('禁止越权参数')
        const parsed=parseTool(name,{...args,tab:g.id})
        const current=this.workflows.active
        if(!current)throw Error('INTERRUPTED')
        return this.workflowGuard.run(()=>{
          if(current.done)throw Error('INTERRUPTED')
          if(deadline!==undefined&&current.now()>deadline)throw Error('TOO_LATE')
        },()=>this.perform(name,parsed))
      },
      release:()=>{this.mouse.release(wc);this.keyboard.release(wc)},
      media:async(cmd,a)=>{
        if(cmd==='clear')return this.recordings.clear(g.id,a.id)
        check()
        if(cmd==='trim')return this.recordings.excerpt(g.id,a.id,a.startMs,a.endMs,this.deps.settings.get().ffmpegPath)
        if(cmd==='start'){
          const name=a.media==='audio'?'screen_audio':'screen_record'
          const region=a.region??(a.target?.selector?await dom('rect',a.target.selector):undefined)
          return this.operation(name,parseTool(name,{tab:g.id,duration:a.duration,maxBytes:a.mediaBytes,
            ...(name==='screen_record'?{region,width:a.width,canvasId:a.canvasId,fps:a.fps,audio:a.audio}:{} )}))
        }
        return this.operation('record_'+cmd,{tab:g.id,id:a.id})
      }}
  }
  private async operation(name: string, a: Record<string, any>,boundsOnly=false,once?:Permission): Promise<any> {
    if (!this.visible(name)) throw Error('EXTENSION_DISABLED')
    const ask=(key:Permission,detail:string)=>this.requestOnce(key,name,detail,()=>this.operation(name,a,boundsOnly,key))
    if (name === 'history_list' || name === 'history_open') {
      if (once!=='history' && this.ask.has('history'))return ask('history',name==='history_list'?
        '搜索浏览记录：'+(a.query||'全部')+'，最多 '+a.limit+' 条':'打开所选浏览记录 #'+a.id)
      return this.historyAction(name,a,once==='history')
    }
    const api = this.api
    if (name!=='app_status' && !this.pauseReason && this.historyPage()) await this.closeHistoryPreview()
    this.guard()
    if (!api?.url || api !== this.api) throw Error('服务已关闭')
    if(name==='workflow_run'||name==='workflow_validate'){
      const g=this.context(a.tab)
      if(!await this.execute(g,'safe_view',{}))throw Error('登录页已保护')
      a.scope=new URL(g.wc.getURL()).hostname
      return this.workflows.start(name,a,this.learning,n=>this.visible(n),key=>this.workflowHost(g,key))
    }
    if(['memory','skill','fast_response'].includes(ownerOfTool(name)?.id??''))return this.learningRequest(name,a)
    if(name==='image_get')return this.sheets.get(a)
    if(name==='image_sheet')return this.sheets.make(this.browser.window!.webContents,a.imageIds,a.tileWidth)
    const { transcribe, downloads, registry } = this.deps
    const entry = extensions.find(e => entryName(e.id) === name)
    if (entry) {
      if(entry.id==='classic'&&!this.native.classicInstalled)return {id:entry.id,enabled:false,canEnable:false,code:'PLUGIN_REQUIRED',hint:'请用户在拓展 → 搜索下载旧版网页兼容'}
      if(entry.id==='video'&&!this.native.videoReady()){
        return {id:entry.id,name:entry.name,enabled:false,canEnable:false,code:'MODEL_REQUIRED',
          hint:'缺少必要组件，请用户在拓展 → 视频理解 → 设置下载任意一款转写模型，推荐 SenseVoice。'}
      }
      if (a.action === 'enable') {
        if(once!=='extensions' && this.ask.has('extensions'))return ask('extensions','开启拓展：'+entry.name)
        if (once!=='extensions' && !this.extensionsAllowed) throw Error('用户未授权开启拓展，请用户在拓展页手动开启')
        this.native.set(entry.id, true)
      }
      const active = this.deps.settings.enabled(entry.id)
      return { id: entry.id, name: entry.name, enabled: active, canEnable: (this.extensionsAllowed || this.ask.has('extensions')) && !this.pauseReason,
        hint: active ? '请刷新工具列表' : this.ask.has('extensions') ? '调用 enable 后等待用户审批' : this.extensionsAllowed ? (this.pauseReason ? '恢复操作后可开启' : '可请求开启拓展') : '请用户在拓展页开启' }
    }
    if (!this.visible(name)) throw Error('EXTENSION_DISABLED')
    if(name==='app_status' && (a.requestLogin||a.requestVerification)){
      if(a.requestLogin&&a.requestVerification)throw Error('请分别提交这两项申请')
      const tab=this.browser.activeTab
      const origin=tab&&!tab.incognito&&!tab.wc.isDestroyed()?site(tab.wc.getURL()):null
      if(!origin||this.pauseReason||a.approvalId||a.abandon)throw Error('请在普通网页、服务未暂停时单独申请权限')
      if(a.requestVerification){
        const info=this.permissionInfo('verification')
        if(!info||!permissionModes(info).includes('ask')||!this.ask.has('verification'))return {authorized:false,origin}
        return this.requestOnce('verification','verification',origin+' · 仅本次验证有效，不含后续验证。',
          async()=>({authorized:true,origin,scope:'once',message:'用户已亲自确认，授权 AI 在该网站允许代办的范围内代为完成本次验证。仅本次有效，要求本人操作时请用户接管。'}))
      }
      const mode=this.modes().login
      if(mode==='ask')return this.requestOnce('login','login',origin+' · 允许 AI 完成本次登录？',
        async()=>({authorized:true,origin}))
      return {authorized:mode==='allow',origin}
    }
    if (name === 'app_status')
      return {
        ...(a.abandon?{abandoned:this.approvals.cancel(a.abandon)}:{}),
        approval:this.approvals.status(a.approvalId),
        memoryPolicy:this.memoryStatus(),
        skillPolicy:this.skillStatus(),
        permissions:this.modes(),
        pluginPermissions:this.pluginGroups(),
        allAllowed:this.bulkMode==='allow', bulkMode:this.bulkMode,
        version: app.getVersion(),
        actions: !this.pauseReason && !this.approvals.waiting,
        downloads: !this.pauseReason && this.deps.settings.enabled('video'),
        paused: !!this.pauseReason,
        pauseReason: this.pauseReason,
        pauseUntil: this.pauseUntil,
        remainingSeconds: Math.max(0, Math.ceil((this.pauseUntil - Date.now()) / 1000)),
        onExpiry: this.pauseReason === 'manual' ? 'stop' : this.pauseReason ? 'resume' : null,
        pollAfterMs: this.pauseReason || this.approvals.waiting ? 2000 : 0,
        history: this.historyAllowed,
        uploads: this.browser.uploadsAllowed,
        extensions: this.extensionsAllowed,
        extensionTypes: ['native', 'models'],
        nativeExtensions: extensions.map(e => ({id:e.id, enabled:this.deps.settings.enabled(e.id), entry:entryName(e.id)})),
        vault: this.fullVault ? 'full' : 'off'
      }
    if (name.startsWith('model_')) {
      const list = () => {
        const state = transcribe.state()
        return state.models.map(({ id, label, hint, sizeBytes, received, downloading, phase, ready, error, aiDownload }) => ({
          id, label, hint, sizeBytes, received, downloading, phase, ready, aiDownload,
          progress: ready ? 100 : Math.min(99, Math.floor(received * 100 / Math.max(1, sizeBytes))),
          error: error ? '模型下载失败，请重试或在设置中查看详情' : null,
          selected: id === state.selectedModel
        }))
      }
      if (name === 'model_list') return list()
      const item = list().find(m => m.id === a.id)
      if (!item) throw Error('未知的转写模型')
      if (name === 'model_status') return item
      if(once!=='extensions' && this.ask.has('extensions'))return ask('extensions',
        ({model_download:'下载',model_pause:'暂停下载',model_resume:'继续下载',model_select:'切换到'}[name]||'操作')+'模型：'+item.id)
      if (once!=='extensions' && !this.extensionsAllowed) throw Error('用户未授权自行下载拓展，请在 AI权限管理中开启后再下载或切换模型')
      if (name === 'model_select') {
        if (!item.ready) throw Error('模型尚未就绪，请先下载并等待校验完成')
        transcribe.selectModel(item.id)
      } else if (name === 'model_pause') {
        if (item.downloading && !item.aiDownload) throw Error('不能暂停用户发起的模型下载')
        transcribe.pauseModel(item.id)
      } else if (name === 'model_download' || name === 'model_resume') {
        if (!item.ready && !item.downloading) void transcribe.downloadModel(item.id, true)
      } else throw Error('工具不可用')
      return list().find(m => m.id === item.id)
    }
    const tabs = this.browser.tabsState().tabs.filter((t) => !t.incognito && !t.historyPage)
    if (name === 'browser_tabs')
      return tabs.map((t) => ({
        id: t.id,
        origin: site(t.url),
        title: t.title,
        ...(this.browser.ordinaryTab(t.id)?.dialogs?.wc ? {modal:true} : {}),
        active: this.browser.activeTab?.id === t.id
      }))
    if (name === 'tabs_find') {
      const pages = tabs.slice(a.offset, a.offset + a.limit)
      const results = await Promise.all(
        pages.map(async (item) => {
          const target = this.browser.ordinaryTab(item.id)
          if (!target || target.dialogs?.wc || !site(target.url) || target.wc.isLoadingMainFrame()) return null
          const before = target.wc.getURL(),
            origin = site(before)
          if (!origin || target.wc.mainFrame.origin !== origin) return null
          const access=this.pageAccess(this.contexts.get(item.id))
          const code =
            '(' +
            pageCommand.toString() +
            ')(' +
            JSON.stringify(origin) +
            ',"tabs_find",' +
            JSON.stringify({...a,...access}) +
            ')'
          try {
            const hits = await Promise.race([
              target.wc.executeJavaScriptInIsolatedWorld(4271, [{ code }]),
              delay(1800).then(() => null)
            ])
            if (
              !hits ||
              !this.api?.url ||
              target.wc.getURL() !== before ||
              this.browser.ordinaryTab(item.id) !== target
            )
              return null
            return { tab: item.id, hits }
          } catch {
            return null
          }
        })
      )
      return {
        total: tabs.length,
        offset: a.offset,
        skipped: results.filter((r) => !r).length,
        results: results.filter((r) => r?.hits.length)
      }
    }
    const sourceId = name==='browser_open' && a.realClick && a.tab==null ? this.browser.activeTab?.id : a.tab
    const target = tabs.find((t) => t.id === sourceId)
    let linkHref: string | undefined
    if (name === 'browser_open') {
      if (this.suspended) throw Error('正在截帧')
      if (a.tab != null && !target) throw Error('标签页不可用')
      let dest: URL
      try { dest = new URL(a.path, target && site(target.url) ? target.url : undefined) }
      catch { throw Error('网址格式错误，相对路径需要提供标签页') }
      if (!site(dest.href)) throw Error('只允许打开普通网页')
      const api = this.api
      const win = this.browser.window!
      const active = this.browser.activeTab
      if (a.realClick) {
        if (!active || active.id!==target?.id || active.incognito || active.historyPage || active.failedUrl ||
            active.dialogs?.question || active.wc.isDestroyed() || active.wc.isLoadingMainFrame() ||
            !site(active.wc.getURL()) || active.surface!==active.wc) throw Error('请先激活链接所在的普通网页')
        linkHref=dest.href
        name='browser_click_point'
      }
      // Preview only: a real DOM click could run site handlers or navigate twice.
      if (!linkHref && active && (!target || active.id === target.id) && !active.incognito && !active.historyPage &&
          !active.failedUrl && !active.dialogs?.question && !active.wc.isDestroyed() &&
          !active.wc.isLoadingMainFrame() && site(active.wc.getURL()) && active.surface === active.wc) {
        const before = active.wc.getURL()
        const frame = active.wc.mainFrame
        const verify = () => {
          this.guard()
          if (this.api !== api || !api?.url || this.browser.activeTab !== active || active.wc.isDestroyed() ||
              active.wc.mainFrame !== frame || active.wc.getURL() !== before || active.dialogs?.question)
            throw Error('原页面已变化，取消打开链接')
        }
        const rect = await this.execute(this.context(active.id), 'link_preview', {href:dest.href}, false).catch(() => null)
        verify()
        if (rect) {
          const pointer = this.browser.aiPointer
          pointer.setShape('hand')
          try {
            await pointer.show(win, active.view.getBounds(), rect, active.fit * active.wc.getZoomFactor(), false)
            verify()
            pointer.action('左击')
            await delay(200)
            verify()
            return {id:this.browser.newTab(dest.href, { ai: true, after: active.id }).id}
          } finally {
            pointer.setShape('pointer')
          }
        }
      }
      if (!linkHref) try {
        await this.browser.aiPointer.toolbar(win, 'new')
        this.guard()
        if (this.api !== api || !api?.url || this.browser.activeTab !== active) throw Error('操作已取消')
        const tab = this.browser.newTab(undefined, { ai: true })
        const address = await this.browser.aiPointer.toolbar(win, 'address')
        if (address) this.browser.aiPointer.keyHint(dest.origin + dest.pathname, address)
        this.guard()
        if (this.api !== api || this.browser.activeTab !== tab) throw Error('操作已取消')
        this.browser.send('ai-address', { id: tab.id, url: dest.origin + dest.pathname })
        await delay(510)
        this.guard()
        // A cold renderer can still be on the initial blank document after the animation.
        const deadline = performance.now() + 5000
        while (this.api === api && this.browser.activeTab === tab && !tab.wc.isDestroyed() &&
               ['', 'about:blank'].includes(tab.wc.getURL()) && performance.now() < deadline) {
          await delay(40)
          this.guard()
        }
        if (this.api !== api || this.browser.activeTab !== tab || tab.wc.isDestroyed() || !this.browser.isHomeUrl(tab.wc.getURL()))
          throw Error('标签页已变化，取消跳转')
        this.browser.navigate(dest.href)
        return { id: tab.id }
      } finally {
        this.browser.send('ai-address', null)
        this.browser.endToolbarAction()
      }
    }
    if (!target) throw Error('标签页不可用')
    if (name === 'browser_viewport') {
      if (this.suspended) throw Error('正在截帧')
      if (!a.mode && a.zoom === undefined) return this.browser.viewport(target.id, a)
      const api = this.api
      try {
        await this.browser.previewViewport(target.id, a)
        this.guard()
        if (!api?.url || this.api !== api) throw Error('服务已关闭')
        return this.browser.viewport(target.id, a)
      } finally {
        this.browser.endToolbarAction()
      }
    }
    if (name === 'browser_switch' || name === 'browser_close') {
      if (this.suspended) throw Error('正在截帧')
      if (name === 'browser_switch') {
        const api = this.api
        try {
          await this.browser.aiPointer.toolbar(this.browser.window!, target.id)
          this.guard()
          if (!api?.url || this.api !== api || !this.browser.ordinaryTab(target.id)) throw Error('标签页不可用')
          this.browser.activateTab(target.id)
        } finally {
          this.browser.endToolbarAction()
        }
      } else this.browser.closeTab(target.id)
      return { ok: true }
    }
    if (name==='page_ready' && target.id===this.browser.activeTab?.id &&
      (!site(this.browser.activeTab.wc.getURL()) || this.browser.activeTab.wc.isLoadingMainFrame())) {
      const start=Date.now()
      if(!await this.waitReady(target.id,a.timeoutMs))return {ready:false,code:'TIMEOUT',elapsedMs:Date.now()-start}
      a.timeoutMs=Math.max(1,a.timeoutMs-(Date.now()-start))
    }
    if (name === 'browser_wait') {
      const ready = await this.waitReady(target.id, 8000)
      if (!ready || !a.text) return { found: ready, ready }
    } else if (
      this.browser.activeTab?.id === target.id &&
      target.url &&
      site(target.url) &&
      !site(this.browser.activeTab.wc.getURL())
    )
      await this.waitReady(target.id, 1250)
    const background = target.id !== this.browser.activeTab?.id &&
      ['transcript_list', 'transcript_get', 'transcript_retry', 'transcript_start', 'transcript_cancel', 'video_list'].includes(name)
    const layer=this.browser.ordinaryTab(target.id)?.dialogs
    if (!background && layer?.wc) {
      if (!/^(page_|browser_(click|click_point|type|scroll|key|screenshot|screenshot_region|wait)$|mouse_|keyboard_)/.test(name) || a.password)
        throw Error('请先处理浏览器弹窗')
      await layer.ready
      if (!layer.wc) throw Error('弹窗已关闭，请重新获取快照')
    }
    const g = this.context(target.id, background)
    if (!background) this.check(g)
    const url = g.wc.getURL()
    const check = () => {
      if (!background) this.check(g)
      if (g.wc.getURL() !== url) throw Error('页面已变化')
    }
    const execute = async (op: string, args = a, prompt = true) => {
      const binding = g.frameSnapshot
      if (op !== 'browser_click' || !binding || args.snapshot !== binding.token)
        return this.execute(g, op, args, prompt)
      const frame = binding.frame
      if (frame.isDestroyed() || frame.detached || frame.origin !== binding.origin ||
          !(await this.execute(g, 'safe_view', {}))) throw Error('内嵌页面不可用')
      const result = await this.childCommand(g, frame, op, args)
      if (!args.preview) return result
      let rect = result
      for (let child = frame; child !== g.wc.mainFrame;) {
        const parent = child.parent
        if (!parent) throw Error('内嵌页面已变化')
        const request = { rect, child: parent.frames.indexOf(child), control: true }
        rect = parent === g.wc.mainFrame ? await this.execute(g, 'frame_rect', request)
          : await this.childCommand(g, parent, 'frame_rect', request)
        child = parent
      }
      return { ...rect, choice: result.choice }
    }
    if (name === 'browser_wait') {
      for (let i = 0; i < 40; i++) {
        const r = await execute('page_find', { query: a.text, offset: 0, limit: 1 })
        if (r.at >= 0) return { found: true }
        await delay(250)
      }
      return { found: false }
    }
    const observer=this.observer(g)
    if (a.imageId) a=await observer.map(a)
    if(ownerOfTool(name)?.id==='spatial'){
      if (this.suspended) throw Error('正在截帧')
      const read=spatialRead(name,a)
      const verify=()=>{
        check()
        if(!this.visible(name))throw Error('EXTENSION_DISABLED')
      }
      const main=g.wc.mainFrame
      const embedded=g.spatialFrames?.get(a.canvasId)
      const frameBox=async(f:WebFrameMain,point?:{x:number;y:number},reveal=false)=>{
        // Walk from the outermost document so every parent can verify its own hit.
        const chain:WebFrameMain[]=[]
        for(let node=f;node!==main;){
          if(chain.length>=8||node.isDestroyed()||node.detached||!node.parent||
             !site(node.url)||site(node.url)!==node.origin)throw Error('STALE_SCENE')
          chain.unshift(node)
          node=node.parent
        }
        let x=0,y=0,left=0,top=0,right=Infinity,bottom=Infinity,parent=main
        for(const node of chain){
          verify()
          const child=parent.frames.indexOf(node)
          if(child<0)throw Error('STALE_SCENE')
          const request={child,spatial:true,reveal,point:point?{x:point.x-x,y:point.y-y}:undefined}
          const box=parent===main?await execute('frame_rect',request):await this.childCommand(g,parent,'frame_rect',request)
          verify()
          if(parent.frames[child]!==node||node.detached)throw Error('STALE_SCENE')
          left=Math.max(left,x+box.clip.x)
          top=Math.max(top,y+box.clip.y)
          right=Math.min(right,x+box.clip.x+box.clip.width)
          bottom=Math.min(bottom,y+box.clip.y+box.clip.height)
          x+=box.x
          y+=box.y
          parent=node
        }
        return {x,y,depth:chain.length,clip:{x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)}}
      }
      const translated=(item:any,box:any)=>{
        const x=Math.max(box.clip.x,item.clip.x+box.x),y=Math.max(box.clip.y,item.clip.y+box.y)
        const width=Math.max(0,Math.min(box.clip.x+box.clip.width,item.clip.x+box.x+item.clip.width)-x)
        const height=Math.max(0,Math.min(box.clip.y+box.clip.height,item.clip.y+box.y+item.clip.height)-y)
        return {...item,embedded:true,frameDepth:box.depth,rect:{...item.rect,x:item.rect.x+box.x,y:item.rect.y+box.y},clip:{x,y,width,height}}
      }
      const surface=async (point?:{x:number;y:number},reveal=false,hoverText=false)=>{
        if(embedded){
          if(embedded.isDestroyed()||embedded.detached)throw Error('STALE_SCENE')
          if(reveal){
            // Preflight the leaf before scrolling any parent of an obsolete handle.
            if(!await this.childCommand(g,embedded,'spatial_surface',{canvasId:a.canvasId}))throw Error('STALE_SCENE')
            await frameBox(embedded,undefined,true)
            if(!await this.childCommand(g,embedded,'spatial_surface',{canvasId:a.canvasId,reveal:true}))throw Error('STALE_SCENE')
            verify()
          }
          const box=await frameBox(embedded,point)
          const local=point?{x:point.x-box.x,y:point.y-box.y}:undefined
          const child=await this.childCommand(g,embedded,'spatial_surface',{canvasId:a.canvasId,point:local,hoverText})
          verify()
          if(!child)throw Error('STALE_SCENE')
          if(child.blocked)throw Error('OCCLUDED')
          return translated(child,box)
        }
        const result=await execute('spatial_surface',{canvasId:a.canvasId,point,reveal})
        verify()
        if(!result)throw Error('STALE_SCENE')
        if(result.blocked)throw Error('OCCLUDED')
        return result
      }
      const s=await surface(undefined,a.reveal)
      if(name==='canvas_list'){
        const frames=new Map<string,WebFrameMain>()
        const extras=await Promise.all(main.framesInSubtree.filter(f=>f!==main&&site(f.url)).slice(0,16).map(async f=>{
          try{
            const list=await this.childCommand(g,f,'spatial_surface',{})
            if(!list.length)return []
            const box=await frameBox(f)
            return list.map((v:any)=>{frames.set(v.canvasId,f);return translated(v,box)})
          }catch{return []}
        }))
        verify()
        g.spatialFrames=frames
        return [...s,...extras.flat()].slice(0,100)
      }
      const regions=async(limit:number)=>{
        const {image,viewport}=await this.capture(g,{width:Infinity},false)
        verify()
        const result=spatialRegions(image,viewport,s,{...a,limit})
        const picks=[]
        for(const p of result.picks){
          try{
            const current=await surface({x:Math.floor(s.rect.x+p.x*s.rect.width/100),y:Math.floor(s.rect.y+p.y*s.rect.height/100)})
            if(JSON.stringify(current.rect)!==JSON.stringify(s.rect))throw Error('STALE_SCENE')
            picks.push(p)
          }catch(e){if(!(e instanceof Error&&e.message==='OCCLUDED'))throw e}
        }
        verify()
        return {...result,picks}
      }
      if(name==='canvas_regions')return regions(a.limit)
      if(name==='canvas_snapshot'){
        if(s.clip.width<1||s.clip.height<1)throw Error('OCCLUDED')
        if(boundsOnly)return s.clip
        return {...await observer.screenshot({...a,region:s.clip}),canvasId:a.canvasId,rect:s.rect}
      }
      if(name==='canvas_gesture'||name==='canvas_probe'||name==='canvas_find'||name==='canvas_reframe'||name==='canvas_orbit'){
        if(s.kind!=='canvas'&&s.kind!=='svg')throw Error('UNSUPPORTED')
        const at=(x:number,y:number)=>{
          const unit=a.unit??'percent'
          const u=x/(unit==='percent'?100:unit==='px'?s.width:s.rect.width)
          const v=y/(unit==='percent'?100:unit==='px'?s.height:s.rect.height)
          if(!(u>=0&&u<=1&&v>=0&&v<=1))throw Error('坐标超出画布')
          return {x:Math.floor(s.rect.x+Math.min(s.rect.width-1,s.rect.width*u)),y:Math.floor(s.rect.y+Math.min(s.rect.height-1,s.rect.height*v))}
        }
        const safe=async(op:string,b:any)=>{
          if(op==='browser_click_point'){
            const current=await surface({x:b.x,y:b.y})
            if(JSON.stringify(current.rect)!==JSON.stringify(s.rect))throw Error('STALE_SCENE')
            if(embedded&&b.preview)return b
          }
          return execute(op,b)
        }
        const spatialFrame=embedded?{...await frameBox(embedded),id:embedded.frameTreeNodeId}:undefined
        const mouse=(op:string,b:any)=>this.mouse.run(g.wc,op,{unit:'px',...b,spatialFrame},verify,safe)
        if(name==='canvas_reframe'||name==='canvas_orbit'){
          const readFrame=async()=>{
            const {image,viewport}=await this.capture(g,{width:Infinity},false)
            verify()
            const current=await surface()
            if(current.epoch!==s.epoch||JSON.stringify([current.rect,current.clip])!==JSON.stringify([s.rect,s.clip]))throw Error('STALE_SCENE')
            return trackingFrame(image,viewport,s.clip)
          }
          if(name==='canvas_orbit'){
            return spatialOrbit(a,{
              at,percent:p=>({x:100*(p.x+.5-s.rect.x)/s.rect.width,y:100*(p.y+.5-s.rect.y)/s.rect.height}),
              check:async p=>{await safe('browser_click_point',{...p,preview:true,mouse:true})},
              move:async p=>{await mouse('mouse_move',{...p,durationMs:90});await delay(a.waitMs);verify()},
              drag:async (from,to)=>{await mouse('mouse_drag',{...from,toX:to.x,toY:to.y,button:a.button,durationMs:320});await delay(a.settleMs);verify()},
              read:readFrame,
              text:async p=>{
                const top=await observer.state(true,p)
                const current=await surface(p,false,!!embedded)
                if(current.epoch!==s.epoch||JSON.stringify(current.rect)!==JSON.stringify(s.rect))throw Error('STALE_SCENE')
                return top.text+'\n'+(current.hoverText??'')
              }
            })
          }
          const start=at(a.x,a.y),goal=at(a.toX,a.toY)
          await safe('browser_click_point',{...start,preview:true,mouse:true})
          await safe('browser_click_point',{...goal,preview:true,mouse:true})
          if(a.handle){
            const h=at(a.handle[0],a.handle[1])
            await mouse('mouse_move',{...h,durationMs:150})
            await delay(Math.min(450,a.settleMs))
            verify()
          }
          const match=visualAnchor(await readFrame(),start)
          const history=[]
          let pos=start
          let error=Math.hypot(goal.x-pos.x,goal.y-pos.y)
          for(let i=0;i<a.maxSteps&&error>a.toleranceCss;i++){
            verify()
            const k=Math.min(1,0.28*Math.min(s.clip.width,s.clip.height)/error)
            const handle=a.handle?at(a.handle[0],a.handle[1]):pos
            const end={x:Math.round(handle.x+(goal.x-pos.x)*k),y:Math.round(handle.y+(goal.y-pos.y)*k)}
            await safe('browser_click_point',{...end,preview:true,mouse:true})
            await mouse('mouse_drag',{x:Math.round(handle.x),y:Math.round(handle.y),toX:end.x,toY:end.y,button:a.button,durationMs:300})
            await delay(a.settleMs)
            verify()
            const found=match(await readFrame())
            if(!found)return {verified:false,reason:'TRACK_LOST',steps:i+1,history}
            const residual=Math.hypot(goal.x-found.x,goal.y-found.y)
            history.push({x:100*(found.x-s.rect.x)/s.rect.width,y:100*(found.y-s.rect.y)/s.rect.height,errorCss:residual,errorRatio:found.errorRatio})
            if(residual>a.toleranceCss&&residual>=error-1)return {verified:false,reason:'NO_PROGRESS',steps:i+1,history}
            error=residual
            pos=found
          }
          return {verified:error<=a.toleranceCss,method:'visual_translation',unit:'percent',errorCss:error,steps:history.length,history}
        }
        if(name==='canvas_probe'||name==='canvas_find'){
          const find=name==='canvas_find'
          const points=find?(await regions(a.samples)).picks.map(p=>[p.x,p.y]):a.points
          const seen=new Set<string>()
          const hoverState=async(point?:{x:number;y:number})=>{
            const top=await observer.state(true,point)
            const current=await surface(point,false,!!embedded)
            if(current.epoch!==s.epoch||JSON.stringify(current.rect)!==JSON.stringify(s.rect))throw Error('STALE_SCENE')
            return embedded?{...top,text:top.text+'\n'+current.hoverText,cursor:current.cursor}:top
          }
          let before=await hoverState(),sampled=0
          const results=[]
          for(const [x,y] of points){
            sampled++
            const p=await mouse('mouse_move',{...at(x,y),durationMs:90})
            await delay(a.waitMs);verify()
            let after=await hoverState(p)
            let addedText=diff(before,after).addedText
            if(embedded&&!addedText.length&&a.waitMs<350){
              // Allow one late subframe repaint, without replaying input.
              await delay(350-a.waitMs)
              verify()
              after=await hoverState(p)
              addedText=diff(before,after).addedText
            }
            before=after
            if(!find)results.push({x,y,cursor:after.cursor,addedText})
            else{
              const label=addedText.join(' ').replace(/\s+/g,' ').trim().slice(0,420)
              if(!label||seen.has(label)||(a.query&&!label.toLowerCase().includes(a.query.toLowerCase())))continue
              seen.add(label)
              const labelLines=addedText.map(line=>line.trim()).filter(Boolean).slice(0,6)
              results.push({x,y,label,...(labelLines.length>1?{labelLines}:{})})
              if(results.length>=a.limit)break
            }
          }
          return find?{unit:'percent',source:'hover_text_delta',sampled,results}: {results}
        }
        const start=at(a.x,a.y)
        await surface(start)
        const before=a.feedback?await observer.pixels(s.clip).catch(()=>undefined):undefined
        const send=async(op:string,b:any)=>{
          verify()
          const result=await mouse(op,b)
          if(!before)return a.feedback?{...result,changed:null,verified:false}:result
          try{
            await delay(160)
            verify()
            const after=await observer.pixels(s.clip)
            const area=pixelDelta(before,after,s.clip)
            return {...result,changed:!!area,changedRegion:area,verified:false}
          }catch{return {...result,changed:null,verified:false}}
        }
        const button=a.button??(a.action==='pan'?'right':'left')
        if(['pan','rotate','drag'].includes(a.action)){
          const end=at(a.toX,a.toY)
          await surface(end)
          return send('mouse_drag',{...start,toX:end.x,toY:end.y,button,durationMs:a.durationMs})
        }
        if(['zoom','wheel'].includes(a.action))return send('mouse_wheel',{...start,deltaX:0,deltaY:a.deltaY})
        if(a.action==='hover')return send('mouse_move',{...start,durationMs:a.durationMs})
        return send('mouse_click',{...start,button,count:a.action==='doubleClick'?2:1,holdMs:40})
      }
      const t=this.browser.activeTab!
      const label=name.startsWith('camera_')?'正在调整视角':name==='scene_select'?'正在选择对象':'正在分析场景'
      const finish=read||s.clip.width<16||s.clip.height<16?undefined:await this.browser.aiPointer.watchVideo(t.view.getBounds(), t.fit*g.wc.getZoomFactor(),s.clip,label)
      try{
        verify()
        const frame=embedded??main
        const meta={origin:frame.origin,epoch:s.epoch,index:s.index,write:!read,session:this.spatialSession}
        const bridge=async(args:Record<string,any>)=>{
          verify()
          if(frame.detached||frame.top!==g.wc.mainFrame||frame.origin!==meta.origin)throw Error('STALE_SCENE')
          const code='('+sceneBridge.toString()+')('+[name,args,meta].map(v=>JSON.stringify(v)).join(',')+',('+spatialMath.toString()+')(),('+spatialPixels.toString()+'),('+spatialDraw.toString()+'),('+structurePort.toString()+'))'
          let timer: ReturnType<typeof setTimeout>|undefined
          const value=await Promise.race([embedded?frame.executeJavaScript(code+'.catch(e=>({bridgeError:String(e.message).slice(0,50)}))'):g.wc.executeJavaScript(code),new Promise<never>((_,reject)=>{
            timer=setTimeout(()=>reject(Error('BUDGET_EXCEEDED')),8000)
          })]).finally(()=>clearTimeout(timer))
          verify()
          if(frame.detached||frame.top!==g.wc.mainFrame||frame.origin!==meta.origin)throw Error('STALE_SCENE')
          if(embedded&&value?.bridgeError)throw Error(value.bridgeError)
          if(!value||JSON.stringify(value).length>1500000)throw Error('BUDGET_EXCEEDED')
          return value
        }
        if(name==='scene_compute'){
          const {script,...args}=a
          if(a.operation==='script'){
            if(!script)throw Error('INVALID_ARGUMENT')
            return await spatialCompute(script,await bridge({...args,operation:'inputs'}),verify)
          }
          if(script!==undefined)throw Error('INVALID_ARGUMENT')
        }
        const result=await bridge(a)
        return name==='canvas_inspect'?{...s,...result}:result
      }finally{finish?.()}
    }
    if(name==='page_checkpoint')return observer.checkpoint(a.checkpoint)
    if (name==='page_ready') return observer.waitFor(a)
    if (name==='page_diff') return observer.compare(a)
    if (name==='page_assert') {
      const result=await observer.assert(a.expect)
      return {...result,code:result.ok?undefined:'ASSERTION_FAILED'}
    }
    if(name==='page_locate')return execute('page_snapshot',a)
    if(name==='page_find' && a.controls){
      const result=await execute(name)
      const snap=await execute('page_snapshot',{compact:true})
      for (const match of result.matches) match.elements=snap.elements.filter((el:any)=>
        el.label.toLowerCase().includes(match.query.toLowerCase())).slice(0,8)
      return {...result,snapshot:snap.snapshot}
    }
    if(name==='browser_screenshot_region')return observer.screenshot({ ...a,region:a })
    if(name==='browser_screenshot')return observer.screenshot(a)
    if(name==='mouse_hover'||name==='mouse_probe'){
      if(this.suspended)throw Error('正在截帧')
      let before=await observer.state(true)
      const results=[]
      for(const [x,y] of a.points??[[a.x,a.y]]){
        check()
        const point=await this.mouse.run(g.wc,'mouse_move',{x,y,unit:a.unit,durationMs:120},check,execute)
        await delay(a.waitMs)
        check()
        const after=await observer.state(true,point)
        const {addedText,removedText}=diff(before,after)
        results.push({x:point.x,y:point.y,cursor:after.cursor,changed:before.text!==after.text,addedText,removedText})
        before=after
      }
      return name==='mouse_hover'?results[0]:results
    }
    if (name === 'video_list') {
      const players = (await this.players(g)).map((item) => item.player)
      const media = registry.list(g.wc.id).map(({ id, name, kind, duration, width, height, drm }) => ({
        id,
        name,
        kind,
        duration,
        width,
        height,
        drm
      }))
      return {
        players,
        media,
        ...(players.length || media.length
          ? {}
          : {
              hint: '当前页面还没有发现播放器或媒体。请等待网页加载完成或先点击播放，再重试 video_list；纯原生插件视图可能无法读取。'
            })
      }
    }
    if (name === 'page_snapshot') {
      g.frameSnapshot = undefined
      if (a.frame !== undefined) {
        const frame = g.frameList?.[a.frame]
        if (!frame || frame.isDestroyed() || frame.detached || !(await execute('safe_view', {})))
          throw Error('请先读取主页面快照并选择可用的 frame')
        const result = await this.childCommand(g, frame, name, a)
        g.frameSnapshot = { token: result.snapshot, frame, origin: frame.origin }
        return { ...result, frame: a.frame }
      }
      const result = await execute(name)
      const question=layer?.question
      if (question) return {...result,page:question.origin,role:'dialog',source:'browser',modal:true,
        kind:question.kind,message:question.message,requiresUserForAccept:!!question.human}
      g.frameList = result.viewport ? g.wc.mainFrame.framesInSubtree
        .filter(f => f !== g.wc.mainFrame && site(f.url) && site(f.url) === f.origin).slice(0, 48) : []
      if (g.frameList.length) result.frames = g.frameList.map((frame, id) => ({ id, origin: frame.origin }))
      return result
    }
    if (name.startsWith('page_')) return execute(name)
    if (['video_play', 'video_pause', 'video_speed', 'video_seek', 'video_subtitles'].includes(name)) {
      if (this.suspended) throw Error('正在截帧')
      if (name !== 'video_subtitles') return this.playerOp(g, name, a)
      const binding = (await this.players(g))[a.index]
      if (!binding) return {
        tracks: [],
        cues: [],
        platform: false,
        hint: '页面没有可用的字幕轨道；请使用 transcript_start 生成转写字幕，再用 transcript_get 读取。'
      }
      const finish = await this.watching(g, { ...a, binding })
      try {
        return await this.playerOp(g, name, { ...a, binding })
      } finally {
        finish()
      }
    }
    if (['transcript_list', 'transcript_get', 'transcript_retry'].includes(name)) {
      const media = registry.list(g.wc.id).filter((m) => !m.drm)
      const belongs = (j: TranscribeJobInfo) =>
        transcribe.ordinary(j.id) &&
        ((this.transcripts.get(j.id) === g && j.pageUrl === url) ||
          (stableUrl(j.pageUrl) === stableUrl(url) && media.some((m) => sameMedia(m.url, j.source))))
      if (name === 'transcript_list') return transcribe.state().jobs.filter(belongs).map(publicStatus)
      const job = transcribe.load(a.id)
      if (!job || !belongs(job)) throw Error('无此页面的转写')
      if (name === 'transcript_retry') {
        if (!job.retryable) throw Error('只能继续已中断的任务')
        const match = media.find((m) => (!a.video_id || m.id === a.video_id) && sameMedia(m.url, job.source))
        if (!match) throw Error('请先重新打开同一视频')
        transcribe.refreshSource(job.id, match, url)
        transcribe.control('retry', job.id)
        this.transcripts.set(job.id, g)
        return publicStatus(transcribe.load(job.id)!)
      }
      if (a.end != null && a.end < a.start) throw Error('时间范围无效')
      const { part, ...stats } = searchTranscript(job.segments, a)
      let tokens: AiState['tokens']
      if (a.measure ?? !!(a.query || a.queries?.length)) {
        const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
        check()
        const range = job.segments.filter((s) => s.end >= a.start && s.start <= (a.end ?? Infinity))
        const source = countTokens(range.map((s) => s.text).join(''))
        const returned = countTokens(part.map((s) => s.text).join(''))
        tokens = { encoding: 'o200k_base', source, returned }
        this.tokens = tokens
        this.publish()
      }
      return {
        ...publicStatus(job),
        ...stats,
        tokens,
        data: a.format === 'txt' ? toText(part) : a.format === 'srt' ? toSrt(part) : part
      }
    }
    if (name === 'download_control') {
      if (this.downloads.get(a.id) !== g) throw Error('未授权此下载')
      downloads.control(a.action, a.id)
      return { ok: true }
    }
    if (name === 'transcript_cancel') {
      if (this.transcripts.get(a.id) !== g) throw Error('未授权此任务')
      transcribe.control('cancel', a.id)
      return { ok: true }
    }
    if (name === 'download_list')
      return downloads
        .list()
        .filter((d) => this.downloads.get(d.id) === g)
        .map(({ id, status, percent, received, total }) => ({ id, status, percent, received, total }))
    if(name==='record_clear')return this.recordings.clear(g.id,a.id)
    if(['record_status','record_result','record_stop'].includes(name))
      return this.recordings.read(name,a,api.url,this.browser.window!.webContents)
    if(['screen_record','screen_audio','screen_frames'].includes(name)){
      const id=randomUUID()
      return this.recordings.start(name,a,{wc:g.wc,check,rect:async()=>{
        if(a.canvasId)return this.operation('canvas_snapshot',{tab:g.id,canvasId:a.canvasId},true)
        if(a.element!==undefined)return execute('record_rect',{id,snapshot:a.snapshot,element:a.element})
        return a.region
      },capture:async audioOnly=>{
        const {viewport,image}=await this.capture(g,{width:Infinity,audioOnly},false)
        return {viewport,image:audioOnly?undefined:image}
      }})
    }
    if(name==='clip_clear')return this.clips.clear(g.id,a.id)
    if(name==='clip_status'||name==='clip_cancel')return this.clips.status(g.id,a.id,api.url,name==='clip_cancel')
    if (name === 'video_download' || name === 'transcript_start'||name==='video_clip'||name==='audio_clip') {
      const entry = registry.get(g.wc.id, a.video_id)
      if (!entry) throw Error('此视频不可用')
      const item = registry.toItem(entry)
      if (item.drm) throw Error('受保护的视频不可用')
      if(name==='video_clip'||name==='audio_clip'){
        check()
        return this.clips.start(a as Parameters<Clips['start']>[0],{kind:item.kind,url:item.url,duration:item.duration,pageUrl:url},this.deps.http,this.deps.settings.get().ffmpegPath)
      }
      if (name === 'video_download') {
        const previous = downloads.list()
        const task = downloads.add(item, url)
        if (!previous.some((d) => d.id === task.id)) this.downloads.set(task.id, g)
        return { id: task.id }
      }
      const current = transcribe.state()
      if (!current.models.some(m => m.id === current.selectedModel && m.ready))
        throw Error(this.extensionsAllowed || this.ask.has('extensions') ? '转写模型未就绪，请先下载或切换模型' : '转写模型未就绪，请用户下载模型或授权自行下载拓展')
      const previous = current.jobs
      const range = a.start == null && a.end == null ? undefined : { start: a.start ?? 0, end: a.end }
      const task = transcribe.startVideo(item, url, undefined, range)
      if (!previous.some((j) => j.id === task.id)) this.transcripts.set(task.id, g)
      return { id: task.id, status: task.status, range: task.range }
    }
    if (name.startsWith('task_') || name === 'cache_clear') {
      const job = this.frames
      if (!job || job.tab !== g.id || job.page !== url || (name !== 'cache_clear' && job.id !== a.id))
        throw Error('任务不存在')
      if (name === 'task_result') return job.result(a.offset, a.sheet, a.limit)
      if (name === 'task_cancel' || name === 'cache_clear') job.cancel()
      if (name === 'cache_clear') this.frames = undefined
      return job.info()
    }
    if (this.suspended) throw Error('正在截帧，请等待或先取消')
    if (name.startsWith('keyboard_')) {
      const shortcut=this.keyboard.clipboardShortcut(name,a.keys)
      if(shortcut && once!=='clipboard' && this.ask.has('clipboard'))
        return ask('clipboard',g.origin+' · '+shortcut)
      return this.keyboard.run(g.wc,name,a,check,()=>execute('keyboard_target',{}),
        once==='clipboard'||this.modes().clipboard==='allow')
    }
    if (name==='mouse_replay') {
      this.mouse.release()
      this.keyboard.release()
      const trace=g.memory?.traces.get(a.traceId)
      if(!trace || trace.stamp!==JSON.stringify(await execute('stamp',{})))throw Error('轨迹已失效')
      for (const p of trace.points) {
        check()
        await this.mouse.run(g.wc,'mouse_move',{...p,durationMs:0},check,execute)
        await delay(a.durationMs/trace.points.length)
      }
      return {ok:true,points:trace.points.length}
    }
    if (name.startsWith('mouse_')) {
      let before:Buffer|undefined
      let area:Electron.Rectangle|undefined
      const beforeStroke=async (region:Electron.Rectangle)=>{
        area=region
        before=await observer.pixels(region)
      }
      const input: Record<string, any> = { ...a, ...(a.verify ? { beforeStroke } : {}) }
      const checkedMouse = async (op: string, point: Record<string, any>) => {
        if (op !== 'browser_click_point' || !point.preview || !point.mouse ||
            !url.startsWith('https://www.4399.com/flash/') || !this.deps.settings.enabled('classic') ||
            !this.deps.settings.get().classicSites.includes(g.origin)) return execute(op, point)
        delete input.spatialFrame
        const main = g.wc.mainFrame
        for (const [child, frame] of main.frames.entries()) {
          if (!isGameFrame(frame.url)) continue
          const request = { child, spatial: true, point }
          const box = await execute('frame_rect', request).catch(() => null)
          if (!box) continue
          const local = { x: point.x - box.x, y: point.y - box.y }
          if (!await this.childCommand(g, frame, 'classic_hit', local)) throw Error('此处不允许坐标点击')
          const current = await execute('frame_rect', request)
          if (main.frames[child] !== frame || !isGameFrame(frame.url) ||
              current.x !== box.x || current.y !== box.y) throw Error('内嵌页面已变化')
          input.spatialFrame = { x: box.x, y: box.y, id: frame.frameTreeNodeId }
          return { ...point, width: 0, height: 0, drawingSurface: true }
        }
        return execute(op, point)
      }
      const {path,...result}=await this.mouse.run(g.wc,name,input,check,checkedMouse)
      if(before && area){
        await delay(140)
        check()
        const after=await observer.pixels(area)
        check()
        const local=pixelDelta(before,after,area)
        const changedRegion=local && {...local,x:area.x+local.x,y:area.y+local.y}
        Object.assign(result,{changed:!!changedRegion,changedRegion,verification:'path_region_pixels'})
        if(!changedRegion)Object.assign(result,{ok:false,code:'NO_VISUAL_CHANGE'})
      }
      if(!path || !g.memory)return result
      const stamp=JSON.stringify(await execute('stamp',{}))
      const points=path.filter((_,i)=>i%Math.ceil(path.length/60)===0||i===path.length-1)
      return {...result,traceId:g.memory.put(g.memory.traces,{stamp,points}),points:points.length}
    }
    if (name === 'browser_scroll') this.browser.aiPointer.action(a.pixels < 0 ? '向上滚动' : '向下滚动')
    if (name === 'browser_back') {
      this.browser.goBack()
      return { ok: true }
    }
    if (name === 'browser_forward') {
      this.browser.goForward()
      return { ok: true }
    }
    if (name === 'browser_refresh') {
      this.browser.reload()
      return { ok: true }
    }
    if (name === 'vault_options') {
      const revision = this.vaultRevision
      if(once!=='vault' && this.ask.has('vault'))return ask('vault','读取匹配账号的描述和序号：'+g.origin)
      if (once!=='vault' && !this.fullVault) throw Error('请先单独授权密码箱')
      const choices = await this.accounts()
      check()
      if (this.vaultRevision !== revision) throw Error('授权已变化')
      return choices
        .map(({ description }, account_index) => ({ account_index, description }))
    }
    if (name === 'vault_fill') {
      const revision = this.vaultRevision
      if(once!=='vault' && this.ask.has('vault')){
        const requested=this.passwords.matchingAccount(a.account_index)
        if(!requested||!(await execute('vault_ready')))throw Error('没有可填充的匹配账号')
        return this.requestOnce('vault',name,'填入账号 #'+a.account_index+' 的密码：'+g.origin,async()=>{
          if(this.passwords.matchingAccount(a.account_index)!==requested)throw Error('账号已变化')
          return this.operation(name,a,boundsOnly,'vault')
        })
      }
      const id = (once==='vault'||this.fullVault) ? this.passwords.matchingAccount(a.account_index) : undefined
      if (!id || !(await execute('vault_ready'))) throw Error('密码箱未授权或没有匹配当前网站的账号')
      check()
      await this.passwords.fillAuthorized(id, () => {
        check()
        return revision === this.vaultRevision && (this.fullVault || (once==='vault' && this.ask.has('vault')))
      })
      this.publish()
      const next = await execute('page_snapshot', {submitsOnly:true}, false).catch(() => null)
      return { requested: true, snapshot: next?.snapshot, submits: next?.elements.map((el: any) => el.id) ?? [] }
    }
    if (name === 'browser_type' && a.password) {
      if (!g.origin.startsWith('https:')) throw Error('密码只可用于安全连接')
      if(once!=='passwordInput'&&this.ask.has('passwordInput'))return ask('passwordInput','输入密码的网站：'+g.origin)
      if(once!=='passwordInput'&&this.modes().passwordInput!=='allow')throw Error('未授权 AI 输入它提供的密码')
      check()
      a.confirmed = true
    }
    if (name === 'video_frame') {
      const binding = (await this.players(g))[a.index]
      if (!binding) throw Error('未找到播放器')
      const finish = await this.watching(g, { ...a, binding })
      try {
        const { time, image } = await this.capture(g, { ...a, binding }, true)
        return { time, jpeg: image.toJPEG(84).toString('base64') }
      } finally {
        finish()
      }
    }
    if (name === 'video_frames') {
      const binding = (await this.players(g))[a.index]
      const player = binding?.player
      check()
      if (!player || player.protected) throw Error('此视频不可截帧')
      const job = new Frames(g.id, url, a, player.duration)
      const finish = await this.watching(g, { ...a, binding })
      if (!this.visible(name)) {
        finish()
        throw Error('拓展已关闭')
      }
      check()
      this.frames = job
      this.suspended = true
      void job
        .run(
          (time) => {
            check()
            if (this.frames !== job) throw Error('已停止')
            return this.capture(g, { ...a, time, binding }, true)
          },
          async () => {
            check()
            if (this.frames !== job) return
            await this.playerOp(g, 'video_seek', { index: a.index, time: player.time, binding })
            if (!player.paused && this.frames === job)
              await this.playerOp(g, 'video_play', { index: a.index, binding })
          }
        )
        .finally(() => {
          finish()
          this.suspended = false
        })
      return job.info()
    }
    let locateClick: (()=>Promise<Electron.Rectangle | null>) | undefined
    if (linkHref) {
      if (layer?.wc) throw Error('请先处理浏览器弹窗')
      locateClick=()=>execute('link_preview',{href:linkHref,realClick:true})
    }
    if (name==='browser_click' && a.realClick) {
      locateClick=()=>execute('browser_click',{...a,preview:true})
    } else if (['browser_click', 'browser_type', 'browser_key'].includes(name)) {
      const rect = await execute(name, { ...a, preview: true, text: '' })
      if (rect.filePicker && name==='browser_click') {
        return this.mouse.run(g.wc,'mouse_click',{x:Math.floor(rect.x+rect.width/2),y:Math.floor(rect.y+rect.height/2),
          unit:'px',button:'left',count:1,holdMs:25},check,execute)
      }
      const tab = this.browser.activeTab
      const win = this.browser.window
      if (win && tab?.id === g.id) {
        const bounds = tab.view.getBounds()
        const scale = tab.fit * g.wc.getZoomFactor()
        const typing = name === 'browser_type' || name === 'browser_key'
        const fast=!!this.workflowGuard.getStore()&&!typing&&!rect.choice
        const painting=this.browser.aiPointer.show(win,bounds,rect,scale,typing,false,false,fast).catch(()=>this.browser.aiPointer.hide())
        if(!fast)await painting
        check()
        if (typing) {
          const label = name === 'browser_key' ? (a.key === ' ' ? 'Space' : a.key)
            : a.password || rect.privateInput ? '受保护输入' : a.text || '清空输入'
          this.browser.aiPointer.keyHint(label, {
            x: bounds.x + rect.x * scale, y: bounds.y + rect.y * scale,
            width: rect.width * scale, height: rect.height * scale
          })
        } else this.browser.aiPointer.action('左击')
        check()
        this.browser.syncPageHover()
        if (rect.choice) {
          check()
          await this.browser.aiPointer.previewChoice(tab.view.getBounds(), rect,
            tab.fit * g.wc.getZoomFactor(), rect.choice).catch(() => {})
        }
      }
      if (name === 'browser_type' || name === 'browser_key') {
        try {
          check()
          return await execute(name)
        } finally {
          this.browser.aiPointer.finishTyping()
        }
      }
      check()
    }
    if (name === 'browser_click' || name === 'browser_click_point') {
      const ids = new Set(tabs.map((t) => t.id))
      let failed: unknown
      try {
        if (name === 'browser_click_point' || locateClick) {
          // Use Chromium input so pointerdown-only controls and canvas games receive a real press.
          const verify = () => {
            check()
            if (this.browser.activeTab?.id !== g.id || !this.browser.window) throw Error('请先激活目标标签页')
          }
          verify()
          const locate=async()=>{
            const r=await locateClick!()
            if(!r)throw Error('未找到可点击的精确匹配链接')
            return {x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2),unit:'px'}
          }
          const point=locateClick?await locate():a
          verify()
          await this.mouse.run(g.wc, 'mouse_click',
            { ...point, button: 'left', count: 1, holdMs: 25, coordinateClick: true, guidedClick: !!locateClick }, verify,
            async (op,args)=>{
              if(op!=='browser_click_point')return execute(op,args)
              if(locateClick){
                const current=await locate()
                if(current.x!==point.x||current.y!==point.y)throw Error('目标位置已改变，请重新定位')
                verify()
              }
              return execute(op,{...args,coordinateClick:true})
            })
        } else {
          await execute(name)
        }
      } catch (err) {
        failed = err
      }
      const changed = () =>
        this.browser.activeTab?.id !== g.id ||
        g.wc.isDestroyed() ||
        g.wc.getURL() !== url ||
        g.wc.isLoadingMainFrame()
      if(!this.workflowGuard.getStore())for (let i = 0; i < 6 && !changed() && !failed; i++) await delay(40)
      if (!this.api?.url) throw Error('服务已关闭')
      const added = this.browser
        .tabsState()
        .tabs.filter((t) => !t.incognito && !t.historyPage && !ids.has(t.id))
        .map((t) => t.id)
      if (failed && !added.length && !changed()) throw failed
      const current = this.browser.activeTab
      const ready =
        current && !current.incognito && added.includes(current.id) ? await this.waitReady(current.id, 1250) : null
      return {
        ok: true,
        ...(linkHref?{id:current?.id??g.id}:{}),
        new_tabs: added,
        active_tab: current && !current.incognito ? current.id : null,
        navigated: changed(),
        loading:
          ready == null
            ? !!current && !current.incognito && !current.wc.isDestroyed() && current.wc.isLoadingMainFrame()
            : !ready
      }
    }
    return execute(name)
  }
}
