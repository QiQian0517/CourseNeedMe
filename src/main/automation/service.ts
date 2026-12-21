import { randomUUID } from 'node:crypto'
import { app, dialog, nativeImage, type WebFrameMain, type WebContents } from 'electron'
import { searchTranscript } from '../../shared/transcriptSearch'
import type { AiAction, AiState, TranscribeJobInfo } from '../../shared/types'
import type { IpcDeps } from '../ipc'
import type { Passwords } from '../passwords'
import { toSrt, toText } from '../transcribe/formats'
import { Frames } from './frames'
import { pageCommand } from './page'
import { LocalApi } from './http'

type PageContext = {
  id: number
  origin: string
  wc: WebContents
  account?: number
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
  private fullVault = false
  private vaultRevision = 0
  private tokens?: AiState['tokens']
  private last = ''
  private recent: string[] = []
  private transcripts = new Map<string, PageContext>()
  private detachWindow?: () => void
  private frames?: Frames
  private busy = false
  private suspended = false
  private get browser() {
    return this.deps.browser
  }
  constructor(
    private deps: IpcDeps,
    private passwords: Passwords
  ) {}
  state(): AiState {
    return {
      url: this.api?.url ?? '',
      prompt: this.api?.url ? this.api.prompt : '',
      fullVault: this.fullVault,
      tokens: this.tokens,
      last: this.last,
      recent: this.recent,
      oneTimeTab: [...this.contexts.values()].find((g) => g.account != null)?.id ?? null
    }
  }
  private publish() {
    this.browser.send('ai', this.state())
  }
  private remove(id: number) {
    const g = this.contexts.get(id)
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
    this.detachWindow?.()
    this.detachWindow = undefined
    this.api?.close()
    this.api = undefined
    this.fullVault = false
    this.vaultRevision++
    this.tokens = undefined
    this.last = ''
    this.recent = []
    for (const id of this.contexts.keys()) this.remove(id)
    this.publish()
  }
  accountRemoved(id: number) {
    this.vaultRevision++
    for (const g of this.contexts.values()) if (g.account === id) g.account = undefined
    this.publish()
  }
  resetVault() {
    this.fullVault = false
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
      if (site(url) !== origin) return revoke()
      const g = this.contexts.get(id)
      if (g) {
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
    if (!this.api?.url || !tab || tab.incognito || !origin || !this.deps.settings.get().passwordManagerEnabled)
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
    else if (action === 'start') {
      if (this.starting || this.api) throw Error('服务正在运行')
      this.starting = true
      const api: LocalApi = new LocalApi((name, args) => {
        if (this.api !== api) throw Error('会话已结束')
        return this.run(name, args)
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
      } catch {
        api.close()
        if (this.api === api) this.stop()
        throw Error('启动失败，请确认当前页面及本机端口')
      } finally {
        this.starting = false
      }
    } else if (this.api?.url) {
      if (action === 'resetVault') this.resetVault()
      if (action === 'fullVault') {
        if (!this.deps.settings.get().passwordManagerEnabled) throw Error('请先开启密码管理')
        this.resetVault()
        this.fullVault = true
      }
      if (action === 'vault') {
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
        this.check(g)
        this.resetVault()
        g.account = value
      }
    }
    this.publish()
    return this.state()
  }
  private check(g: PageContext) {
    const tab = this.browser.activeTab
    if (
      !this.api?.url ||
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
    if (op === 'video_frame' && !value.jpeg) {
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
    const zoom = g.wc.getZoomFactor()
    if (video && !(await this.execute(g, 'safe_view', {}))) throw Error('登录页禁止截屏')
    const image = await g.wc.capturePage(
      video
        ? {
            x: Math.max(0, Math.round(region.x * zoom)),
            y: Math.max(0, Math.round(region.y * zoom)),
            width: Math.round(region.width * zoom),
            height: Math.round(region.height * zoom)
          }
        : undefined
    )
    this.check(g)
    if (image.isEmpty() || g.wc.getURL() !== page) throw Error('无法获取当前画面')
    return {
      time: region.time,
      viewport: video ? undefined : region,
      image: image.getSize().width > args.width ? image.resize({ width: args.width }) : image
    }
  }
  private async run(name: string, a: Record<string, any>) {
    if (this.busy) throw Error('请等待上次调用完成')
    this.busy = true
    try {
      this.last = name
      this.recent = [
        new Date().toLocaleTimeString('zh-CN') + ' · ' + name + (a.tab ? ' · #' + a.tab : ''),
        ...this.recent
      ].slice(0, 20)
      this.publish()
      return await this.operation(name, a)
    } finally {
      this.busy = false
    }
  }
  private async waitReady(id: number, timeout: number) {
    const start = Date.now()
    while (this.api?.url && Date.now() - start < timeout) {
      const tab = this.browser.ordinaryTab(id)
      if (!tab || this.browser.activeTab !== tab) return false
      const origin = site(tab.wc.getURL())
      if (origin && origin === tab.wc.mainFrame.origin && !tab.wc.isLoadingMainFrame()) return true
      await delay(50)
    }
    return false
  }
  private async operation(name: string, a: Record<string, any>): Promise<any> {
    const { transcribe, downloads, registry } = this.deps
    if (name === 'app_status')
      return {
        version: app.getVersion(),
        actions: true,
        downloads: true,
        vault: this.fullVault ? 'full' : this.state().oneTimeTab ? 'once' : 'off'
      }
    if (name === 'model_list') {
      const state = transcribe.state()
      return state.models.map(({ id, label, ready }) => ({
        id,
        label,
        ready,
        selected: id === state.selectedModel
      }))
    }
    const tabs = this.browser.tabsState().tabs.filter((t) => !t.incognito)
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
      const dest = new URL(a.path, target && site(target.url) ? target.url : undefined)
      if (!site(dest.href)) throw Error('只允许打开普通网页')
      return { id: this.browser.newTab(dest.href).id }
    }
    if (!target) throw Error('标签页不可用')
    if (name === 'browser_switch' || name === 'browser_close') {
      if (this.suspended) throw Error('正在截帧')
      if (name === 'browser_switch') this.browser.activateTab(target.id)
      else this.browser.closeTab(target.id)
      return { ok: true }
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
    const execute = (op: string, args = a) => this.execute(g, op, args)
    if (name === 'browser_wait') {
      for (let i = 0; i < 40; i++) {
        const r = await execute('page_find', { query: a.text, offset: 0, limit: 1 })
        if (r.at >= 0) return { found: true }
        await delay(250)
      }
      return { found: false }
    }
    if (name === 'browser_screenshot') {
      const { image, viewport } = await this.capture(g, a, false)
      return { viewport, jpeg: image.toJPEG(84).toString('base64') }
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
    if (name.startsWith('page_')) return execute(name)
    if (['video_play', 'video_pause', 'video_speed', 'video_seek', 'video_subtitles'].includes(name)) {
      if (this.suspended) throw Error('正在截帧')
      return this.playerOp(g, name, a)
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
      const previous = transcribe.state().jobs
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
      if (!this.fullVault && !g.account) throw Error('请先单独授权密码箱')
      const choices = await this.accounts()
      check()
      if (this.vaultRevision !== revision) throw Error('授权已变化')
      return choices
        .filter((c) => this.fullVault || c.id === g.account)
        .map(({ description }, account_index) => ({ account_index, description }))
    }
    if (name === 'vault_fill') {
      const revision = this.vaultRevision
      const id = this.fullVault ? this.passwords.matchingAccount(a.account_index) : g.account
      if (!id || !(await execute('vault_ready'))) throw Error('密码箱未授权或没有匹配当前网站的账号')
      check()
      await this.passwords.fillAuthorized(id, () => {
        check()
        return revision === this.vaultRevision && (this.fullVault || g.account === id)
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
      const { time, image } = await this.capture(g, a, true)
      return { time, jpeg: image.toJPEG(84).toString('base64') }
    }
    if (name === 'video_frames') {
      const binding = (await this.players(g))[a.index]
      const player = binding?.player
      check()
      if (!player || player.protected) throw Error('此视频不可截帧')
      const job = new Frames(g.id, url, a, player.duration)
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
          this.suspended = false
        })
      return job.info()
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
        .tabs.filter((t) => !t.incognito && !ids.has(t.id))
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
