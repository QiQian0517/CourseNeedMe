import { webAddress } from '../shared/address'
import {
  app,
  BrowserWindow,
  WebContentsView,
  dialog,
  nativeTheme,
  shell,
  type ContextMenuParams,
  type Input,
  type Session,
  type WebContents
} from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '../shared/types'
import type { EventApi, Rect, SearchEngine, SidebarView, TabInfo, TabsState, ToastLevel } from '../shared/types'
import { PAGE_CHANNEL, type PageCaptureReply, type PageReport } from '../shared/page'
import { HistoryStore } from './history'
import { describeError, type HttpService } from './http'
import { isBlankImage } from './image'
import { showContextMenu } from './menu'
import type { SettingsStore } from './settings'
import type { VideoEntry, VideoRegistry } from './videoRegistry'
import type { DownloadManager } from './downloads/manager'

export const APP_NAME = 'CourseNeedMe'
const HOME_TITLE = '新建标签页'
/** 这些协议之外的都是要交给系统里其他程序处理的链接。 */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'data:', 'about:', 'blob:', 'devtools:'])
/** 无需确认即可直接唤起外部程序的协议。 */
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

class Tab {
  historyId?: number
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
  private readonly tabs = new Map<number, Tab>()
  /** 标签页的显示顺序 */
  private readonly order: number[] = []
  private activeId: number | null = null
  private nextId = 1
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
  constructor(
    readonly session: Session,
    private readonly deps: BrowserDeps
  ) {}

  get window(): BrowserWindow | null {
    return this.win
  }

  ordinaryTab(id: number) {
    const tab = this.tabs.get(id)
    return tab && !tab.incognito && !tab.failedUrl && !tab.wc.isDestroyed() ? tab : null
  }

  get activeTab(): Tab | null {
    return this.activeId == null ? null : (this.tabs.get(this.activeId) ?? null)
  }

  /* --------------------------------- 窗口与 UI -------------------------------- */

  createWindow(): BrowserWindow {
    const icon = app.isPackaged
      ? join(__dirname, '../renderer/icon.png')
      : join(app.getAppPath(), 'src/renderer/public/icon.png')
    if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(icon)
    const win = new BrowserWindow({
      icon,
      width: 1480,
      height: 940,
      minWidth: 720,
      minHeight: 480,
      show: false,
      title: APP_NAME,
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

  private isHomeUrl(url: string): boolean {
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

  newTab(url?: string, opts: { active?: boolean; after?: number; incognito?: boolean } = {}): Tab {
    const incognito = opts.incognito ?? (opts.after != null && !!this.tabs.get(opts.after)?.incognito)
    const group = incognito ? (this.group ??= this.deps.createPrivate()) : undefined
    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/view.js'),
        session: group?.session ?? this.session,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        // 视频常常嵌在内嵌框架里（播放器、嵌入代码），注入脚本需要在每个框架里运行才能发现它们。
        nodeIntegrationInSubFrames: true,
        autoplayPolicy: 'no-user-gesture-required',
        safeDialogs: true,
        safeDialogsMessage: '阻止此页面再创建更多对话框',
        spellcheck: false
      }
    })
    const tab = new Tab(this.nextId++, view, incognito)
    this.tabs.set(tab.id, tab)
    const anchor = opts.after != null ? this.order.indexOf(opts.after) : this.order.length - 1
    this.order.splice(anchor + 1, 0, tab.id)
    this.deps.registry.reset(tab.wc.id)
    this.attach(tab)
    if (opts.active !== false) this.activateTab(tab.id)
    if (url) void this.load(tab, url)
    else void this.openHome(tab)
    this.emitTabs()
    return tab
  }

  closeTab(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const index = this.order.indexOf(id)
    if (this.activeId === id) this.onLoginContextChange?.()
    this.tabs.delete(id)
    this.order.splice(index, 1)
    if (tab.historyId && !tab.incognito) {
      this.closedStack.push({ url: tab.url, id: tab.historyId })
      if (this.closedStack.length > MAX_CLOSED_TABS) this.closedStack.shift()
    }
    this.deps.registry.close(tab.wc.id)
    this.win?.contentView.removeChildView(tab.view)
    if (!tab.wc.isDestroyed()) tab.wc.close()

    if (tab.incognito && !this.ordered().some(t => t.incognito)) this.endPrivate()
    if (this.activeId === id) {
      this.activeId = null
      const neighbor = this.tabs.get(this.order[index] ?? -1) ?? this.tabs.get(this.order[index - 1] ?? -1)
      if (neighbor) this.activateTab(neighbor.id)
      else this.newTab()
    } else {
      this.emitTabs()
    }
  }

  activateTab(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const previous = this.activeTab
    if (previous !== tab) this.onLoginContextChange?.()
    this.activeId = id
    const win = this.win
    if (win && !win.isDestroyed()) {
      const root = win.contentView
      if (previous && previous !== tab) root.removeChildView(previous.view)
      // 重复添加同一个视图会把它提到最上层。
      root.addChildView(tab.view)
      this.layout()
    }
    if (!tab.wc.isDestroyed()) tab.wc.focus()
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
    this.emitTargetUrl('')
    void this.load(tab, url)
  }

  goBack(): void {
    this.activeTab?.wc.navigationHistory.goBack()
  }

  goForward(): void {
    this.activeTab?.wc.navigationHistory.goForward()
  }

  reload(ignoreCache = false): void {
    const tab = this.activeTab
    if (!tab || tab.wc.isDestroyed()) return
    if (tab.failedUrl) {
      void this.load(tab, tab.failedUrl)
      return
    }
    if (this.isHomeUrl(tab.url)) {
      void this.openHome(tab)
      return
    }
    if (ignoreCache) tab.wc.reloadIgnoringCache()
    else tab.wc.reload()
  }

  stop(): void {
    const tab = this.activeTab
    if (tab && !tab.wc.isDestroyed()) tab.wc.stop()
  }

  loadHome(): void {
    const tab = this.activeTab
    if (tab) void this.openHome(tab)
  }

  focusActiveView(): void {
    const tab = this.activeTab
    if (tab && !tab.wc.isDestroyed()) tab.wc.focus()
  }

  /* --------------------------------- 页面事件 -------------------------------- */

  private attach(tab: Tab): void {
    const { wc } = tab

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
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
      const win = this.win
      if (!win) return
      void dialog
        .showMessageBox(win, {
          type: 'warning',
          title: '页面没有响应',
          message: '这个页面没有响应',
          detail: `${tab.title || tab.url}\n\n可以继续等待，或者强制重新加载该页面。`,
          buttons: ['继续等待', '强制重新加载'],
          defaultId: 0,
          cancelId: 0,
          noLink: true
        })
        .then(({ response }) => {
          if (response === 1 && !wc.isDestroyed()) {
            wc.forcefullyCrashRenderer()
            wc.reload()
          }
        })
    })

    wc.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      this.showErrorPage(tab, tab.url, 0, `页面进程已退出（${details.reason}）`)
    })

    wc.on('context-menu', (_event, params) => this.showContextMenu(tab, params))
    wc.on('will-navigate', (details) => this.handleExternalProtocol(details))
    wc.setWindowOpenHandler((details) => {
      this.handleNewWindow(tab, details.url, details.disposition)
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

  /** http(s) 之外的协议交给系统处理；非常见协议先征得用户同意。 */
  private handleExternalProtocol(details: { url: string; isMainFrame: boolean; isSameDocument: boolean; preventDefault: () => void }): void {
    if (!details.isMainFrame || details.isSameDocument) return
    let protocol = ''
    try {
      protocol = new URL(details.url).protocol.toLowerCase()
    } catch {
      return
    }
    if (SAFE_PROTOCOLS.has(protocol)) return
    details.preventDefault()
    const win = this.win
    if (!win) return
    const open = (): void => {
      void shell.openExternal(details.url).catch(() => undefined)
    }
    if (TRUSTED_PROTOCOLS.has(protocol)) {
      open()
      return
    }
    void dialog
      .showMessageBox(win, {
        type: 'question',
        title: '打开外部应用',
        message: `要打开「${protocol.replace(/:$/, '')}」链接吗？`,
        detail: `${details.url}\n\n此链接需要由电脑上的其他程序打开。只有在您信任该网站的情况下才继续。`,
        buttons: ['取消', '打开'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      .then(({ response }) => {
        if (response === 1) open()
      })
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
      if (TRUSTED_PROTOCOLS.has(protocol)) void shell.openExternal(url).catch(() => undefined)
      return
    }
    this.newTab(url, { after: from.id, active: disposition !== 'background-tab' })
  }

  private showContextMenu(tab: Tab, params: ContextMenuParams): void {
    const win = this.win
    if (!win) return
    showContextMenu(win, tab.wc, params, {
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      back: () => tab.wc.navigationHistory.goBack(),
      forward: () => tab.wc.navigationHistory.goForward(),
      reload: () => {
        if (tab.failedUrl) void this.load(tab, tab.failedUrl)
        else tab.wc.reload()
      },
      newTab: (url) => this.newTab(url, { after: tab.id }),
      notify: this.deps.notify,
      downloadUrl: (url) => this.downloadFromPage(tab, url)
    })
  }

  /** 右键菜单「下载此视频」：先登记到清单，再交给下载器。 */
  private downloadFromPage(tab: Tab, url: string): void {
    try {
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

  private layout(): void {
    const tab = this.activeTab
    const win = this.win
    if (!tab || !win || win.isDestroyed() || tab.wc.isDestroyed()) return
    if (tab.htmlFullscreen) {
      const [width, height] = win.getContentSize()
      tab.view.setBounds({ x: 0, y: 0, width, height })
    } else if (this.slotRect) {
      tab.view.setBounds(this.slotRect)
    }
  }

  /* ---------------------------------- 快捷键 --------------------------------- */

  private installShortcuts(wc: WebContents): void {
    wc.on('before-input-event', (event, input) => {
      if (this.handleShortcut(input, wc)) event.preventDefault()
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
        this.send('show-view', 'history')
        return true
      }
      if (key === 'j') {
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
    const left = Math.max(0, Math.floor(rect.x))
    const top = Math.max(0, Math.floor(rect.y))
    const right = Math.min(bounds.width, Math.ceil(rect.x + rect.width))
    const bottom = Math.min(bounds.height, Math.ceil(rect.y + rect.height))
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

  handlePageReport(wcId: number, report: PageReport): void {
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
