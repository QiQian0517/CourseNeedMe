import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { app, dialog, nativeImage, type WebFrameMain, type WebContents } from 'electron'
import { searchTranscript } from '../../shared/transcriptSearch'
import type { AiAction, AiState, TranscribeJobInfo } from '../../shared/types'
import type { IpcDeps } from '../ipc'
import type { Passwords } from '../passwords'
import { toSrt, toText } from '../transcribe/formats'
import { Observer, Memory, diff } from './observe'
import { actions, navigation, parseTool, failure } from './tools'
import { Usage } from './stats'
import { AiKeyboard } from './keyboard'
import { AiMouse } from './mouse'
import { Frames } from './frames'
import { pageCommand } from './page'
import { LocalApi } from './http'

type PageContext = {
  memory?: Memory
  id: number
  origin: string
  wc: WebContents
  account?: number
  frameSnapshot?: { token: string; frame: WebFrameMain; origin: string }
  frameList?: WebFrameMain[]
  dispose: () => void
}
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
    error: reason,
    error_code: code
  }
}
export class Automation {
  private api?: LocalApi
  private starting = false
  private contexts = new Map<number, PageContext>()
  private downloads = new Map<number, PageContext>()
  private historyAllowed = false
  private extensionsAllowed = false
  private historyRevision = 0
  private historyIds = new Set<number>()
  private grant: ReturnType<Passwords['readGrant']> = null
  private get fullVault() { return this.grant === 'full' }
  private get siteGrant() { return this.grant === 'full' ? null : this.grant }
  private authorizedAccount(g: PageContext) {
    return this.siteGrant?.origin === g.origin ? this.siteGrant.account : g.account
  }
  private vaultRevision = 0
  private tokens?: AiState['tokens']
  private last = ''
  private recent: string[] = []
  private transcripts = new Map<string, PageContext>()
  private detachWindow?: () => void
  private keyboard: AiKeyboard
  private mouse: AiMouse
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
    this.extensionsAllowed = deps.settings.aiExtensionsAllowed
    try { this.historyAllowed = this.browser.history.hasAiAccess() } catch { this.historyAllowed = false }
    try { this.grant = passwords.readGrant() } catch { this.grant = null }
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
      historyAllowed: this.historyAllowed,
      extensionsAllowed: this.extensionsAllowed,
      vaultOrigin: this.siteGrant?.origin ?? null,
      fullVault: this.fullVault,
      tokens: this.tokens,
      last: this.last,
      recent: this.recent,
      stats:this.api?.url ? this.usage.summary : undefined,
      oneTimeTab: [...this.contexts.values()].find((g) => g.account != null)?.id ?? null
    }
  }
  private publish() {
    this.browser.send('ai', this.state())
  }
  private remove(id: number) {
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
    this.revision++
    this.clearPause()
    this.mouse.release()
    this.keyboard.release()
    this.browser.aiPointer.destroy()
    this.detachWindow?.()
    this.detachWindow = undefined
    this.deps.transcribe.pauseAiDownloads()
    this.api?.close()
    this.api = undefined
    this.resetHistorySession()
    this.vaultRevision++
    this.tokens = undefined
    this.last = ''
    this.recent = []
    for (const id of this.contexts.keys()) this.remove(id)
    this.publish()
  }
  accountRemoved(id: number) {
    if (this.siteGrant?.account === id) this.grant = null
    this.vaultRevision++
    for (const g of this.contexts.values()) if (g.account === id) g.account = undefined
    this.publish()
  }
  resetVault(grant: ReturnType<Passwords['readGrant']> = null) {
    this.passwords.saveGrant(grant)
    this.grant = grant
    this.vaultRevision++
    for (const g of this.contexts.values()) g.account = undefined
    this.publish()
  }

  // 页面上下文只用于绑定异步操作的目标，标签页本身无需单独授权。
  private context(id: number) {
    const tab = this.browser.activeTab
    if (!tab || tab.id !== id || tab.incognito || tab.failedUrl || tab.wc.isDestroyed())
      throw Error('请选择普通网页')
    const wc = tab.wc,
      origin = site(wc.getURL())
    if (!origin || origin !== wc.mainFrame.origin) throw Error('请先打开普通网页')
    const current = this.contexts.get(id)
    if (current?.origin === origin && current.wc === wc) return current
    if (current) this.remove(id)
    const revoke = () => this.remove(id)
    const nav = (_: unknown, url: string) => {
      this.mouse.release(wc)
      this.keyboard.release(wc)
      if (site(url) !== origin) return revoke()
      const g = this.contexts.get(id)
      if (g) {
        g.memory = undefined
        g.frameSnapshot = undefined
        g.frameList = undefined
        g.account = undefined
        this.publish()
      }
      if (this.frames?.tab === id) {
        this.frames.cancel()
        this.frames = undefined
      }
    }
    const clearVault = () => {
      const g = this.contexts.get(id)
      if (g?.account) {
        g.account = undefined
        this.publish()
      }
    }
    wc.on('did-navigate-in-page', clearVault)
    wc.on('did-navigate', nav)
    wc.once('destroyed', revoke)
    this.contexts.set(id, {
      id,
      origin,
      wc,

      dispose: () => {
        wc.off('did-navigate-in-page', clearVault)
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
  async change(action: AiAction, id = 0, value = 0): Promise<AiState> {
    if (action === 'stop') this.stop()
    else if (action === 'pause') this.pause('manual')
    else if (action === 'resume') this.resume()
    else if (action === 'start') {
      if (this.starting || this.api) throw Error('服务正在运行')
      this.usage = new Usage()
      this.starting = true
      const api: LocalApi = new LocalApi((name, args) => {
        if (this.api !== api) throw Error('会话已结束')
        return this.record(name, args)
      })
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
      } catch {
        api.close()
        if (this.api === api) this.stop()
        throw Error('启动失败，请确认当前页面及本机端口')
      } finally {
        this.starting = false
      }
    } else if (action === 'allowExtensions' || action === 'denyExtensions') {
      const enabled = action === 'allowExtensions'
      this.deps.settings.setAiExtensionsAllowed(enabled)
      this.extensionsAllowed = enabled
      if (!enabled) this.deps.transcribe.pauseAiDownloads()
    } else if (action === 'allowHistory' || action === 'denyHistory') {
      const enabled = action === 'allowHistory'
      this.browser.history.setAiAccess(enabled)
      this.historyAllowed = enabled
      if (!enabled) this.resetHistorySession()
    }
    if (action === 'resetVault') this.resetVault()
    if (action === 'fullVault') {
      if (!this.deps.settings.get().passwordManagerEnabled) throw Error('请先开启密码管理')
      this.resetVault('full')
    }
    if (action === 'vault' || action === 'siteVault') {
      const g = this.context(id)
      const revision = this.vaultRevision
      const url = g.wc.getURL()
      if (
        !value ||
        !(await this.accounts()).some((a) => a.id === value) ||
        this.vaultRevision !== revision ||
        url !== g.wc.getURL()
      )
        throw Error('请选择当前网站的账号')
      this.check(g, false)
      this.resetVault(action === 'siteVault' ? { origin: g.origin, account: value } : null)
      if (action === 'vault') g.account = value
    }
    this.publish()
    return this.state()
  }
  private check(g: PageContext, requireService = true) {
    this.guard()
    const tab = this.browser.activeTab
    if (
      (requireService && !this.api?.url) ||
      this.contexts.get(g.id) !== g ||
      !tab ||
      tab.wc !== g.wc ||
      tab.incognito ||
      tab.failedUrl ||
      g.wc.isDestroyed() ||
      site(g.wc.getURL()) !== g.origin ||
      g.wc.mainFrame.origin !== g.origin
    )
      throw Error('请切换到目标普通网页')
  }
  private async execute(g: PageContext, name: string, args: Record<string, any>) {
    this.check(g)
    const frame = g.wc.mainFrame
    const code =
      '(' + pageCommand.toString() + ')(' + [g.origin, name, args].map((v) => JSON.stringify(v)).join(',') + ')'
    const value = await g.wc.executeJavaScriptInIsolatedWorld(4271, [{ code }])
    this.check(g)
    if (g.wc.mainFrame !== frame) throw Error('页面已变化')
    return value
  }
  private async childCommand(g: PageContext, frame: WebFrameMain, op: string, args: Record<string, any>) {
    this.check(g)
    const origin = site(frame.url)
    if (!origin || origin !== frame.origin || frame.detached || frame.top !== g.wc.mainFrame)
      throw Error('内嵌页面已变化')
    const id = randomUUID(),
      channel = 'course:player:' + id,
      ipc = frame.ipc
    const value = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          ipc.removeListener(channel, reply)
          reject(Error('内嵌播放器响应超时'))
        },
        op === 'video_list' || op === 'safe_view' ? 1200 : 12000
      )
      function reply(_: Electron.IpcMainEvent, response: any) {
        clearTimeout(timer)
        if (response.error) reject(Error(response.error))
        else resolve(response.value)
      }
      ipc.once(channel, reply)
      try {
        frame.send('course:player', { id, origin, op, args })
      } catch (err) {
        clearTimeout(timer)
        ipc.removeListener(channel, reply)
        reject(err)
      }
    })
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
    if (!region?.jpeg) {
      const children = g.wc.mainFrame.framesInSubtree.filter((f) => f !== g.wc.mainFrame && site(f.url))
      if (
        children.length > 48 ||
        !(
          await Promise.all(children.map((f) => this.childCommand(g, f, 'safe_view', {}).catch(() => false)))
        ).every(Boolean)
      )
        throw Error('内嵌页面不允许截图')
    }
    if (!region || g.wc.getURL() !== page) throw Error('此页面不可截图')
    if (region.jpeg) {
      const image = nativeImage.createFromDataURL(region.jpeg)
      if (image.isEmpty()) throw Error('无法获取视频帧')
      return { time: region.time, viewport: undefined, image }
    }
    const zoom = g.wc.getZoomFactor() * (this.browser.activeTab?.fit ?? 1)
    if (video && !(await this.execute(g, 'safe_view', {}))) throw Error('登录页禁止截屏')
    const pendingImage = g.wc.capturePage(
      video
        ? {
            x: Math.max(0, Math.round(region.x * zoom)),
            y: Math.max(0, Math.round(region.y * zoom)),
            width: Math.round(region.width * zoom),
            height: Math.round(region.height * zoom)
          }
        : undefined
    )
    let timer:ReturnType<typeof setTimeout>|undefined
    const image=await Promise.race([pendingImage,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('画面读取超时，请等待页面就绪')),9000)
    })]).finally(()=>clearTimeout(timer))
    this.check(g)
    if (image.isEmpty() || g.wc.getURL() !== page) throw Error('无法获取当前画面')
    return {
      time: region.time,
      viewport: video ? undefined : region,
      image: image.getSize().width > args.width ? image.resize({ width: args.width }) : image
    }
  }
  private async record(name:string,a:Record<string,any>) {
    const usage=this.usage, start=Date.now()
    try {
      const result=await this.run(name,a)
      usage.record(name,Date.now()-start,result)
      return result
    } catch(error) {
      usage.record(name,Date.now()-start,null,error)
      throw error
    } finally { if(this.api?.url) this.publish() }
  }
  private observer(g:PageContext){
    return new Observer(g.memory??=new Memory(),g.wc,this.browser.window!.webContents,
      (n,args)=>this.execute(g,n,args),()=>this.capture(g,{width:Infinity},false),()=>this.check(g),
      (w,h)=>this.browser.aiPointer.coordinates(w,h))
  }
  private async sequence(a:Record<string,any>){
    const allowed=new Set([...actions,'page_text','page_find','page_ready','page_locate','page_snapshot',
      'page_assert','page_diff','page_hit_test','mouse_probe','mouse_hover','browser_screenshot','browser_screenshot_region'])
    let images=0
    const plan=a.steps.map(({action,...args}:any,index:number)=>{
      if(!allowed.has(action)||args.password || (args.tab!==undefined && args.tab!==a.tab)) throw Error('序列包含不允许的操作')
      const parsed=parseTool(action,{...args,tab:a.tab})
      if(action.startsWith('browser_screenshot')||parsed.observe?.screenshot) {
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
        const result=await this.perform(step.action,step.args)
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
    if (this.pauseReason && name === 'app_status') return this.operation(name, a)
    const read = ['app_status', 'model_list', 'model_status', 'browser_tabs', 'browser_wait', 'browser_screenshot',
      'browser_screenshot_region','page_checkpoint','page_locate','page_hit_test','page_assert','page_ready','page_diff',
      'tabs_find', 'page_text', 'page_snapshot', 'page_find', 'page_select', 'page_markdown',
      'page_links', 'page_images', 'page_tables', 'video_list', 'task_status', 'task_result',
      'download_list', 'transcript_list', 'transcript_get', 'vault_options'].includes(name) ||
      (name === 'browser_viewport' && !a.mode && a.zoom === undefined)
    if (this.pauseReason && name === 'history_list' && this.historyAllowed)
      return this.browser.history.forAI(a.query, a.offset, a.limit)
    if (!read && this.pauseReason) this.execution.run(this.revision, () => this.guard())
    if (this.busy) throw Error('请等待上次调用完成')
    if (!read && !name.startsWith('mouse_') && !name.startsWith('keyboard_')) {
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
      if (read && this.pauseReason) return await this.operation(name, a)
      return await this.execution.run(this.revision, () => this.perform(name, a))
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
      if (origin && origin === tab.wc.mainFrame.origin && !tab.wc.isLoadingMainFrame()) return true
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

  private async historyAction(name: string, a: Record<string, any>) {
    const revision = this.historyRevision
    const check = (id?: number) => {
      this.guard()
      if (!this.historyAllowed || revision !== this.historyRevision)
        throw Error('用户未授权查看浏览记录，请用户在其他授权中开启浏览记录权限')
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
        return { id: this.browser.newTab(record.url).id }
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

  private async operation(name: string, a: Record<string, any>): Promise<any> {
    if (name === 'history_list' || name === 'history_open') return this.historyAction(name, a)
    const api = this.api
    if (!this.pauseReason && this.historyPage()) await this.closeHistoryPreview()
    this.guard()
    if (!api?.url || api !== this.api) throw Error('服务已关闭')
    const { transcribe, downloads, registry } = this.deps
    if (name === 'app_status')
      return {
        version: app.getVersion(),
        actions: !this.pauseReason,
        downloads: !this.pauseReason,
        paused: !!this.pauseReason,
        pauseReason: this.pauseReason,
        pauseUntil: this.pauseUntil,
        remainingSeconds: Math.max(0, Math.ceil((this.pauseUntil - Date.now()) / 1000)),
        onExpiry: this.pauseReason === 'manual' ? 'stop' : this.pauseReason ? 'resume' : null,
        pollAfterMs: this.pauseReason ? 2000 : 0,
        history: this.historyAllowed,
        extensions: this.extensionsAllowed,
        extensionTypes: ['models'],
        vault: this.fullVault ? 'full' : this.siteGrant ? 'site' : this.state().oneTimeTab ? 'once' : 'off'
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
      if (!this.extensionsAllowed) throw Error('用户未授权自行下载拓展，请在其他授权中开启后再下载或切换模型')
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
        active: this.browser.activeTab?.id === t.id
      }))
    if (name === 'tabs_find') {
      const pages = tabs.slice(a.offset, a.offset + a.limit)
      const results = await Promise.all(
        pages.map(async (item) => {
          const target = this.browser.ordinaryTab(item.id)
          if (!target || !site(target.url) || target.wc.isLoadingMainFrame()) return null
          const before = target.wc.getURL(),
            origin = site(before)
          if (!origin || target.wc.mainFrame.origin !== origin) return null
          const code =
            '(' +
            pageCommand.toString() +
            ')(' +
            JSON.stringify(origin) +
            ',"tabs_find",' +
            JSON.stringify(a) +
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
    const target = tabs.find((t) => t.id === a.tab)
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
      try {
        await this.browser.aiPointer.toolbar(win, 'new')
        this.guard()
        if (this.api !== api || !api?.url || this.browser.activeTab !== active) throw Error('操作已取消')
        const tab = this.browser.newTab()
        const address = await this.browser.aiPointer.toolbar(win, 'address')
        if (address) this.browser.aiPointer.keyHint(dest.origin + dest.pathname, address)
        this.guard()
        if (this.api !== api || this.browser.activeTab !== tab) throw Error('操作已取消')
        this.browser.send('ai-address', { id: tab.id, url: dest.origin + dest.pathname })
        await delay(510)
        this.guard()
        if (this.api !== api || this.browser.activeTab !== tab || !this.browser.isHomeUrl(tab.wc.getURL()))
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
    const g = this.context(target.id)
    this.check(g)
    const url = g.wc.getURL()
    const check = () => {
      this.check(g)
      if (g.wc.getURL() !== url) throw Error('页面已变化')
    }
    const execute = async (op: string, args = a) => {
      const binding = g.frameSnapshot
      if (op !== 'browser_click' || !binding || args.snapshot !== binding.token)
        return this.execute(g, op, args)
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
    if (name === 'video_list')
      return {
        players: (await this.players(g)).map((item) => item.player),
        media: registry.list(g.wc.id).map(({ id, name, kind, duration, width, height, drm }) => ({
          id,
          name,
          kind,
          duration,
          width,
          height,
          drm
        }))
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
      if (!binding) throw Error('未找到播放器')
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
    if (name === 'video_download' || name === 'transcript_start') {
      const entry = registry.get(g.wc.id, a.video_id)
      if (!entry) throw Error('此视频不可用')
      const item = registry.toItem(entry)
      if (item.drm) throw Error('受保护的视频不可用')
      if (name === 'video_download') {
        const previous = downloads.list()
        const task = downloads.add(item, url)
        if (!previous.some((d) => d.id === task.id)) this.downloads.set(task.id, g)
        return { id: task.id }
      }
      const current = transcribe.state()
      if (!current.models.some(m => m.id === current.selectedModel && m.ready))
        throw Error(this.extensionsAllowed ? '转写模型未就绪，请先下载或切换模型' : '转写模型未就绪，请用户下载模型或授权自行下载拓展')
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
    if (name.startsWith('keyboard_'))
      return this.keyboard.run(g.wc, name, a, check, () => execute('keyboard_target', {}))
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
      const {path,...result}=await this.mouse.run(g.wc, name, a, check, execute)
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
      if (!this.fullVault && !this.authorizedAccount(g)) throw Error('请先单独授权密码箱')
      const choices = await this.accounts()
      check()
      if (this.vaultRevision !== revision) throw Error('授权已变化')
      return choices
        .filter((c) => this.fullVault || c.id === this.authorizedAccount(g))
        .map(({ description }, account_index) => ({ account_index, description }))
    }
    if (name === 'vault_fill') {
      const revision = this.vaultRevision
      const id = this.fullVault ? this.passwords.matchingAccount(a.account_index) : this.authorizedAccount(g)
      if (!id || !(await execute('vault_ready'))) throw Error('密码箱未授权或没有匹配当前网站的账号')
      check()
      await this.passwords.fillAuthorized(id, () => {
        check()
        return revision === this.vaultRevision && (this.fullVault || this.authorizedAccount(g) === id)
      })
      g.account = undefined
      this.publish()
      const next = await execute('page_snapshot', {}).catch(() => null)
      return { requested: true, snapshot: next?.snapshot, submits: next?.elements.map((el: any) => el.id) ?? [] }
    }
    if (name === 'browser_type' && a.password) {
      if (!g.origin.startsWith('https:')) throw Error('密码只可用于安全连接')
      const result = await dialog.showMessageBox(this.browser.window!, {
        type: 'question',
        buttons: ['取消', '仅允许这一次'],
        defaultId: 0,
        cancelId: 0,
        message: '允许 AI 输入它提供的密码？',
        detail: '仅限 ' + g.origin + ' 的当前登录表单。此操作不会保存密码。'
      })
      check()
      if (result.response !== 1) throw Error('用户未确认')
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
    if (['browser_click', 'browser_click_point', 'browser_type', 'browser_key'].includes(name)) {
      const rect = await execute(name, { ...a, preview: true, text: '' })
      const tab = this.browser.activeTab
      const win = this.browser.window
      if (win && tab?.id === g.id) {
        const bounds = tab.view.getBounds()
        const scale = tab.fit * g.wc.getZoomFactor()
        const typing = name === 'browser_type' || name === 'browser_key'
        await this.browser.aiPointer.show(win, bounds, rect, scale, typing).catch(() => this.browser.aiPointer.hide())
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
        await execute(name)
      } catch (err) {
        failed = err
      }
      const changed = () =>
        this.browser.activeTab?.id !== g.id ||
        g.wc.isDestroyed() ||
        g.wc.getURL() !== url ||
        g.wc.isLoadingMainFrame()
      for (let i = 0; i < 6 && !changed() && !failed; i++) await delay(40)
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
