import { aspectRatios, resolutions } from '../shared/viewport'
import type { Permission } from '../shared/permissions'
import { existsSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chooseFolder, interceptFiles } from './dialogFiles'
import { DialogLayer, type Question } from './dialogLayer'
import { AiPointer } from './automation/pointer'
import type { MouseCurve } from './automation/mouseCurve'
import { webAddress } from '../shared/address'
import {
  app,
  BrowserWindow,
  Menu,
  WebContentsView,
  nativeTheme,
  shell,
  type ContextMenuParams,
  type Input,
  type Session,
  type WebContents
} from 'electron'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '../shared/types'
import type { EventApi, Rect, SearchEngine, SidebarView, TabInfo, TabsState, ToastLevel } from '../shared/types'
import { PAGE_CHANNEL, type PageCaptureReply, type PageReport } from '../shared/page'
import { HistoryStore } from './history'
import { describeError, type HttpService } from './http'
import { isBlankImage } from './image'
import { showContextMenu } from './menu'
import { Classic } from './classic'
import type { SettingsStore } from './settings'
import type { VideoEntry, VideoRegistry } from './videoRegistry'
import type { DownloadManager } from './downloads/manager'

export const APP_NAME = 'CourseNeedMe'
const HOME_TITLE = '新建标签页'
/** 这些协议之外的都是要交给系统里其他程序处理的链接。 */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'data:', 'about:', 'blob:', 'devtools:'])
/** 允许新窗口提出打开请求的外部协议。 */
const TRUSTED_PROTOCOLS = new Set(['mailto:', 'tel:'])
const MAX_CLOSED_TABS = 50

const SEARCH_ENGINES: Record<SearchEngine, (query: string) => string> = {
  bing: (q) => `https://www.bing.com/search?q=${q}`,
  baidu: (q) => `https://www.baidu.com/s?wd=${q}`,
  google: (q) => `https://www.google.com/search?q=${q}`,
  duckduckgo: (q) => `https://duckduckgo.com/?q=${q}`
}

interface PrivateGroup {
  session: Session
  http: HttpService
}

type Viewport = { mode: 'window' | 'ratio' | 'fixed'; width?: number; height?: number }
type ViewChange = Partial<Viewport> & { zoom?: number }

const zoomLevels = [25,50,67,75,80,90,100,110,125,150,175,200,250,300,400,500]
class Tab {
  retry?: () => void
  leaving = 0
  resetUploads?: () => void
  filesReady?: () => boolean
  dialogs?: DialogLayer
  get surface() { return this.dialogs?.wc ?? this.wc }
  viewport: Viewport = { mode: 'window' }
  fit = 1
  emulating = false
  historyId?: number
  historyPage?: 'user' | 'ai'
  returnTo?: number
  url = ''
  title = ''
  isLoading = false
  favicon: string | null = null
  /** 页面里的元素（通常是视频）处于全屏 */
  htmlFullscreen = false
  /** 展示了内置错误页时记住原地址，供地址栏显示与重试 */
  failedUrl: string | null = null

  constructor(
    readonly id: number,
    readonly view: WebContentsView,
    readonly incognito: boolean
  ) {}

  get wc(): WebContents {
    return this.view.webContents
  }

  get canGoBack(): boolean {
    return !this.wc.isDestroyed() && this.wc.navigationHistory.canGoBack()
  }

  get canGoForward(): boolean {
    return !this.wc.isDestroyed() && this.wc.navigationHistory.canGoForward()
  }
}

export interface BrowserDeps {
  createPrivate: () => PrivateGroup
  settings: SettingsStore
  registry: VideoRegistry
  downloads: DownloadManager
  notify: (level: ToastLevel, message: string) => void
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
}

function buildErrorPage(url: string, code: number, description: string): string {
  const reason = /ERR_[A-Z0-9_]+/.test(description) ? describeError(new Error(`net::${description}`)) : description
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>无法访问此网站</title>
<style>
  :root { color-scheme: light dark; --fg:#1f2329; --muted:#646a73; --accent:#2563eb; --bg:#fff; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e6e8eb; --muted:#9aa0a6; --accent:#7ab4ff; --bg:#1c1c1f; } }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--fg);
         font:15px/1.7 "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif; }
  main { max-width:560px; padding:32px; }
  h1 { font-size:24px; margin:0 0 8px; }
  .reason { color:#dc2626; margin:0; }
  .url { color:var(--muted); word-break:break-all; margin:8px 0 24px; }
  a { display:inline-block; padding:8px 18px; margin-right:12px; border-radius:8px; background:var(--accent); color:#fff; text-decoration:none; }
  a.ghost { background:transparent; color:var(--accent); outline:1px solid var(--accent); }
</style></head>
<body><main>
  <h1>无法访问此网站</h1>
  <p class="reason">${escapeHtml(reason)}${code ? `（错误代码 ${code}）` : ''}</p>
  <p class="url">${escapeHtml(url)}</p>
  <p><a href="${escapeHtml(url)}">重新加载</a><a class="ghost" href="javascript:history.back()">返回上一页</a></p>
</main></body></html>`
}

export class Browser {
  private win: BrowserWindow | null = null
  onPickerNavigation?: () => void
  onLoginContextChange?: () => void
  permissionRevision=0
  approveAction?: (wc:WebContents,key:Permission,detail:string)=>Promise<boolean>
  askUpload?: (origin:string,valid:()=>boolean)=>Promise<boolean>|undefined
  cancelUploads(){for(const tab of this.ordered())tab.resetUploads?.()}
  get uploadsAllowed() { return this.deps.settings.aiUploadsAllowed }
  setUploadsAllowed(value:boolean) {
    this.deps.settings.setAiUploadsAllowed(value)
    for(const tab of this.ordered()) tab.resetUploads?.()
  }
  aiControlsPage?: () => boolean
  aiModifiers?: (wc: WebContents) => Electron.InputEvent['modifiers']
  private injecting?: WebContents
  private nativeInputUntil = 0
  sendAiInput(wc: WebContents, event: Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent) {
    if (this.activeTab?.dialogs?.question?.private && wc === this.activeTab.dialogs.wc) return
    if (this.activeTab?.dialogs?.wc && wc === this.activeTab.wc && !['mouseUp','keyUp'].includes(event.type)) return
    if (event.type.startsWith('mouse'))
      event.modifiers = [...(event.modifiers ?? []), ...(this.aiModifiers?.(wc) ?? [])]
    this.injecting = wc
    try { wc.sendInputEvent(event) } finally { this.injecting = undefined }
  }
  /** 对 PDF 等原生文档/插件视图，用 DevTools 输入管线按真实点击派发，绕过普通 DOM 事件注入。 */
  async realClick(wc: WebContents, point: { x: number; y: number },
    opts: { button?: 'left' | 'right' | 'middle'; count?: number; holdMs?: number } = {}): Promise<void> {
    if (wc.isDestroyed()) throw Error('页面已关闭')
    const dbg = wc.debugger
    const owned = !dbg.isAttached()
    const button = opts.button ?? 'left'
    const buttons = button === 'left' ? 1 : button === 'right' ? 2 : 4
    const count = Math.max(1, Math.floor(opts.count ?? 1))
    const holdMs = Math.max(0, Math.floor(opts.holdMs ?? 25))
    this.nativeInputUntil = Date.now() + 1200
    if (owned) dbg.attach('1.3')
    try {
      await dbg.sendCommand('Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 })
      for (let i = 1; i <= count; i++) {
        await dbg.sendCommand('Input.dispatchMouseEvent',
          { type: 'mousePressed', x: point.x, y: point.y, button, buttons, clickCount: i })
        if (holdMs) await wait(holdMs)
        await dbg.sendCommand('Input.dispatchMouseEvent',
          { type: 'mouseReleased', x: point.x, y: point.y, button, buttons: 0, clickCount: i })
        if (i < count) await wait(55)
      }
    } finally {
      if (owned) try { if (dbg.isAttached()) dbg.detach() } catch {}
      this.nativeInputUntil = Date.now() + 250
    }
  }
  isAiMouse?: (wc: WebContents, event: {type: string; x: number; y: number; frameId?:number}) => boolean
  onUserInput?: () => void
  private readonly tabs = new Map<number, Tab>()
  /** 标签页的显示顺序 */
  private readonly order: number[] = []
  private activeId: number | null = null
  private nextId = 1
  readonly aiPointer = new AiPointer()
  private slotRect: Rect | null = null
  private closedStack: { url: string; id: number }[] = []
  private group?: PrivateGroup
  // 本地并行预览可沿用普通窗口的历史库，自动测试始终使用独立数据。
  private readonly historyDir = !app.isPackaged && !process.argv.includes('--smoke') && process.env.VD_PREVIEW_SHARED_HISTORY === '1'
    ? join(app.getPath('appData'), 'videodownloader')
    : app.getPath('userData')
  readonly history = new HistoryStore(join(this.historyDir, 'history.sqlite'), () => this.send('history-changed', undefined))

  clearHistory(ids: number[]): void {
    this.history.clear(ids)
    const removed = new Set(ids)
    this.closedStack = this.closedStack.filter(item => !removed.has(item.id))
    for (const tab of this.tabs.values()) {
      if (tab.historyId && removed.has(tab.historyId)) tab.historyId = undefined
    }
  }

  privateHttpFor(wcId: number | null | undefined): HttpService | undefined {
    return this.tabByWc(wcId)?.incognito ? this.group?.http : undefined
  }

  private endPrivate(): void {
    const group = this.group
    this.group = undefined
    if (group) {
      for (const ses of [group.session, group.http.session]) {
        void Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
      }
    }
  }

  private record(tab: Tab, url: string): void {
    tab.historyId = undefined
    if (tab.incognito || !this.tabs.has(tab.id) || this.isHomeUrl(url)) return
    try {
      tab.historyId = this.history.visit(url, tab.title)
    } catch {
      this.deps.notify('error', '浏览记录写入失败，请检查磁盘空间或目录权限')
    }
  }
  private readonly pendingCaptures = new Map<string, (reply: PageCaptureReply | null) => void>()
  readonly classic: Classic
  constructor(
    readonly session: Session,
    private readonly deps: BrowserDeps
  ) {
    this.classic = new Classic(session)
    const settings = deps.settings.get()
    this.aiPointer.setTrail(settings.developerMode ? settings.pointerTrail : 0)
    this.aiPointer.curves = () => this.mouseCurves()
  }

  get window(): BrowserWindow | null {
    return this.win
  }

  mouseCurves: () => readonly MouseCurve[] = () => []

  ordinaryTab(id: number) {
    const tab = this.tabs.get(id)
    return tab && !tab.historyPage && !tab.incognito && !tab.failedUrl && !tab.wc.isDestroyed() ? tab : null
  }

  get activeTab(): Tab | null {
    return this.activeId == null ? null : (this.tabs.get(this.activeId) ?? null)
  }

  /* --------------------------------- 窗口与 UI -------------------------------- */

  setDevAiAddress(address: string) {
    if (app.isPackaged || !this.win || this.win.isDestroyed()) return
    this.win.setTitle(APP_NAME + ' · Dev' + (address ? ' · AI ' + address : ''))
    if (address) console.info('[CourseNeedMe Dev] AI ' + address)
  }

  createWindow(): BrowserWindow {
    const icon = app.isPackaged
      ? join(__dirname, '../renderer/icon.png')
      : join(__dirname, '../../src/renderer/public/icon.png')
    if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(icon)
    const win = new BrowserWindow({
      icon,
      width: 1480,
      height: 940,
      minWidth: 720,
      minHeight: 480,
      show: false,
      title: app.isPackaged ? APP_NAME : APP_NAME + ' · Dev',
      autoHideMenuBar: true,
      // 先铺一个与主题一致的底色，避免界面加载完成前闪白。
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1b1f' : '#f3f4f6',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    this.win = win
    win.once('ready-to-show', () => win.show())
    win.on('move', () => this.restorePointer())
    win.on('restore', () => this.restorePointer())
    win.on('close', () => this.aiPointer.destroy())
    win.on('resize', () => this.layout())
    win.on('closed', () => {
      this.onLoginContextChange?.()
      this.win = null
      for (const tab of this.tabs.values()) {
        if (!tab.wc.isDestroyed()) {
          this.deps.registry.close(tab.wc.id)
          tab.wc.close()
        }
      }
      this.tabs.clear()
      this.order.length = 0
      this.activeId = null
      this.endPrivate()
    })
    win.on('page-title-updated', (event) => event.preventDefault())

    // 界面层自身永远不导航、不开新窗口，页面内容全部在 WebContentsView 里。
    const shellWc = win.webContents
    shellWc.setWindowOpenHandler(() => ({ action: 'deny' }))
    shellWc.on('will-navigate', (event) => event.preventDefault())
    this.installShortcuts(shellWc)

    const devUrl = process.env.ELECTRON_RENDERER_URL
    if (devUrl) void win.loadURL(devUrl)
    else void win.loadFile(join(__dirname, '../renderer/index.html'))
    return win
  }

  send<K extends keyof EventApi>(type: K, payload: EventApi[K]): void {
    const wc = this.win?.webContents
    if (!wc || wc.isDestroyed()) return
    try {
      wc.send(IPC.event, { type, payload })
    } catch {
      // 界面尚未加载完成时发送会失败，随后的快照会补齐。
    }
  }

  tabsState(): TabsState {
    return { tabs: this.ordered().map((tab) => this.toInfo(tab)), activeTabId: this.activeId }
  }

  private toInfo(tab: Tab): TabInfo {
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      isLoading: tab.isLoading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      favicon: tab.favicon,
      incognito: tab.incognito,
      historyPage: tab.historyPage,
      isHome: this.isHomeUrl(tab.url)
    }
  }

  videosState(wcId: number | null) {
    const tab = wcId == null ? null : this.tabByWc(wcId)
    return {
      tabId: tab?.id ?? null,
      pageUrl: tab?.url ?? '',
      pageTitle: tab?.title ?? '',
      loading: tab?.isLoading ?? false,
      items: this.deps.registry.list(wcId)
    }
  }

  pluginReady?: (wc: WebContents) => void
  pluginForget?: (wc: WebContents) => void
  pluginPages() {
    return this.ordered().filter(t=>!t.incognito&&!t.historyPage&&!t.wc.isDestroyed()&&!t.wc.isLoadingMainFrame()).map(t=>t.wc)
  }

  private ordered(): Tab[] {
    return this.order.map((id) => this.tabs.get(id)).filter((tab): tab is Tab => !!tab)
  }

  private emitTabs(): void {
    this.send('tabs', this.tabsState())
  }

  private emitVideos(wcId?: number): void {
    const active = this.activeTab
    if (!active) return this.send('videos', this.videosState(null))
    if (wcId != null && wcId !== active.wc.id) return
    this.send('videos', this.videosState(active.wc.id))
  }

  onVideosChanged = (wcId: number): void => {
    this.emitVideos(wcId)
  }

  /* ---------------------------------- 标签页 --------------------------------- */

  private homeUrl(): string {
    const devUrl = process.env.ELECTRON_RENDERER_URL
    return devUrl ? `${devUrl}/newtab.html` : pathToFileURL(join(__dirname, '../renderer/newtab.html')).href
  }

  isHomeUrl(url: string): boolean {
    try {
      const current = new URL(url)
      const home = new URL(this.homeUrl())
      return current.origin === home.origin && current.pathname === home.pathname
    } catch {
      return false
    }
  }

  tabByWc(wcId: number | null | undefined): Tab | null {
    if (wcId == null) return null
    for (const tab of this.tabs.values()) {
      if (tab.wc.id === wcId) return tab
    }
    return null
  }

  urlOf(wcId: number | null): string {
    return wcId == null ? '' : (this.tabByWc(wcId)?.url ?? '')
  }

  pageTitle(wcId: number): string {
    const tab = this.tabByWc(wcId)
    if (!tab) return ''
    return this.isHomeUrl(tab.url) ? '' : tab.title
  }

  toggleHistory(): void {
    const current = this.activeTab
    if (current?.historyPage) return this.closeTab(current.id)
    this.openHistory('user')
  }

  openHistory(owner: 'user' | 'ai') {
    const existing = this.ordered().find(t => t.historyPage === owner)
    if (!existing) return this.newTab(undefined, { historyPage: owner })
    if (this.activeTab !== existing) {
      existing.returnTo = this.activeTab?.id
      this.activateTab(existing.id)
    }
    return existing
  }

  newTab(url?: string, opts: { ai?: boolean; historyPage?: 'user' | 'ai'; active?: boolean; after?: number; incognito?: boolean; popup?: import("electron").BrowserWindowConstructorOptions } = {}): Tab {
    const incognito = opts.incognito ?? (opts.after != null && !!this.tabs.get(opts.after)?.incognito)
    const group = incognito ? (this.group ??= this.deps.createPrivate()) : undefined
    const popup = opts.popup
    const child = (popup as { webContents?: WebContents } | undefined)?.webContents
    const view = new WebContentsView({
      ...(child ? { webContents: child } : {}),
      webPreferences: {
        ...popup?.webPreferences,
        preload: join(__dirname, '../preload/view.js'),
        session: group?.session ?? this.session,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        // 视频常常嵌在内嵌框架里（播放器、嵌入代码），注入脚本需要在每个框架里运行才能发现它们。
        nodeIntegrationInSubFrames: true,
        autoplayPolicy: 'no-user-gesture-required',
        disableDialogs: true,
        spellcheck: false
      }
    })
    const tab = new Tab(this.nextId++, view, incognito)
    // Apply before the first layout, including links that open a new renderer.
    if (opts.ai && !incognito && !opts.historyPage) {
      const { aiViewportMode: mode, aiResolution, aiAspectRatio } = this.deps.settings.get()
      if (mode === 'fixed' || mode === 'ratio') {
        const [width, height] = (mode === 'fixed' ? aiResolution : aiAspectRatio).split(/[×:]/).map(Number)
        tab.viewport = { mode, width, height }
      }
    }
    this.tabs.set(tab.id, tab)
    const anchor = opts.after != null ? this.order.indexOf(opts.after) : this.order.length - 1
    this.order.splice(anchor + 1, 0, tab.id)
    this.deps.registry.reset(tab.wc.id)
    if (opts.historyPage) {
      tab.historyPage = opts.historyPage
      tab.title = opts.historyPage === 'ai' ? '浏览记录 · AI' : '浏览记录'
      tab.returnTo = this.activeTab?.id
      this.activateTab(tab.id)
      return tab
    }
    const dialogs = tab.dialogs = new DialogLayer(tab.wc, this.win!, () => this.activeTab === tab,
      wc => this.installShortcuts(wc), () => { if (this.activeTab === tab) this.layout() },
      () => !!this.aiControlsPage?.(),(key,detail)=>this.approveAction?.(tab.wc,key,detail)??Promise.resolve(false))
    const picker=interceptFiles(tab.wc,dialogs,()=>!!this.aiControlsPage?.() || this.activeTab!==tab,
      ()=>!tab.incognito && this.uploadsAllowed,
      (origin,valid)=>this.activeTab===tab&&!tab.incognito?this.askUpload?.(origin,valid):undefined)
    tab.filesReady=picker.ready
    tab.resetUploads=picker.reset
    tab.wc.ipc.handle('cnm:picker',(event,kind,initial,choices)=>{
      const origin=event.senderFrame?.origin
      if(!origin || !/^https?:/.test(origin) || typeof initial!=='string' || !Array.isArray(choices) ||
         choices.length>1000 || choices.some(o=>typeof o!=='string'||o.length>200))return null
      if(kind==='select')return dialogs.ask({kind,origin,message:'选择选项',choices,cancel:'取消'})
      const labels:Record<string,string>={date:'日期 YYYY-MM-DD',time:'时间 HH:mm',month:'月份 YYYY-MM',
        week:'周 YYYY-Www','datetime-local':'日期与时间 YYYY-MM-DDTHH:mm',color:'颜色 #RRGGBB'}
      if(!Object.hasOwn(labels,kind))return null
      return dialogs.ask({kind,origin,message:labels[kind],initial:initial.slice(0,60),cancel:'取消'})
    })
    tab.wc.ipc.on('cnm:print',event=>{
      const origin=event.senderFrame?.origin
      if (!origin || event.senderFrame!==tab.wc.mainFrame || !/^https?:/.test(origin))return
      const url=tab.wc.getURL()
      void dialogs.ask({kind:'print',origin,message:'打印当前页面',choices:['保存 PDF 到下载目录','系统打印（仅用户）'],
        cancel:'取消'}).then(async answer=>{
          if(answer===null || tab.wc.isDestroyed() || tab.wc.getURL()!==url || this.activeTab!==tab)return
          if (answer==='1') {
            if (!this.aiControlsPage?.() || await this.approveAction?.(tab.wc,'menu',origin+' · 打开系统打印')){
              if(this.activeTab===tab&&!tab.wc.isDestroyed()&&tab.wc.getURL()===url)tab.wc.print()
            }
            return
          }
          const pdf=await tab.wc.printToPDF({printBackground:true})
          const file='CourseNeedMe-'+Date.now()+'.pdf'
          await writeFile(join(this.deps.settings.downloadDir,file),pdf,{flag:'wx'})
          this.deps.notify('info','已保存 '+file)
        }).catch(()=>this.deps.notify('error','无法保存网页 PDF'))
    })
    tab.wc.ipc.on('cnm:dialog', (event, kind, message, initial) => {
      const origin = event.senderFrame?.origin
      if (!origin || !/^https?:/.test(origin) || !['alert','confirm','prompt'].includes(kind) ||
          typeof message !== 'string' || typeof initial !== 'string') {
        event.returnValue = null
        return
      }
      void dialogs.ask({kind, origin, message:message.slice(0,8192),
        initial:kind==='prompt'?initial.slice(0,8192):undefined,
        cancel:kind==='alert'?undefined:'取消'}).then(value=>{event.returnValue=value})
    })
    this.attach(tab)
    if (opts.active !== false) this.activateTab(tab.id)
    if (popup) {
      // Chromium owns navigation, including POST bodies and the opener relationship.
      tab.returnTo = opts.after
      const wcId = tab.wc.id
      tab.wc.once('destroyed', () => {
        if (this.win && this.tabs.has(tab.id)) this.closeTab(tab.id, wcId)
      })
    } else if (url) void this.load(tab, url)
    else void this.openHome(tab)
    this.emitTabs()
    return tab
  }

  closeTab(id: number, destroyedId?: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const index = this.order.indexOf(id)
    if (this.activeId === id) this.onLoginContextChange?.()
    tab.dialogs?.clear()
    this.tabs.delete(id)
    this.order.splice(index, 1)
    if (tab.historyId && !tab.incognito) {
      this.closedStack.push({ url: tab.url, id: tab.historyId })
      if (this.closedStack.length > MAX_CLOSED_TABS) this.closedStack.shift()
    }
    this.deps.registry.close(destroyedId ?? tab.wc.id)
    this.win?.contentView.removeChildView(tab.view)
    if (destroyedId === undefined && !tab.wc.isDestroyed()) tab.wc.close()

    if (tab.incognito && !this.ordered().some(t => t.incognito)) this.endPrivate()
    if (this.activeId === id) {
      this.activeId = null
      const neighbor = this.tabs.get(tab.returnTo ?? -1) ?? this.tabs.get(this.order[index] ?? -1) ?? this.tabs.get(this.order[index - 1] ?? -1)
      if (neighbor) this.activateTab(neighbor.id)
      else this.newTab()
    } else {
      this.emitTabs()
    }
  }

  moveTab(id: number, target: number): void {
    const from = this.order.indexOf(id)
    const to = this.order.indexOf(target)
    if (from < 0 || to < 0 || from === to) return
    this.order.splice(from, 1)
    this.order.splice(to, 0, id)
    this.emitTabs()
  }

  activateTab(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const previous = this.activeTab
    if (previous !== tab) {
      this.aiPointer.finishVideo(true)
      this.onLoginContextChange?.()
    }
    this.activeId = id
    if (previous && previous !== tab) previous.dialogs?.layout(previous.view.getBounds(), previous.fit)
    const win = this.win
    if (win && !win.isDestroyed()) {
      const root = win.contentView
      if (previous && previous !== tab) root.removeChildView(previous.view)
      // 重复添加同一个视图会把它提到最上层。
      if (!tab.historyPage) root.addChildView(tab.view)
      this.layout()
    }
    if (tab.historyPage) win?.webContents.focus()
    else if (!tab.wc.isDestroyed()) tab.surface.focus()
    this.emitTabs()
    this.emitVideos(tab.wc.id)
    this.emitTargetUrl('')
    this.deps.registry.sweepThumbs(tab.wc.id)
  }

  reopenClosed(): void {
    const url = this.closedStack.pop()?.url
    if (url) this.newTab(url)
  }

  private cycleTab(step: number): void {
    const ids = this.order
    if (ids.length < 2) return
    const index = Math.max(0, ids.indexOf(this.activeId ?? -1))
    this.activateTab(ids[(index + step + ids.length) % ids.length])
  }

  /* ---------------------------------- 导航 ---------------------------------- */

  private async load(tab: Tab, url: string): Promise<void> {
    tab.failedUrl = null
    try {
      tab.retry=()=>void this.load(tab,url)
      await tab.wc.loadURL(url)
    } catch {
      // 加载失败由 did-fail-load 统一处理；被新导航取代时也会在这里抛出。
    }
  }

  private async openHome(tab: Tab): Promise<void> {
    tab.failedUrl = null
    const devUrl = process.env.ELECTRON_RENDERER_URL
    try {
      if (devUrl) await tab.wc.loadURL(this.homeUrl())
      else await tab.wc.loadFile(join(__dirname, '../renderer/newtab.html'))
    } catch {
      // 同 load()。
    }
  }

  /** 把地址栏输入解析成要加载的地址：URL 原样加载，其余交给搜索引擎。 */
  resolveInput(raw: string): string {
    const input = raw.trim()
    if (!input) return ''
    const address = webAddress(input)
    if (address) return address
    if (/^[a-z][a-z0-9+.-]*:/i.test(input)) return input
    return SEARCH_ENGINES[this.deps.settings.get().searchEngine](encodeURIComponent(input))
  }

  navigate(input: string): void {
    const url = this.resolveInput(input)
    const tab = this.activeTab
    if (!url || !tab) return
    if (tab.historyPage) {
      this.newTab(url)
      return
    }
    this.emitTargetUrl('')
    void this.load(tab, url)
  }

  goBack(): void {
    const tab = this.activeTab
    if (tab) {
      tab.retry=()=>tab.wc.navigationHistory.goBack()
      tab.retry()
    }
  }

  goForward(): void {
    const tab = this.activeTab
    if (tab) {
      tab.retry=()=>tab.wc.navigationHistory.goForward()
      tab.retry()
    }
  }

  reload(ignoreCache = false): void {
    const tab = this.activeTab
    if (!tab || tab.wc.isDestroyed()) return
    if (tab.historyPage) return this.send('history-changed', undefined)
    if (tab.failedUrl) {
      void this.load(tab, tab.failedUrl)
      return
    }
    if (this.isHomeUrl(tab.url)) {
      void this.openHome(tab)
      return
    }
    tab.retry=()=>ignoreCache?tab.wc.reloadIgnoringCache():tab.wc.reload()
    if (ignoreCache) tab.wc.reloadIgnoringCache()
    else tab.wc.reload()
  }

  stop(): void {
    const tab = this.activeTab
    if (tab && !tab.wc.isDestroyed()) tab.wc.stop()
  }

  loadHome(): void {
    const tab = this.activeTab
    if (tab?.historyPage) this.newTab()
    else if (tab) void this.openHome(tab)
  }

  focusActiveView(): void {
    const tab = this.activeTab
    if (tab?.historyPage) this.win?.webContents.focus()
    else if (tab && !tab.wc.isDestroyed()) tab.surface.focus()
  }

  /* --------------------------------- 页面事件 -------------------------------- */

  private attach(tab: Tab): void {
    const { wc } = tab

    wc.ipc.on('course:classic-active', (event, origin) => {
      const active = !tab.incognito && event.senderFrame === wc.mainFrame &&
        this.deps.settings.enabled('classic') && this.deps.settings.get().classicSites.includes(origin)
      if (active) this.classic.prepare(wc)
      event.returnValue = active
    })
    wc.on('did-frame-finish-load', (_, main, pid, rid) => {
      if (!main && !tab.incognito && this.deps.settings.enabled('classic'))
        this.classic.attachGameFrame(wc, pid, rid, this.deps.settings.get().classicSites)
    })
    wc.once('destroyed', () => {this.classic.forget(wc);this.pluginForget?.(wc)})
    wc.on('dom-ready', () => {
      if (!tab.incognito && !tab.historyPage) this.pluginReady?.(wc)
      if (!tab.incognito && this.deps.settings.enabled('classic'))
        this.classic.attach(wc, this.deps.settings.get().classicSites)
    })
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      this.classic.forget(wc)
      this.pluginForget?.(wc)
      if (this.activeTab === tab) this.onPickerNavigation?.()
      // 内置错误页不是用户访问的页面，保留失败前的状态。
      if (tab.failedUrl && details.url.startsWith('data:text/html')) return
      tab.failedUrl = null
      this.deps.registry.reset(wc.id)
      tab.historyId = undefined
      tab.url = details.url
      this.emitTabs()
      this.emitVideos(wc.id)
    })

    wc.on('did-navigate', (_event, url, status) => {
      if (tab.failedUrl && url.startsWith('data:text/html')) return
      if (tab === this.activeTab && tab.viewport.mode === 'fixed') this.layout()
      tab.url = url
      tab.title = this.isHomeUrl(url) ? HOME_TITLE : ''
      if (status < 400) this.record(tab, url)
      tab.favicon = null
      this.deps.registry.setPage(wc.id, url, tab.title)
      this.emitTabs()
    })

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      if (tab.url !== url) this.record(tab, url)
      tab.url = url
      this.deps.registry.setPage(wc.id, url, tab.title)
      this.emitTabs()
    })

    wc.on('page-title-updated', (_event, title) => {
      tab.title = this.isHomeUrl(tab.url) ? HOME_TITLE : title || tab.title
      if (tab.historyId) {
        try { this.history.rename(tab.historyId, tab.title) }
        catch { this.deps.notify('error', '浏览记录标题保存失败') }
      }
      this.deps.registry.setPage(wc.id, tab.url, tab.title)
      this.emitTabs()
    })

    wc.on('page-favicon-updated', (_event, favicons) => {
      tab.favicon = favicons.find((f) => /^(https?|file|data):/.test(f)) ?? null
      this.emitTabs()
    })

    wc.on('did-start-loading', () => {
      tab.isLoading = true
      this.emitTabs()
      this.emitVideos(wc.id)
    })

    wc.on('did-stop-loading', () => {
      tab.isLoading = false
      this.emitTabs()
      this.emitVideos(wc.id)
      // 懒加载的视频往往在页面加载结束后才有画面。
      setTimeout(() => this.deps.registry.sweepThumbs(wc.id), 1200)
    })

    wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return
      if (!/^https?:/i.test(validatedURL)) return
      event.preventDefault()
      this.showErrorPage(tab, validatedURL, errorCode, errorDescription)
    })

    wc.on('update-target-url', (_event, url) => {
      if (this.activeTab === tab) this.emitTargetUrl(url)
    })

    // <video> 进入全屏时，WebContentsView 需要自己铺满整个窗口。
    wc.on('enter-html-full-screen', () => {
      tab.htmlFullscreen = true
      this.layout()
    })
    wc.on('leave-html-full-screen', () => {
      tab.htmlFullscreen = false
      this.layout()
    })

    wc.on('unresponsive', () => {
      if (tab.dialogs?.wc) return
      void this.ask(wc,{kind:'unresponsive',origin:wc.mainFrame.origin,message:'这个页面没有响应',
        cancel:'继续等待',accept:'强制重新加载'}).then(answer=>{
        if(answer!==null && !wc.isDestroyed()) {
          wc.forcefullyCrashRenderer()
          wc.reload()
        }
      })
    })

    wc.on('will-prevent-unload', event => {
      if (tab.leaving && Date.now()<tab.leaving) {
        tab.leaving=0
        event.preventDefault()
        return
      }
      if (tab.dialogs?.question?.kind==='leave') return
      const retry=tab.retry
      const page=wc.getURL()
      void this.ask(wc,{kind:'leave',origin:wc.mainFrame.origin,
        message:'此页面可能有未保存的更改。'+(retry?'确定离开吗？':'允许接下来 5 秒内再次尝试离开吗？'),
        cancel:'留在此页',accept:retry?'离开':'允许重试'}).then(value=>{
          if(value===null || wc.isDestroyed() || page!==wc.getURL())return
          tab.leaving=Date.now()+5000
          retry?.()
        })
    })
    wc.on('did-navigate',()=>{tab.leaving=0;tab.retry=undefined})
    wc.on('did-stop-loading',()=>{tab.retry=undefined})

    wc.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      this.showErrorPage(tab, tab.url, 0, `页面进程已退出（${details.reason}）`)
    })

    wc.on('context-menu', (_event, params) => this.showContextMenu(tab, params))
    wc.on('will-navigate', (details) => this.handleExternalProtocol(tab,details))
    wc.setWindowOpenHandler((details) => {
      const url = details.url || 'about:blank'
      if (url === 'about:blank' || /^https?:\/\//i.test(url)) {
        return {
          action: 'allow',
          outlivesOpener: true,
          overrideBrowserWindowOptions: {
            webPreferences: {
              session: wc.session, sandbox: true, contextIsolation: true, nodeIntegration: false,
              webSecurity: true, allowRunningInsecureContent: false, webviewTag: false
            }
          },
          createWindow: popup => this.newTab(undefined, {
            ai: tab === this.activeTab && !!this.aiControlsPage?.(),
            after: tab.id, active: details.disposition !== 'background-tab', popup
          }).wc
        }
      }
      this.handleNewWindow(tab, url, details.disposition)
      return { action: 'deny' }
    })
    this.installShortcuts(wc)
  }

  private showErrorPage(tab: Tab, url: string, code: number, description: string): void {
    if (tab.wc.isDestroyed()) return
    tab.failedUrl = url
    tab.url = url
    if (!tab.title) tab.title = url
    tab.isLoading = false
    this.emitTabs()
    this.emitVideos(tab.wc.id)
    const html = buildErrorPage(url, code, description)
    void tab.wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => undefined)
  }

  /** 在来源标签页确认后再交给外部应用。 */
  private handleExternalProtocol(tab:Tab,details: { url: string; isMainFrame: boolean; isSameDocument: boolean; preventDefault: () => void }): void {
    if (!details.isMainFrame || details.isSameDocument) return
    let protocol = ''
    try {
      protocol = new URL(details.url).protocol.toLowerCase()
    } catch {
      return
    }
    if (SAFE_PROTOCOLS.has(protocol)) return
    details.preventDefault()
    this.confirmExternal(tab, protocol, details.url)
  }

  private confirmExternal(tab:Tab, protocol:string, url:string) {
    const wc=tab.wc
    if (!/^(https?):/.test(wc.mainFrame.origin) || /^(javascript|vbscript):/.test(protocol)) return
    void this.ask(wc,{kind:'external',origin:wc.mainFrame.origin,
      message:'打开外部应用处理 '+protocol+' 链接？',accept:'打开',cancel:'取消',human:true,permission:'external'})
      .then(answer=>{if(answer!==null && !wc.isDestroyed()) void shell.openExternal(url).catch(()=>undefined)})
  }

  /** 所有新窗口请求都在本窗口里以新标签页打开。 */
  private handleNewWindow(from: Tab, rawUrl: string, disposition: string): void {
    const url = (rawUrl ?? '').trim()
    if (!url || url === 'about:blank') return
    let protocol = ''
    try {
      protocol = new URL(url).protocol.toLowerCase()
    } catch {
      return
    }
    if (!SAFE_PROTOCOLS.has(protocol)) {
      if (TRUSTED_PROTOCOLS.has(protocol)) this.confirmExternal(from,protocol,url)
      return
    }
    this.newTab(url, { ai: from === this.activeTab && !!this.aiControlsPage?.(), after: from.id, active: disposition !== 'background-tab' })
  }

  private showContextMenu(tab: Tab, params: ContextMenuParams): void {
    const win = this.win
    if (!win || tab.dialogs?.wc) return
    showContextMenu(tab.wc, params, {
      choose: async options => {
        const value=await this.ask(tab.wc,{kind:'menu',origin:tab.wc.mainFrame.origin,
          message:'页面菜单', choices:options,cancel:'取消'})
        if(value===null || this.activeTab!==tab) return -1
        const index=Number(value)
        if (this.aiControlsPage?.() && !['返回','前进','重新加载'].includes(options[index])) {
          const label=options[index]
          if(!label||label==='检查元素')return -1
          const key=/复制|剪切|粘贴/.test(label)?'clipboard':'menu'
          if(!await this.approveAction?.(tab.wc,key,tab.wc.mainFrame.origin+' · '+label)||this.activeTab!==tab)return -1
        }
        return index
      },
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      back: () => tab.wc.navigationHistory.goBack(),
      forward: () => tab.wc.navigationHistory.goForward(),
      reload: () => {
        if (tab.failedUrl) void this.load(tab, tab.failedUrl)
        else tab.wc.reload()
      },
      newTab: (url) => this.newTab(url, { ai: tab === this.activeTab && !!this.aiControlsPage?.(), after: tab.id }),
      notify: this.deps.notify,
      videoEnabled: this.deps.settings.enabled('video'),
      downloadUrl: (url) => this.downloadFromPage(tab, url)
    })
  }

  /** 右键菜单「下载此视频」：先登记到清单，再交给下载器。 */
  private downloadFromPage(tab: Tab, url: string): void {
    try {
      if (!this.deps.settings.enabled('video')) return
      const entry = this.deps.registry.adopt(tab.wc.id, url)
      if (!entry) throw new Error('无法识别该视频地址')
      this.deps.downloads.add(this.deps.registry.toItem(entry), tab.url, {}, this.privateHttpFor(tab.wc.id))
    } catch (err) {
      this.deps.notify('error', describeError(err))
    }
  }

  private emitTargetUrl(url: string): void {
    this.send('target-url', url)
  }

  /* --------------------------------- 视图布局 -------------------------------- */

  /** 页面视图应占据的区域（相对窗口内容区），由界面层在尺寸变化时上报。 */
  setSlotRect(rect: Rect): void {
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return
    this.slotRect = { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.max(0, rect.width), height: Math.max(0, rect.height) }
    this.layout()
  }

  viewport(id: number, change: ViewChange = {}) {
    const tab = this.activeTab
    if (!tab || tab.id !== id || tab.wc.isDestroyed()) throw Error('请先切换到目标标签页')
    const { mode, width, height, zoom } = change
    this.validateViewport(change)
    if (mode === 'fixed' || mode === 'ratio') tab.viewport = { mode, width, height }
    else if (mode === 'window') tab.viewport = { mode }
    if (zoom !== undefined) tab.wc.setZoomFactor(zoom / 100)
    if (mode || zoom !== undefined) this.layout()
    return { ...tab.viewport, zoom: Math.round(tab.wc.getZoomFactor() * 100),
      bounds: tab.view.getBounds(), fit: tab.fit, fullscreen: tab.htmlFullscreen }
  }

  private validateViewport({ mode, width, height }: ViewChange) {
    if (mode === 'fixed' || mode === 'ratio') {
      const min = mode === 'fixed' ? 240 : 1
      if (!width || !height || Math.min(width, height) < min || Math.max(width, height) > 4096 ||
          width / height < 0.2 || width / height > 5) throw Error('请指定有效宽高，固定分辨率每边 240–4096，宽高比 1:5 至 5:1')
    } else if (width !== undefined || height !== undefined) throw Error('宽高需配合 fixed 或 ratio 使用')
  }

  async previewViewport(id: number, change: ViewChange) {
    const current = this.viewport(id)
    this.validateViewport(change)
    if (!this.win || current.fullscreen) return
    const { mode, width, height, zoom } = change
    const steps: { row: number; value?: string; options?: string[] }[] = []
    if (mode === 'window' && zoom === 100) steps.push({ row: 5 })
    else {
      if (zoom !== undefined) steps.push({ row: 0, value: zoom + '%', options: zoomLevels.map(z => z + '%') })
      if (mode === 'window') steps.push({ row: 2 })
      if (mode === 'ratio') steps.push({ row: 3, value: width + ':' + height, options: aspectRatios })
      if (mode === 'fixed') steps.push({ row: 4, value: width + '×' + height, options: resolutions })
    }
    const label = current.mode === 'window' ? '跟随窗口' :
      [current.width, current.height].join(current.mode === 'ratio' ? ':' : '×')
    await this.aiPointer.viewportMenu(this.win, [
      '页面缩放 · ' + current.zoom + '%', '当前视口 · ' + label, '跟随窗口', '宽高比', '固定分辨率', '恢复默认显示'
    ], steps).catch(() => {
      // The preview is optional. Apply the validated change even if the window cannot render it.
      console.warn('无法播放页面显示设置动画')
    })
  }

  showViewportMenu(): void {
    const tab = this.activeTab
    if (!this.win || !tab || tab.historyPage) return
    const current = this.viewport(tab.id)
    const apply = (change: ViewChange) => {
      if (tab === this.activeTab) this.viewport(tab.id, change)
    }
    const sizes = (mode: 'ratio' | 'fixed', list: string[]) => list.map(label => {
      const [width, height] = label.split(/[:×]/).map(Number)
      return { label, type: 'checkbox' as const,
        checked: current.mode === mode && current.width === width && current.height === height,
        click: () => apply({ mode, width, height }) }
    })
    const label = current.mode === 'window' ? '跟随窗口' :
      [current.width, current.height].join(current.mode === 'ratio' ? ':' : '×')
    Menu.buildFromTemplate([
      { label: '页面缩放 · ' + current.zoom + '%', submenu: zoomLevels.map(zoom =>
        ({ label: zoom + '%', type: 'checkbox' as const, checked: current.zoom === zoom, click: () => apply({ zoom }) })) },
      { type: 'separator' },
      { label: '当前视口 · ' + label, enabled: false },
      { label: '跟随窗口', type: 'checkbox', checked: current.mode === 'window', click: () => apply({ mode: 'window' }) },
      { label: '宽高比', submenu: sizes('ratio', aspectRatios) },
      { label: '固定分辨率', submenu: sizes('fixed', resolutions) },
      { type: 'separator' },
      { label: '恢复默认显示', click: () => apply({ mode: 'window', zoom: 100 }) }
    ]).popup({ window: this.win })
  }

  startPointer(): void {
    this.aiPointer.start()
    this.restorePointer()
  }

  endToolbarAction(): void {
    this.aiPointer.leaveToolbar()
    this.restorePointer(true)
  }

  syncPageHover() {
    const tab = this.activeTab
    if (!tab || tab.dialogs?.question?.private || tab.wc.isDestroyed() || !this.aiControlsPage?.() || !/^https?:/.test(tab.wc.getURL())) return
    const bounds = tab.view.getBounds()
    const point = this.aiPointer.coordinates(bounds.width, bounds.height)
    if (point && bounds.width && bounds.height)
      this.sendAiInput(tab.surface, {type: 'mouseMove', x: point.x, y: point.y})
  }

  private restorePointer(glide = false): void {
    const tab = this.activeTab
    if (!this.win || !tab || tab.wc.isDestroyed()) return this.aiPointer.hide()
    const bounds = tab.view.getBounds()
    const workspace = tab.htmlFullscreen ? bounds : this.slotRect
    if (workspace) this.aiPointer.setWorkspace(this.win, workspace)
    this.aiPointer.restore(this.win, bounds, glide)
    this.syncPageHover()
  }

  ask(wc: WebContents, question: Question) {
    return this.ordered().find(t=>t.wc===wc)?.dialogs?.ask(question) ?? Promise.resolve(null)
  }

  /** 浏览器触发的下载先用内置保存对话框确认位置，AI 和真人都能操作，并可打开文件夹选择器。 */
  async askDownloadSave(info: { defaultPath: string; fileName: string; dir: string; pageUrl: string }): Promise<string | null | undefined> {
    const tabs = this.ordered().filter(t => t.dialogs && !t.incognito && !t.historyPage && !t.wc.isDestroyed())
    const tab = tabs.find(t => t === this.activeTab) ?? tabs.find(t => t.wc.getURL() === info.pageUrl) ?? tabs[0]
    const layer = tab?.dialogs
    if (!tab || !layer) return undefined
    const origin = tab.wc.mainFrame.origin || tab.wc.getURL()
    const valid = () => !!this.ordinaryTab(tab.id) && !tab.wc.isDestroyed()
    let path = info.defaultPath
    while (valid()) {
      const answer = await layer.ask({
        kind: 'save',
        origin,
        message: `下载文件保存在哪里？

输入完整保存路径，或点击“浏览…”选择文件夹；当前保存路径：
${path}`,
        initial: path,
        accept: '保存',
        cancel: '取消'
      })
      if (answer === null || !valid()) return null
      if (!answer.startsWith('browse:')) return answer
      const typed = answer.slice(7).trim().replace(/^"(.*)"$/, '$1')
      const abs = typed ? (isAbsolute(typed) ? typed : join(info.dir, typed)) : ''
      let start = info.dir
      let name = info.fileName
      if (abs) {
        try {
          const stat = statSync(abs)
          if (stat.isDirectory()) start = abs
          else { start = dirname(abs); name = basename(abs) || info.fileName }
        } catch {
          const parent = dirname(abs)
          if (existsSync(parent)) { start = parent; name = basename(abs) || info.fileName }
        }
      }
      const folder = await chooseFolder(layer, origin, valid, start)
      if (folder) path = join(folder, name)
    }
    return undefined
  }

  /** 让 AI 的操作过程对用户可见：窗口最小化或不在最前时先恢复/置顶。 */
  revealWindow(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
    win.moveTop()
  }

  private layout(): void {
    this.layoutPage()
    const tab=this.activeTab
    tab?.dialogs?.layout(tab.view.getBounds(),tab.fit)
    this.restorePointer()
  }

  private layoutPage(): void {
    const tab = this.activeTab
    const win = this.win
    if (!tab || !win || win.isDestroyed() || tab.wc.isDestroyed()) return
    const { mode, width: w, height: h } = tab.viewport
    if (tab.emulating && (tab.htmlFullscreen || mode !== 'fixed')) {
      tab.wc.disableDeviceEmulation()
      tab.emulating = false
      tab.fit = 1
    }
    if (tab.htmlFullscreen) {
      const [width, height] = win.getContentSize()
      tab.view.setBounds({ x: 0, y: 0, width, height })
    } else if (this.slotRect) {
      const slot = this.slotRect
      if (!w || !h || !slot.width || !slot.height) {
        tab.view.setBounds(slot)
        return
      }
      const fit = Math.min(slot.width / w, slot.height / h)
      const width = Math.max(1, Math.round(w * fit))
      const height = Math.max(1, Math.round(h * fit))
      tab.view.setBounds({ x: Math.round(slot.x + (slot.width - width) / 2),
        y: Math.round(slot.y + (slot.height - height) / 2), width, height })
      // The new WebContents has no renderer until its first navigation commits.
      // did-navigate reapplies this layout once device emulation is safe.
      if (mode === 'fixed' && tab.wc.getURL() && tab.wc.getURL() !== 'about:blank') {
        tab.fit = fit
        tab.wc.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width: w, height: h },
          viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: { width: w, height: h }, scale: fit })
        tab.emulating = true
      }
    }
  }

  /* ---------------------------------- 快捷键 --------------------------------- */

  private installShortcuts(wc: WebContents): void {
    wc.on('before-mouse-event', (event, mouse) => {
      if (this.injecting === wc || Date.now() < this.nativeInputUntil || wc !== this.activeTab?.surface || !this.aiControlsPage?.()) return
      if (mouse.type === 'mouseMove' || mouse.type === 'mouseEnter' || mouse.type === 'mouseLeave') {
        event.preventDefault()
      } else if (mouse.type === 'mouseDown' || mouse.type === 'mouseWheel') {
        // Pause synchronously, then let Chromium deliver this very first input.
        this.onUserInput?.()
      }
    })
    wc.on('did-finish-load', () => {
      if (wc === this.activeTab?.wc) this.syncPageHover()
    })
    wc.on('cursor-changed', (_, shape) => {
      if (wc === this.activeTab?.surface && this.aiControlsPage?.()) this.aiPointer.setShape(shape)
    })
    wc.ipc.on('course:user-input', (event, input) => {
      if (Date.now() < this.nativeInputUntil) return
      if (!input || !this.isAiMouse?.(wc, {...input,frameId:event.senderFrame?.frameTreeNodeId})) this.onUserInput?.()
    })
    wc.on('before-input-event', (event, input) => {
      if (this.injecting === wc) return
      // Shell input is scoped to .workspace in preload. Consumed shortcuts bypass its DOM events.
      const page = wc !== this.win?.webContents
      if (page && (input.type === 'keyDown' || input.type === 'rawKeyDown')) this.onUserInput?.()
      if (this.handleShortcut(input, wc)) {
        event.preventDefault()
        if (!page && input.key.toLowerCase() !== 'j') this.onUserInput?.()
      }
    })
  }

  /**
   * 键盘快捷键同时作用于页面视图和界面层。返回 true 表示已处理（不再交给页面）。
   */
  handleShortcut(input: Input, source: WebContents): boolean {
    if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return false
    const key = (input.key || '').toLowerCase()
    const code = input.code || ''
    const ctrl = input.control || input.meta
    const alt = input.alt
    const shift = input.shift
    const isShell = source.id === this.win?.webContents.id
    const tab = isShell ? this.activeTab : this.tabByWc(source.id)

    if (key === 'f12') {
      this.toggleDevTools(source)
      return true
    }

    if (alt && !ctrl && !shift) {
      if (key === 'arrowleft') {
        this.goBack()
        return true
      }
      if (key === 'arrowright') {
        this.goForward()
        return true
      }
      if (key === 'd' && isShell) {
        this.win?.webContents.focus()
        this.send('focus-address', undefined)
        return true
      }
      return false
    }

    if (!ctrl || alt) {
      if (key === 'f5' && !shift) {
        this.reload(false)
        return true
      }
      if (key === 'f11' && !shift) {
        const win = this.win
        if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen())
        return true
      }
      if (key === 'escape' && !isShell && tab?.isLoading) {
        this.stop()
        return true
      }
      return false
    }

    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code)?.[1]

    // 缩放只作用于页面视图，界面本身保持 100%。
    if (!shift && (code === 'Equal' || code === 'NumpadAdd' || key === '=' || key === '+')) {
      return this.zoom(source, 1)
    }
    if (!shift && (code === 'Minus' || code === 'NumpadSubtract' || key === '-')) {
      return this.zoom(source, -1)
    }
    if (!shift && (code === 'Digit0' || code === 'Numpad0')) return this.zoom(source, 0)

    if (key === 'f5' || (shift && key === 'r')) {
      this.reload(true)
      return true
    }
    if (shift && key === 'i') {
      this.toggleDevTools(source)
      return true
    }

    if (!shift) {
      if (key === 't') {
        this.newTab()
        return true
      }
      if (key === 'w' || key === 'f4') {
        if (tab) this.closeTab(tab.id)
        return true
      }
      if (key === 'tab' || key === 'pagedown') {
        this.cycleTab(1)
        return true
      }
      if (key === 'pagup') {
        this.cycleTab(-1)
        return true
      }
      if (digit) {
        const ids = this.order
        const target = ids[digit === '9' ? ids.length - 1 : Number(digit) - 1]
        if (target != null) this.activateTab(target)
        return true
      }
      if (key === 'l') {
        this.win?.webContents.focus()
        this.send('focus-address', undefined)
        return true
      }
      if (key === 'r') {
        this.reload(false)
        return true
      }
      if (key === 'h') {
        this.toggleHistory()
        return true
      }
      if (key === 'j' && this.deps.settings.enabled('video')) {
        this.send('show-view', 'downloads')
        return true
      }
      return false
    }

    if (key === 'n') {
      this.newTab(undefined, { incognito: true })
      return true
    }
    if (key === 't') {
      this.reopenClosed()
      return true
    }
    if (key === 'tab') {
      this.cycleTab(-1)
      return true
    }
    return false
  }

  private zoom(source: WebContents, direction: 1 | -1 | 0): boolean {
    if (source.isDestroyed() || source.id === this.win?.webContents.id) return true
    if (direction === 0) source.setZoomFactor(1)
    else {
      const current = source.getZoomFactor()
      source.setZoomFactor(Math.min(5, Math.max(0.25, current * (direction > 0 ? 1.2 : 1 / 1.2))))
    }
    return true
  }

  private toggleDevTools(source: WebContents): void {
    if (source.isDestroyed()) return
    // 独立窗口，避免停靠的开发者工具挤占页面视图或界面本身的空间。
    if (source.isDevToolsOpened()) source.closeDevTools()
    else source.openDevTools({ mode: 'detach' })
  }

  /* --------------------------------- 缩略图 ---------------------------------- */

  /** 请页面脚本给出该视频的当前画面；页面给不出时，对视口内的视频区域截图。 */
  async captureThumb(wcId: number, entry: VideoEntry): Promise<string | null> {
    const tab = this.tabByWc(wcId)
    if (!tab || tab.id !== this.activeId || tab.wc.isDestroyed() || tab.htmlFullscreen) return null

    const reply = await new Promise<PageCaptureReply | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCaptures.delete(entry.url)
        resolve(null)
      }, 1500)
      // 同一地址的旧请求作废，只保留最新的一次。
      this.pendingCaptures.get(entry.url)?.(null)
      this.pendingCaptures.set(entry.url, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      tab.wc.send(PAGE_CHANNEL.capture, { url: entry.url })
    })
    if (reply?.thumb) return reply.thumb

    const rect = reply?.rect
    if (!rect || rect.width < 16 || rect.height < 16) return null
    const bounds = tab.view.getBounds()
    const scale = tab.fit * tab.wc.getZoomFactor()
    const left = Math.max(0, Math.floor(rect.x * scale))
    const top = Math.max(0, Math.floor((rect.y) * scale))
    const right = Math.min(bounds.width, Math.ceil((rect.x + rect.width) * scale))
    const bottom = Math.min(bounds.height, Math.ceil((rect.y + rect.height) * scale))
    if (right - left < 16 || bottom - top < 16) return null
    try {
      const image = await tab.wc.capturePage({ x: left, y: top, width: right - left, height: bottom - top })
      if (image.isEmpty() || isBlankImage(image)) return null
      return `data:image/jpeg;base64,${image.resize({ width: 480 }).toJPEG(80).toString('base64')}`
    } catch {
      return null
    }
  }

  /* ------------------------------ 页面脚本的 IPC ------------------------------ */

  updateClassic(origin: string, allow: boolean) {
    for (const tab of this.tabs.values()) {
      if (tab.incognito || tab.wc.isDestroyed()) continue
      const url = tab.wc.getURL()
      if (!/^https?:/.test(url) || new URL(url).origin !== origin) continue
      // Reload only the foreground page so the compatibility preload runs before site scripts.
      if (allow && tab === this.activeTab) tab.wc.reload()
      else if (allow) this.classic.attach(tab.wc, [origin])
      else this.classic.detach(tab.wc)
    }
  }

  setVideoEnabled(active: boolean): void {
    if (!active) this.aiPointer.finishVideo(true)
    for (const tab of this.tabs.values()) {
      if (tab.wc.isDestroyed()) continue
      if (!active) this.deps.registry.reset(tab.wc.id)
      for (const frame of tab.wc.mainFrame.framesInSubtree) {
        try { frame.send('course:video-enabled', active) } catch { /* frame navigated */ }
      }
    }
    this.emitVideos()
  }

  handlePageReport(wcId: number, report: PageReport): void {
    if (!this.deps.settings.enabled('video')) return
    this.deps.registry.applyPageReport(wcId, report)
  }

  handlePageThumb(wcId: number, reply: PageCaptureReply): void {
    // 只接受当前标签页的回执，避免切页后把旧页面的画面贴到新页面上。
    const active = this.activeTab
    if (!active || active.wc.id !== wcId || !reply || typeof reply.url !== 'string') return
    if (!reply.thumb && !reply.rect && active.wc.mainFrame.frames.length > 0) {
      // 什么都没找到：页面还有内嵌框架时，可能只是这个框架里没有，等别的框架回答或超时。
      return
    }
    const pending = this.pendingCaptures.get(reply.url)
    if (!pending) return
    this.pendingCaptures.delete(reply.url)
    pending(reply)
  }

  /** 用户点击「重新扫描」时让当前页面立即上报一次。 */
  rescan(): void {
    if (!this.deps.settings.enabled('video')) return
    const tab = this.activeTab
    if (!tab || tab.wc.isDestroyed()) return
    try {
      tab.wc.send(PAGE_CHANNEL.scan)
    } catch {
      // 页面尚未准备好时忽略，下一次自动扫描会补上。
    }
    // 地址已过期的条目顺便重新读一遍播放列表：被拒绝可能只是暂时的。
    this.deps.registry.reprobeStale(tab.wc.id)
    this.deps.registry.sweepThumbs(tab.wc.id)
  }

  showView(view: SidebarView): void {
    this.send('show-view', view)
  }

  /** 各标签页的内部状态与视图位置，供自动化测试核对。 */
  debugState(): Array<{
    id: number
    wcId: number
    url: string
    title: string
    htmlFullscreen: boolean
    failedUrl: string | null
    bounds: Rect
  }> {
    return this.ordered().map((tab) => ({
      id: tab.id,
      wcId: tab.wc.id,
      url: tab.url,
      title: tab.title,
      htmlFullscreen: tab.htmlFullscreen,
      failedUrl: tab.failedUrl,
      bounds: tab.view.getBounds()
    }))
  }
}
