/**
 * 应用内冒烟测试：用 `electron . --smoke` 启动。依赖 tests/run-smoke.mjs 准备的本地测试站点，
 * 通过真实界面、真实网络请求逐项验证，并把截图与报告写入 VD_SMOKE_OUT。
 */
import { app, BrowserWindow, desktopCapturer, screen, webContents } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { DownloadOptions, DownloadTask, TranscribeJob, TranscribeStatus, VideoItem } from '../shared/types'
import type { Browser } from './browser'
import { TEMP_DIR_NAME, type DownloadManager } from './downloads/manager'
import type { HttpService } from './http'
import type { SettingsStore } from './settings'
import { toText } from './transcribe/formats'
import { ModelStore } from './transcribe/models'
import { TranscribeManager } from './transcribe/manager'
import type { VideoEntry, VideoRegistry } from './videoRegistry'

export interface SmokeContext {
  browser: Browser
  registry: VideoRegistry
  downloads: DownloadManager
  http: HttpService
  settings: SettingsStore
  transcribe: TranscribeManager
}

interface Check {
  name: string
  /** skip：这台机器上不具备这一步的前提（比如没有语音合成），没有执行 */
  status: 'pass' | 'fail' | 'skip'
  detail?: string
  error?: string
  ms: number
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function sha256File(path: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(path)).digest('hex')
}

  const basename = (path: string): string => path.split(/[\\/]/).pop() ?? path
  const readdirSafe = async (dir: string): Promise<string> => (await fs.readdir(dir, { recursive: true }).catch(() => [])).slice(0, 10).join(', ')
const FINISHED: DownloadTask['status'][] = ['completed', 'error', 'cancelled']
const isFinished = (task: DownloadTask): boolean => FINISHED.includes(task.status)

/** 去掉 probe 可能返回的「假值」分支，调用方拿到的就是真值本身。 */
type Truthy<T> = T extends false | null | undefined | '' | 0 ? never : T

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`缺少环境变量 ${name}`)
  return value
}

export async function runSmoke(ctx: SmokeContext): Promise<void> {
  const { browser, registry, downloads, http, settings } = ctx
  const A = env('VD_SMOKE_A')
  const B = env('VD_SMOKE_B')
  const outDir = env('VD_SMOKE_OUT')
  const downloadDir = env('VD_SMOKE_DOWNLOADS')

  const checks: Check[] = []
  // VD_SMOKE_ONLY="直链,缩略图"：只跑名称里含这些关键字的步骤，用来针对单个问题反复验证。
  const only = (process.env.VD_SMOKE_ONLY ?? '').split(',').map((key) => key.trim()).filter(Boolean)

  /**
   * 执行一个测试步骤；失败不中断，后续步骤继续。
   * skip 不为空表示这台机器不具备前提，记为跳过。
   */
  async function step(
    name: string,
    fn: () => Promise<string | void>,
    timeoutMs = 45000,
    skip: string | null = null
  ): Promise<void> {
    if (only.length && !only.some((key) => name.includes(key))) return
    const started = Date.now()
    if (skip) {
      checks.push({ name, status: 'skip', detail: skip, ms: 0 })
      process.stdout.write(`• ${name} … 跳过 — ${skip}\n`)
      return
    }
    process.stdout.write(`• ${name} … `)
    let timer: NodeJS.Timeout | null = null
    try {
      const detail = await Promise.race([
        fn(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`步骤超时（${timeoutMs}ms）`)), timeoutMs)
        })
      ])
      checks.push({ name, status: 'pass', detail: detail ?? undefined, ms: Date.now() - started })
      process.stdout.write(`通过${detail ? ` — ${detail}` : ''}\n`)
    } catch (err) {
      checks.push({ name, status: 'fail', error: describe(err), ms: Date.now() - started })
      process.stdout.write(`失败 — ${describe(err)}\n`)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * 轮询直到 probe 返回真值；probe 抛错按「尚未就绪」处理。
   * 超时时把 detail() 的结果写进错误信息，留下现场数据。
   */
  async function waitFor<T>(
    probe: () => T | Promise<T>,
    timeoutMs: number,
    what: string,
    detail?: () => string | Promise<string>
  ): Promise<Truthy<T>> {
    const until = Date.now() + timeoutMs
    for (;;) {
      let value: unknown
      try {
        value = await probe()
      } catch {
        value = undefined
      }
      if (value) return value as Truthy<T>
      if (Date.now() > until) {
        let seen = ''
        try {
          seen = detail ? `；观测到：${await detail()}` : ''
        } catch {
          seen = ''
        }
        throw new Error(`等待超时（${timeoutMs}ms）：${what}${seen}`)
      }
      await sleep(100)
    }
  }

  const json = async (url: string): Promise<any> => JSON.parse((await http.get(url)).buffer.toString('utf8'))
  const expected: Record<string, { sha256: string; size: number }> = await json(`${A}/__expected`)

  const active = () => browser.activeTab
  const activeWc = () => active()?.wc
  const wcId = () => activeWc()?.id ?? null
  const items = (): VideoItem[] => registry.list(wcId())
  const entry = (id: string): VideoEntry | undefined => registry.get(wcId(), id)
  const state = () => browser.debugState().find((tab) => tab.id === active()!.id)!
  const viewWidth = () => active()!.view.getBounds().width

  const cardOf = (id: string): string => `.videos-view .card[data-id="${id}"]`

  /** 条目的关键字段压成一行，用在断言失败的信息里。 */
  const brief = (list: VideoItem[]): string =>
    list.length
      ? list
          .map(
            (item) =>
              `${item.name}［${item.kind}/${item.ext} ${item.width ?? '?'}×${item.height ?? '?'} ${item.size ?? '?'}B ${item.duration ?? '?'}s${item.thumb ? ' 有缩略图' : ''}］`
          )
          .join(' ')
      : '（没有条目）'

  interface ThumbStat {
    id: string
    name: string
    loaded: boolean
    width: number
    mean: number
    spread: number
    /** 卡片里有没有 <img>、图片地址的开头与长度，用来区分「没有图」和「有图但没画出来」 */
    hasImg: boolean
    complete: boolean
    srcHead: string
    srcLength: number
  }

  /**
   * 界面上每张卡片实际显示的缩略图：图片是否解码完成，以及像素的平均值和起伏。
   * 纯黑 / 纯色的图起伏接近 0，可以据此判断显示出来的是不是一张有内容的图。
   */
  const thumbStats = (): Promise<ThumbStat[]> =>
    ui(`(function () {
      return Array.from(document.querySelectorAll('.videos-view .card')).map(function (card) {
        var img = card.querySelector('.thumb img')
        var out = {
          id: card.dataset.id,
          name: (card.querySelector('.name') || {}).textContent || '',
          loaded: false,
          width: 0,
          mean: 0,
          spread: 0,
          hasImg: !!img,
          complete: !!(img && img.complete),
          srcHead: img ? img.getAttribute('src').slice(0, 40) : '',
          srcLength: img ? img.getAttribute('src').length : 0
        }
        if (!img || !img.complete || !img.naturalWidth) return out
        out.loaded = true
        out.width = img.naturalWidth
        var canvas = document.createElement('canvas')
        canvas.width = 32
        canvas.height = 18
        var context = canvas.getContext('2d')
        context.drawImage(img, 0, 0, 32, 18)
        var data = context.getImageData(0, 0, 32, 18).data
        var sum = 0
        var sumSq = 0
        for (var i = 0; i < data.length; i += 4) {
          sum += data[i] + data[i + 1] + data[i + 2]
          sumSq += data[i] * data[i] + data[i + 1] * data[i + 1] + data[i + 2] * data[i + 2]
        }
        var count = data.length / 4 * 3
        out.mean = sum / count
        out.spread = Math.sqrt(Math.max(0, sumSq / count - out.mean * out.mean))
        return out
      })
    })()`)
  const describeThumbs = async (): Promise<string> =>
    (await thumbStats())
      .map((stat) =>
        stat.loaded
          ? `${stat.name} 已显示 ${stat.width}px 均值${Math.round(stat.mean)} 起伏${Math.round(stat.spread)}`
          : `${stat.name} 未显示（${stat.hasImg ? `有 <img>，complete=${stat.complete}，地址 ${stat.srcHead}… 共 ${stat.srcLength} 字` : '没有 <img>'}）`
      )
      .join('；') || '（没有卡片）'

  /** 图标字体没加载、或用了样式表里不存在的图标类名时，界面上会出现空白或方框；这里直接从界面核对。 */
  async function assertUiHealthy(where: string): Promise<void> {
    const health = await ui(`document.fonts.ready.then(function () {
      var fonts = Array.from(document.fonts).filter(function (font) { return /Font Awesome/i.test(font.family) })
      var icons = Array.from(document.querySelectorAll('i[class*="fa-"]'))
      var missing = []
      icons.forEach(function (el) {
        var content = getComputedStyle(el, '::before').content
        if (!content || content === 'none' || content === 'normal' || content === '""') missing.push(el.className)
      })
      var broken = fonts.filter(function (font) { return font.status === 'error' }).map(function (font) { return font.family })
      return { fonts: fonts.length, broken: broken, icons: icons.length, missing: missing }
    })`)
    assert(health.fonts > 0 && health.broken.length === 0, `${where}：图标字体异常 ${JSON.stringify(health)}`)
    assert(health.icons > 0, `${where}：界面上应该有图标`)
    assert(health.missing.length === 0, `${where}：这些图标没有字形（类名不存在于样式表）${health.missing.slice(0, 6).join('，')}`)
  }

  /** 让界面层用一个独立的 <img> 加载这个地址，报告解码结果（区分内容安全策略拦截与图片本身有问题）。 */
  const decodeInUi = (src: string): Promise<string> =>
    ui(`new Promise(function (resolve) {
      var img = new Image()
      var done = false
      var finish = function (result) { if (!done) { done = true; resolve(result) } }
      document.addEventListener('securitypolicyviolation', function (event) {
        finish('被内容安全策略拦截：' + event.violatedDirective + ' → ' + event.blockedURI)
      }, { once: true })
      img.onload = function () { finish('加载成功 ' + img.naturalWidth + '×' + img.naturalHeight) }
      img.onerror = function () { setTimeout(function () { finish('加载失败，不是内容安全策略拦截') }, 200) }
      img.src = ${JSON.stringify(src)}
    })`)

  /** 把缩略图存成文件，方便出问题时直接打开看。 */
  async function saveThumb(item: VideoItem): Promise<string> {
    const thumb = item.thumb ?? ''
    const comma = thumb.indexOf(',')
    if (!thumb.startsWith('data:image/') || comma < 0) return `不是 data URL（开头：${thumb.slice(0, 30)}）`
    const ext = /image\/(\w+)/.exec(thumb.slice(0, comma))?.[1] ?? 'img'
    const file = join(outDir, 'thumbs', `${item.name.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`)
    await fs.mkdir(dirname(file), { recursive: true })
    await fs.writeFile(file, Buffer.from(thumb.slice(comma + 1), 'base64'))
    return file
  }

  /** 在当前标签页打开地址，等页面加载完并稍作停顿。 */
  async function open(url: string, settleMs = 800): Promise<void> {
    const wc = activeWc()
    if (!wc) throw new Error('没有活动标签页')
    const stopped = new Promise<void>((resolve) => wc.once('did-stop-loading', resolve))
    browser.navigate(url)
    await Promise.race([stopped, sleep(20000)])
    await sleep(settleMs)
  }

  /** 截取应用窗口所在屏幕区域（页面内容是原生视图，只能从桌面截图）。 */
  async function screenshot(name: string): Promise<void> {
    const win = browser.window
    if (!win) return
    const bounds = win.getBounds()
    const display = screen.getDisplayMatching(bounds)
    const scale = display.scaleFactor
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.ceil(display.size.width * scale), height: Math.ceil(display.size.height * scale) }
    })
    const source = sources.find((item) => item.display_id === String(display.id)) ?? sources[0]
    if (!source) return
    const full = source.thumbnail
    const size = full.getSize()
    const left = Math.max(0, Math.round((bounds.x - display.bounds.x) * (size.width / display.size.width)))
    const top = Math.max(0, Math.round((bounds.y - display.bounds.y) * (size.height / display.size.height)))
    const width = Math.min(size.width - left, Math.round(bounds.width * (size.width / display.size.width)))
    const height = Math.min(size.height - top, Math.round(bounds.height * (size.height / display.size.height)))
    await fs.writeFile(join(outDir, name), full.crop({ x: left, y: top, width, height }).toPNG())
    // 每张截图都顺手核对一遍界面层的图标：先存图再检查，出问题时截图已经留在磁盘上。
    await assertUiHealthy(name)
  }

  const ui = (code: string): Promise<any> => {
    const wc = browser.window?.webContents
    if (!wc) return Promise.reject(new Error('界面尚未就绪'))
    return wc.executeJavaScript(code, true)
  }
  const click = (selector: string): Promise<any> =>
    ui(`(function () {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) throw new Error('找不到元素 ' + ${JSON.stringify(selector)})
      el.click()
      return true
    })()`)
  const type = (selector: string, value: string): Promise<any> =>
    ui(`(function () {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) throw new Error('找不到元素 ' + ${JSON.stringify(selector)})
      el.value = ${JSON.stringify(value)}
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
  const press = (selector: string, key: string): Promise<any> =>
    ui(`(function () {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) throw new Error('找不到元素 ' + ${JSON.stringify(selector)})
      el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))
      return true
    })()`)
  const text = (selector: string): Promise<string> =>
    ui(`((document.querySelector(${JSON.stringify(selector)}) || { textContent: '' }).textContent || '').trim()`)
  const has = (selector: string): Promise<boolean> => ui(`!!document.querySelector(${JSON.stringify(selector)})`)

  async function waitTask(id: number, statuses: DownloadTask['status'][], timeoutMs = 60000): Promise<DownloadTask> {
    return waitFor(
      () => downloads.list().find((task) => task.id === id && statuses.includes(task.status)),
      timeoutMs,
      `下载任务 #${id} 进入 ${statuses.join('/')}`
    )
  }

  /** 下载一个已识别的条目并等待结束。 */
  async function download(item: VideoItem, options: DownloadOptions = {}, timeoutMs = 60000): Promise<DownloadTask> {
    const target = entry(item.id)
    if (!target) throw new Error(`条目不存在：${item.url}`)
    const task = downloads.add(registry.toItem(target), active()?.url ?? '', options)
    return waitTask(task.id, FINISHED, timeoutMs)
  }

  /** 把一个地址登记进当前页面再下载，用于页面上没有对应元素的流。 */
  async function downloadUrl(url: string, options: DownloadOptions = {}, timeoutMs = 60000): Promise<DownloadTask> {
    const id = wcId()
    const target = id == null ? undefined : registry.adopt(id, url)
    if (!target) throw new Error(`无法登记 ${url}`)
    await waitFor(() => !target.probing, 20000, `${url} 解析完成`)
    if (target.drm) throw new Error(`${url} 被判定为 DRM`)
    const task = downloads.add(registry.toItem(target), active()?.url ?? '', options)
    return waitTask(task.id, FINISHED, timeoutMs)
  }

  /** 校验任务只有一个产物，文件名匹配、大小与 sha256 都与期望一致。 */
  async function expectFile(task: DownloadTask, expectedKey: string, label: string, namePattern: RegExp): Promise<string> {
    assert(task.status === 'completed', `${label}：任务状态为 ${task.status}（${task.error ?? ''}）`)
    assert(task.files.length === 1, `${label}：应只有 1 个文件，实际 ${task.files.length}`)
    const file = task.files[0]
    assert(isAbsolute(file) && dirname(file) === downloadDir, `${label}：文件应保存在下载目录里，实际 ${file}`)
    assert(namePattern.test(basename(file)), `${label}：文件名不符 ${basename(file)}`)
    assert(existsSync(file), `${label}：文件不存在 ${file}`)
    const stat = await fs.stat(file)
    assert(stat.size === expected[expectedKey].size, `${label}：大小 ${stat.size}，应为 ${expected[expectedKey].size}`)
    assert((await sha256File(file)) === expected[expectedKey].sha256, `${label}：内容校验不一致`)
    return file
  }

  const tempRoot = join(downloadDir, TEMP_DIR_NAME)

  /* ---------------------------------- 启动 ---------------------------------- */

  // 不设置下载文件夹，而是把系统的「下载」目录指到测试目录：
  // 要验证的正是「用户从没设置过」时走的那条路（设置留空 → 系统「下载」文件夹）。
  app.setPath('downloads', downloadDir)
  settings.update({ ffmpegPath: '', maxConcurrent: 3, segmentConcurrency: 6, sidebarOpen: true, activeView: 'videos' })
  const win = browser.window
  if (!win) throw new Error('主窗口没有创建')
  // 界面层的警告和报错（内容安全策略拦截、资源加载失败、Vue 警告）往往直接说明问题所在，回显出来。
  win.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error') {
      process.stdout.write(`  [界面] ${event.message}（${event.sourceId.split('/').pop()}:${event.lineNumber}）\n`)
    }
  })
  win.maximize()
  if (win.webContents.isLoading()) {
    await new Promise<void>((resolve) => win.webContents.once('did-finish-load', resolve))
  }

  let directItems: VideoItem[] = []
  const byFile = (list: VideoItem[], file: string): VideoItem | undefined => list.find((item) => item.url.includes(`/media/${file}`))

  await step('启动：界面加载、新标签页、页面视图就位', async () => {
    await waitFor(() => activeWc() && !activeWc()!.isLoading(), 15000, '新标签页加载')
    await waitFor(() => active()!.view.getBounds().width > 100 && active()!.view.getBounds().height > 100, 8000, '页面视图 bounds')
    await waitFor(async () => (await has('.omnibox-input')) && (await has('.activity-bar')), 8000, '界面元素')
    await waitFor(() => has('.videos-view .empty'), 8000, '侧边栏显示空状态')
    const tabs = browser.tabsState()
    assert(tabs.tabs.length === 1 && tabs.tabs[0].isHome, `标签页数量 ${tabs.tabs.length}`)
    // 下载文件夹保持「没有设置过」：设置里是空的，实际使用的应是系统「下载」目录（测试里指向测试目录）。
    assert(
      settings.get().downloadDir === '' && settings.downloadDir === downloadDir,
      `未设置时实际下载目录应为 ${downloadDir}，实际「${settings.downloadDir}」（设置值「${settings.get().downloadDir}」）`
    )
    const bounds = active()!.view.getBounds()
    const splitLayout = () => ui(`(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect()
      const sidebar = box('.sidebar'), rail = box('.activity-bar'), slot = box('.view-slot')
      return sidebar.top === 0 && rail.top === 0 && sidebar.bottom === innerHeight &&
        rail.bottom === innerHeight && slot.width >= 330 &&
        ['.tab-strip', '.toolbar', '.status-bar'].every(s => Math.abs(box(s).right - slot.right) < 1) &&
        box('.viewport-menu').right <= slot.right && slot.right <= sidebar.left
    })()`)
    assert(await splitLayout(), '浏览工具与网页左侧对齐，侧栏占满高度')
    await ui("document.querySelector('.app').style.width='720px';document.querySelector('.sidebar').style.width='900px'")
    assert(await splitLayout(), '窄窗口下保留浏览区和完整侧栏')
    await ui("document.querySelector('.app').style.width='';document.querySelector('.sidebar').style.width=" + settings.get().sidebarWidth + " + 'px'")
    await waitFor(() => active()!.view.getBounds().width === bounds.width, 3000, '还原浏览区域')
    await screenshot('01-newtab.png')
    return `视图 ${Math.round(bounds.width)}×${Math.round(bounds.height)}`
  })

  if (!app.isPackaged && process.env.VD_AI_FIXTURE === '1' && /^http:\/\/127\.0\.0\.1:\d+$/.test(A) &&
      app.getPath('userData') === join(outDir, 'userdata')) {
    await step('AI 控制：本机客户端与授权边界', async () => {
      const wc=activeWc()!
      await open(A + '/fixtures/ai.html')
      const storage=await wc.executeJavaScript(`(async()=>{
        const db=await new Promise((ok,no)=>{
          const req=indexedDB.open('ai-fixture',1)
          req.onupgradeneeded=()=>req.result.createObjectStore('demo')
          req.onsuccess=()=>ok(req.result)
          req.onerror=()=>no(req.error)
        })
        const tx=db.transaction('demo','readwrite'), store=tx.objectStore('demo')
        const result=await new Promise(ok=>{
          const req=store.get('example')
          req.onsuccess=()=>{store.put('kept','example');ok(req.result)}
        })
        await new Promise(ok=>tx.oncomplete=ok)
        db.close()
        const state={db:result==='kept',cookie:document.cookie.includes('ai-fixture=yes'),session:!!sessionStorage.getItem('fixture')}
        document.cookie='ai-fixture=yes; Max-Age=600; Path=/; SameSite=Strict'
        sessionStorage.setItem('fixture','tab')
        return state
      })()`)
      await wc.session.cookies.flushStore()
      wc.session.flushStorageData()
      const state=()=>ui("window.api.invoke('ai.state')")
      assert(!(await state()).url,'AI 启动时必须关闭')
      const confirmPermission=async (allow:boolean)=>{
        const modal=()=>BrowserWindow.getAllWindows().find(w=>w.isModal() && w.isVisible())
        await waitFor(()=>!!modal(),3000,'权限确认窗口')
        await modal()!.webContents.executeJavaScript("document.querySelector('#"+(allow?'yes':'no')+"').click()").catch(()=>{})
        await sleep(120)
      }
      const entries=()=>ui("document.querySelectorAll('.vault-manager .vault-entry').length")
      if(process.env.VD_AI_REOPEN){
        assert(storage.db&&storage.cookie&&!storage.session,'持久化和标签会话边界')
        browser.send('show-view','ai')
        const afterDelete=process.env.VD_AI_REOPEN==='2'
        await waitFor(async()=>await entries()===(afterDelete?2:3),5000,'重启后显示已保存的条目')
        assert(settings.enabled('video') === afterDelete, '原生拓展开关跨重启保存')
        if (!afterDelete) await ui("window.api.invoke('extensions.set','video',true)")
        assert((await state()).historyAllowed === !afterDelete, '浏览记录授权和撤销跨重启保存')
        assert((await state()).extensionsAllowed === !afterDelete, '模型授权和撤销跨重启保存')
        if (!afterDelete) {
          await click('[data-permission=extensions] [data-mode=off]')
          await waitFor(async () => !(await state()).extensionsAllowed, 3000, '离线撤销模型授权')
          await click('[data-permission=history] [data-mode=off]')
          await waitFor(async () => !(await state()).historyAllowed, 3000, '离线撤销浏览记录授权')
          assert((await state()).fullVault, '服务关闭时的完全授权跨重启保存')
          await click('[data-permission=vault] [data-mode=off]')
          await waitFor(async () => !(await state()).fullVault, 3000, '服务关闭时撤销')
        } else assert(!(await state()).fullVault, '撤销跨重启保存')
        const hasWildcard=()=>ui("Array.from(document.querySelectorAll('.vault-entry')).some(el=>el.textContent.includes('wild-user'))")
        if(afterDelete){
          assert(!(await hasWildcard()),'已删除的条目重启后不再出现')
          return '再次重启后删除仍有效，其他密码保留'
        }
        assert(await hasWildcard(),'重启后新建密码仍在')
        assert(!(await text('.vault-manager')).includes('wild-secret'),'不能显示明文密码')
        await click('.vault-manager .remove-login')
        await click('.vault-manager .cancel-forget')
        assert(await entries()===3,'取消不应删除')
        await click('.vault-manager .remove-login')
        await click('.vault-manager .forget')
        await waitFor(async()=>await entries()===2 && !(await hasWildcard()),5000,'删除密码立即更新')
        browser.send('show-view','settings')
        await waitFor(async()=>await has('.settings-view') && await entries()===2,5000,'设置与 AI 列表同步')
        return '重启后 Cookie、IndexedDB 和密码保留，取消及确认删除生效，两个入口一致'
      }
      browser.send('show-view','ai')
      await waitFor(()=>has('.ai-view .toggle'),5000,'AI 控制页')
      await click('.ai-view .toggle')
      try{
        await waitFor(async()=>!!(await state()).url,6000,'本地接口启动')
        const ai=await state()
        assert(!ai.fullVault,'默认不授权密码箱')
        const file=(await fs.readdir(app.getPath('userData'))).find(n=>/^ai-[a-f0-9]+\.token$/.test(n))!
        const secret=await fs.readFile(join(app.getPath('userData'),file),'utf8')
        assert(!ai.prompt.includes(file)&&!ai.prompt.includes(secret),'提示词不得含令牌')
        assert(!ai.url.endsWith(':17890')&&ai.prompt.includes(ai.url+'，支持 MCP 和 HTTP API。'),'冲突时端口与提示词同步')
        assert((await text('.ai-view .prompt'))===ai.prompt && (await text('.ai-view details .line code'))===ai.url+'/mcp','界面与 MCP 地址一致')
        await ui("Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async value=>{window.testCopy=value}})")
        await click('.copy-prompt')
        assert(await ui('window.testCopy')===ai.prompt,'复制使用最新提示词')
        await ui("delete navigator.clipboard.writeText;delete window.testCopy")
        const request=(name:string,args:object)=>fetch(ai.url+'/api/v1/tools/'+name,{method:'POST',
          headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(args)})
        const tab=browser.activeTab!.id
        const tiny = {id:'whisper-tiny'}
        const entry = 'extension_video'
        const catalogNames = async (): Promise<string[]> => {
          const res = await fetch(ai.url+'/api/v1/tools?compact=1',{headers:{Authorization:'Bearer '+secret}})
          return (await res.json() as {name:string}[]).map(t => t.name)
        }
        await click('.activity-bar .entry:nth-child(2)[aria-label="拓展"]')
        await waitFor(() => has('.extension-settings'),3000,'拓展列表')
        await click('.extension-settings')
        await waitFor(() => has('.settings-view .path'),3000,'视频理解设置')
        assert(await ui("document.querySelectorAll('[data-model]').length === 6"),'内置六款模型')
        await click('.settings-view .view-header .text-btn')
        await click('[data-extension="video"] [role=switch]')
        await waitFor(async () => !settings.enabled('video') && !(await has('.activity-bar .fa-photo-film')),3000,'注销视频面板')
        assert(await ui("document.querySelectorAll('.activity-bar .entry[aria-label]').length >= 3 && !document.querySelector('.activity-bar .fa-download,.activity-bar .fa-closed-captioning,.status-bar .fa-photo-film')"),'三个面板和底栏均注销')
        const names = await catalogNames()
        assert(names.includes(entry) && !names.some(n => /^(video_|download_|model_|transcript_|task_|cache_clear)/.test(n)),'仅保留主入口')
        assert((await request(entry,{})).ok && !(await request(entry,{action:'enable'})).ok,'未授权只读拓展入口')
        assert(!(await request('model_status',tiny)).ok,'缓存的工具调用必须被拒绝')
        assert(await ui("window.api.invoke('videos.list').then(()=>false,()=>true)"),'拒绝旧面板 IPC')
        await click('.activity-bar .entry[aria-label="AI 控制"]')
        await waitFor(() => has('[data-permission=extensions]'),3000,'AI 授权页')
        await click('[data-permission=extensions] [data-mode=allow]')
        await waitFor(async () => (await state()).extensionsAllowed,3000,'授权开启拓展')
        assert((await request(entry,{action:'enable'})).ok && (await catalogNames()).includes('video_list'),'授权后恢复工具')
        await waitFor(() => has('.activity-bar .fa-photo-film'),3000,'恢复侧栏')
        await click('[data-permission=extensions] [data-mode=off]')
        await waitFor(async () => !(await state()).extensionsAllowed,3000,'撤销开启权限')
        assert((await request('model_status',tiny)).ok && !(await request('model_download',tiny)).ok,'默认仅可查看模型')
        await click('[data-permission=extensions] [data-mode=allow]')
        await waitFor(async () => (await state()).extensionsAllowed,3000,'模型授权')
        for (const id of ['whisper-tiny','sensevoice']) {
          assert((await request('model_select',{id})).ok && ctx.transcribe.state().selectedModel === id,'切换模型 '+id)
        }
        await click('[data-permission=extensions] [data-mode=off]')
        await waitFor(async () => !(await state()).extensionsAllowed,3000,'撤销模型授权')
        assert(!(await request('model_select',tiny)).ok,'撤销后禁止切换')
        const setHistory = async (enabled: boolean) => {
          await click('[data-permission=history] [data-mode='+(enabled?'allow':'off')+']')
          if(enabled)await confirmPermission(true)
          await waitFor(async () => (await state()).historyAllowed === enabled, 3000, '浏览记录授权更新')
        }
        const pointer = browser.window!.getChildWindows().find(w => !w.isFocusable())
        assert(pointer, 'AI 指针窗口')
        const insideWorkspace = async () => {
          const shell = browser.window!.getContentBounds()
          const overlay = pointer!.getBounds()
          const edge = await ui("document.querySelector('.view-slot').getBoundingClientRect().right")
          return Math.abs(overlay.x - shell.x) <= 1 && Math.abs(overlay.width - edge) <= 1
        }
        await waitFor(insideWorkspace, 3000, '指针层只覆盖左侧浏览区')
        await ui("document.querySelector('.sidebar').style.width='480px'")
        await waitFor(insideWorkspace, 3000, 'AI 指针层随分隔线移动')
        await ui("document.querySelector('.sidebar').style.width=" + settings.get().sidebarWidth + " + 'px'")
        await waitFor(insideWorkspace, 3000, 'AI 指针层还原')
        const menuState = () => pointer!.webContents.executeJavaScript(`(() => {
          const root = document.getElementById('display-preview')
          return { open: root.classList.contains('open'), items: Array.from(root.querySelectorAll('.selected'), e => e.textContent) }
        })()`)
        const display = await request('browser_viewport', { tab, zoom: 115 })
        assert(display.ok && (await display.json() as {zoom:number}).zoom === 115, '显示设置实际应用')
        const preview = await menuState()
        assert(!preview.open && preview.items.includes('自定义 · 115%'), '三点菜单演示自定义缩放后关闭')
        assert((await request('browser_viewport', { tab, mode: 'window', zoom: 100 })).ok, '重置显示')
        assert((await menuState()).items.includes('恢复默认显示'), '模拟菜单选中恢复默认显示')
        const denied = await request('history_list', {})
        assert(!denied.ok && (await denied.text()).includes('用户未授权'), '浏览记录默认拒绝且提示未授权')
        browser.history.visit(A+'/history-example/one?token=private-test#hidden','历史样例一')
        browser.history.visit(A+'/history-example/two','历史样例二')
        await setHistory(true)
        assert(!(await state()).fullVault, '浏览记录授权不授予密码箱')
        const records = await (await request('history_list',{ query:'历史样例',limit:1 })).json() as any
        assert(records.hasMore && records.items.length===1 && records.items[0].title==='历史样例二','授权后可按标题搜索并分页')
        const historyId = browser.activeTab!.id
        assert(browser.activeTab?.historyPage==='ai' && await has('.browser .history-view') &&
          await has('.sidebar .ai-view') && !(await has('.history-view .remove')), '只读历史页独立于侧栏')
        assert(await ui("document.querySelector('.history-view input').value")==='历史样例','AI 搜索框显示关键词')
        await screenshot('ai-history-page.png')
        const next = await (await request('history_list',{ query:'history-example',offset:1 })).json() as any
        assert(next.items[0].url===A+'/history-example/one' && next.items[0].visitedAt>0,'网址不含查询参数及片段')
        assert(browser.activeTab!.id===historyId, '连续搜索复用内部标签页')
        await request('app_status', {})
        assert(browser.activeTab!.id===tab && !browser.tabsState().tabs.some(t=>t.historyPage), '非历史操作关闭 AI 历史页')
        const manual = browser.openHistory('user')
        browser.activateTab(tab)
        const testVisit=browser.history.visit(A+'/fixtures/empty.html','打开测试记录')
        const result=await request('history_list',{ query:'打开测试记录' })
        assert(result.ok && !(await request('history_open',{ id:next.items[0].id })).ok,'不可打开本页之外的记录')
        const jumped=await request('history_open',{ id:testVisit })
        assert(jumped.ok,'打开已查询的记录')
        const opened=(await jumped.json() as {id:number}).id
        await waitFor(()=>browser.activeTab?.wc.getURL()===A+'/fixtures/empty.html',5000,'记录跳转')
        const ordinary=await (await request('browser_tabs',{})).json() as {id:number}[]
        assert(!ordinary.some(t=>t.id===manual.id) && browser.activeTab?.id===opened &&
          browser.tabsState().tabs.filter(t=>t.historyPage).length===1,'仅关闭 AI 历史页并保留人工标签')
        browser.closeTab(opened)
        browser.closeTab(manual.id)
        browser.activateTab(tab)
        await request('history_list',{query:'历史样例'})
        await setHistory(false)
        assert(browser.activeTab?.id===tab && await has('.sidebar .ai-view'),'撤权关闭临时页且不切换侧栏')
        assert(!(await request('history_list',{})).ok, '撤销后停止读取')
        assert((await request('browser_scroll',{tab,pixels:3})).status===200,'无需另行授权操作')
        assert((await fetch(ai.url+'/api/v1/tools')).status===401,'未认证请求拒绝')
        assert((await fetch(ai.url+'/api/v1/tools',{headers:{Origin:'https://example.org',Authorization:'Bearer '+secret}})).status===403,'拒绝网页请求')
        assert(!(await has('.allow-actions,.ai-view .grant')),'无需单项授权')
        const hidden=browser.newTab(undefined,{incognito:true,active:false})
        const normal=browser.newTab(A+'/fixtures/empty.html',{active:false})
        const list=await (await request('browser_tabs',{})).json() as {id:number}[]
        assert(list.some(t=>t.id===normal.id)&&!list.some(t=>t.id===hidden.id),'自动列出所有普通标签，排除无痕页')
        browser.closeTab(hidden.id)
        browser.closeTab(normal.id)
        await screenshot('ai-control.png')
        await fs.writeFile(join(outDir,'ready.json'),JSON.stringify({url:ai.url,file,tab}))
        await waitFor(()=>existsSync(join(outDir,'complete')),340000,'等待本地客户端验证')
        await open(A + '/fixtures/empty.html')
        await wc.executeJavaScript(`document.body.innerHTML =
          '<section><h2>Control panel</h2><button style="position:absolute;left:20px;top:80px;width:100px;height:50px" aria-label="Diagram"><svg width="80" height="35"><path d="M0 0H80V35H0Z"></path></svg></button>' +
          '<button style="position:absolute;left:160px;top:80px;width:100px;height:50px">Second</button><h3 id="answer">Ready</h3></section>'
          const buttons = document.querySelectorAll('button')
          buttons[0].onclick=()=>{answer.innerText="Passed";buttons[0].setAttribute('aria-pressed','true')}
          buttons[1].onclick=()=>{answer.innerText="Second clicked"}
          buttons[0].onmouseenter=()=>{answer.innerText="First tooltip"}
          buttons[1].onmouseenter=()=>{answer.innerText="Second tooltip"};void 0
        `)
        const inspect = async (op:string,args:object={})=>{
          const res=await request(op,{tab,...args})
          const data=await res.json() as any
          assert(res.ok,op+' '+data.error)
          return data
        }
        const invalid=await (await request('browser_open',{typo:1})).json() as any
        assert(invalid.code==='INVALID_ARGUMENT'&&invalid.unknown.includes('typo'),'参数诊断')
        const hit=await inspect('page_hit_test',{x:70,y:105})
        assert(hit.target.tag==='path' && hit.clickableAncestor.label==='Diagram','SVG 反查')
        const matches=await inspect('page_find',{queries:['Control','Second'],controls:true})
        assert(matches.matches[1].elements.length===1 && matches.snapshot,'文字可定位控件')
        assert(matches.matches.every((m:any)=>m.at>=0),'多词查询')
        const located=await inspect('page_locate',{role:'button',label:'Diagram',within:'Control panel',region:'left'})
        assert(located.elements.length===1,'局部定位')
        const probes=await inspect('mouse_probe',{points:[[70,105],[210,105]],waitMs:150})
        assert(probes[1].addedText.includes('Second tooltip'),'悬停增量')
        const traced=await inspect('mouse_move',{x:205,y:102,record:true})
        assert((await inspect('mouse_replay',{traceId:traced.traceId,durationMs:100})).points>0,'回放轨迹')
        const checkpoint=await inspect('page_checkpoint')
        assert((await inspect('page_checkpoint',checkpoint)).unchanged,'检查点匹配')
        const baseline=await inspect('page_diff')
        const shot=await inspect('browser_screenshot_region',{x:20,y:80,width:100,height:50,scale:2})
        assert(shot.image.width===200 && shot.jpeg.length>50,'局部截图')
        const action=await inspect('mouse_click',{imageId:shot.imageId,x:100,y:50,expect:{contains:['Passed']},
          observe:{diff:true,queries:['Passed'],wait:'text',text:'Passed'}})
        assert(action.ok && action.observed.diff.addedText.includes('Passed'),'操作回读')
        assert(!(await inspect('page_checkpoint',checkpoint)).unchanged,'检查点识别变化')
        const changed=await inspect('page_diff',{from:baseline.stateId})
        assert(changed.changed.some((e:any)=>e.pressed==='true'),'控件差异')
        const diffShot=await inspect('browser_screenshot',{from:shot.imageId})
        assert(diffShot.changed && diffShot.jpeg,'差异截图')
        const sheet=await inspect('browser_screenshot',{regions:[{x:20,y:80,width:100,height:50},{x:160,y:80,width:100,height:50}],grid:true,numbers:true})
        assert(sheet.parts.length===2 && sheet.snapshot,'拼图与编号')
        const seq=await inspect('browser_sequence',{steps:[
          {action:'mouse_click',imageId:sheet.imageId,x:150,y:49,expect:{contains:['Second clicked']}},
          {action:'page_assert',expect:{contains:['never appears']}},
          {action:'mouse_click',x:70,y:105}]})
        assert(!seq.ok && seq.failedStep===1 && await wc.executeJavaScript("answer.innerText==='Second clicked'"),'批量断言失败即停')
        const timeout=await inspect('page_ready',{until:'text',text:'never appears',timeoutMs:150})
        assert(timeout.code==='TIMEOUT'&&!timeout.ready,'等待超时')
        assert((await inspect('page_ready',{until:'network_idle',stableMs:200})).ready,'网络空闲')
        const preflight=await request('browser_sequence',{tab,steps:[{action:'mouse_click',x:70,y:105},{action:'mouse_click',x:70}]})
        assert(!preflight.ok && await wc.executeJavaScript("answer.innerText==='Second clicked'"),'预检失败不执行')
        const readyState=await inspect('page_ready',{until:'visual_stable',stableMs:150})
        assert(readyState.ready,'视觉稳定')
        assert((await (await request('session_stats',{})).json() as any).images>=3,'会话成本')
        console.log('SVG、筛选、悬停、差异、截图回点、断言与序列通过')
        await wc.executeJavaScript(`document.body.innerHTML =
          '<div id="hover" style="cursor:pointer;position:fixed;inset:0 50% 0 0">AI</div>' +
          '<div id="take" style="position:fixed;inset:0 0 0 50%">user</div>';
          window.probe={clicks:0, moves:0, wheels:0, releases:0}
          take.onclick=()=>probe.clicks++
          take.onmousemove=()=>probe.moves++
          take.onwheel=e=>{if(e.deltaY)probe.wheels++}
          window.addEventListener('mouseup',()=>probe.releases++)`)
        const userPoint = {x: Math.floor(browser.activeTab!.view.getBounds().width * .75), y: 70}
        const testHover = () => wc.executeJavaScript("document.getElementById('hover').matches(':hover')")
        const resumeAI = async () => {
          await click('.pause-ai')
          await waitFor(async () => !(await state()).pauseReason, 2500, '重新接管')
        }
        assert((await request('mouse_move', {tab, x:60, y:70})).ok, '移动到悬停目标')
        await waitFor(testHover, 2500, '原生悬停')
        await waitFor(() => pointer!.webContents.executeJavaScript("document.querySelector('#pointer svg').dataset.shape === 'hand'"), 2500, '手型指针')
        wc.sendInputEvent({type:'mouseMove', ...userPoint})
        await sleep(180)
        assert(await testHover() && !(await wc.executeJavaScript('probe.moves')), '用户悬停不穿透')
        for (const type of ['mouseDown','mouseUp'] as const)
          wc.sendInputEvent({ type, ...userPoint, button:'left', clickCount:1 })
        await waitFor(async () => (await state()).pauseReason === 'interrupted' &&
          await wc.executeJavaScript('probe.clicks === 1'), 2500, '首次点击接管且只生效一次')
        await resumeAI()
        wc.sendInputEvent({type:'mouseWheel', ...userPoint, deltaY:-100, deltaX:0, canScroll:true})
        await waitFor(async () => (await state()).pauseReason === 'interrupted' &&
          await wc.executeJavaScript('probe.wheels === 1'), 2500, '首个滚轮接管')
        await resumeAI()
        const overlay = (code: string) => pointer!.webContents.executeJavaScript(code)
        const hint = () => overlay("document.getElementById('key-label').textContent")
        const badge = () => overlay("document.querySelector('#pointer b').textContent")
        await wc.executeJavaScript(`
          window.down = []; window.up = []
          window.addEventListener('keydown', e => down.push([e.key,e.ctrlKey,e.shiftKey]))
          window.addEventListener('keyup', e => up.push(e.key))
          window.addEventListener('mousemove',e=>{ if(e.shiftKey && e.buttons) probe.shiftDrag=true })
        `)
        const chord = await request('keyboard_press', {tab, keys:['Ctrl','Shift','A'], holdMs:130})
        assert(chord.ok && !(await state()).pauseReason,'组合键不打断')
        await waitFor(() => wc.executeJavaScript("down.some(([k,c,s])=>k.toLowerCase()==='a'&&c&&s)&&up.length===3"), 2000, '组合键按下和释放')
        assert(await hint() === 'Ctrl + Shift + A', '组合键浮层')
        assert(await overlay(`(() => {const r=document.getElementById('keyboard').getBoundingClientRect()
          return r.right<=innerWidth && r.bottom<=innerHeight && r.right>innerWidth-18 && r.bottom>innerHeight-18})()`), '失焦键盘右下角')
        assert((await request('keyboard_down',{tab,keys:['Shift'],holdMs:4000})).ok,'持续按住')
        assert((await request('mouse_drag',{tab,x:50,y:50,toX:150,toY:70})).ok, '组合拖动')
        assert(await wc.executeJavaScript('probe.shiftDrag') && await hint()==='Shift', '按住修饰键拖动')
        assert(await badge()==='左键拖动','拖动标签')
        await request('keyboard_up',{tab})
        await request('keyboard_down',{tab, keys:['B'],holdMs:180})
        await waitFor(() => wc.executeJavaScript("up.some(k=>k.toLowerCase()==='b')"), 2000, '定时松开')
        await request('keyboard_down',{tab, keys:['D']})
        assert((await request('mouse_down',{tab,x:60,y:70})).ok, '按住鼠标')
        await click('.pause-ai')
        await waitFor(() => wc.executeJavaScript("probe.releases >= 3 && up.some(k=>k.toLowerCase()==='d')"), 2500, '暂停释放键鼠')
        assert(!(await request('mouse_move',{tab,x:80,y:70})).ok, '暂停禁止鼠标操作')
        await resumeAI()
        await wc.executeJavaScript(`document.body.innerHTML =
          '<input type="range" value="0" id="slider" style="margin:0;position:fixed;left:20px;top:40px;width:300px;height:40px">' +
          '<div style="user-select:text;cursor:text;position:fixed;left:20px;top:120px;font:24px/40px monospace">select text with mouse</div>'`)
        const drag = (y: number) => request('mouse_drag',{tab,x:24,y,toX:262,toY:y,durationMs:350})
        assert((await drag(60)).ok && await wc.executeJavaScript('Number(slider.value)>70'), '原生滑块拖动')
        assert((await drag(140)).ok && await wc.executeJavaScript("getSelection().toString().includes('text')"), '原生拖动选字')
        await waitFor(() => pointer!.webContents.executeJavaScript("document.querySelector('#pointer svg').dataset.shape === 'ibeam'"), 2500, '文本指针')
        for (const [op, options, label] of [
          ['mouse_click', {}, '左击'], ['mouse_click', {button:'right'}, '右击'],
          ['mouse_click', {count:2}, '左双击'], ['mouse_click', {button:'right',count:2}, '右双击'],
          ['mouse_click', {button:'middle'}, '按下滚轮'], ['mouse_click', {holdMs:360}, '左长按'],
          ['mouse_wheel', {deltaY:100}, '向下滚动']
        ] as const) {
          assert((await request(op,{tab,x:80,y:210,...options})).ok, '鼠标操作 ' + label)
          await waitFor(async () => (await badge())===label, 600, '鼠标提示 ' + label)
        }
        await waitFor(async () => (await badge())==='AI', 2000, '恢复默认标记')
        await wc.executeJavaScript(`document.body.innerHTML='<textarea style="position:fixed;bottom:0;right:0;width:120px;height:40px"></textarea>'`)
        const controls = await (await request('page_snapshot',{tab})).json() as any
        const keyTarget = {tab, snapshot:controls.snapshot, element:controls.elements[0].id}
        const longText = '长文本预览'.repeat(35)
        assert((await request('browser_type',{...keyTarget,text:longText})).ok,'注入长文本')
        assert(Array.from(await hint()).length===100 && (await hint()).endsWith('…'),'键盘预览长度')
        assert(await overlay(`(() => {const r=document.getElementById('keyboard').getBoundingClientRect()
          return r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
          document.getElementById('key-label').offsetHeight<=72})()`), '预览最多四行且不越界')
        assert(await wc.executeJavaScript("document.querySelector('textarea').value.length")===longText.length, '完整输入')
        assert((await request('browser_key',{...keyTarget,key:'Enter'})).ok && await hint()==='Enter', '回车浮层')
        await wc.executeJavaScript("document.body.insertAdjacentHTML('afterbegin','<input type=password>')")
        assert((await request('browser_type',{...keyTarget,text:'private-fixture'})).ok &&
          (await hint())==='受保护输入','敏感页面不预览文本')
        await open(A+'/fixtures/login.html')
        assert(!(await request('keyboard_press',{tab,keys:['Enter']})).ok,'登录页键盘保护')
        assert(!(await request('mouse_click', {tab, x:5, y:5})).ok, '登录页禁止原生坐标输入')
        assert(await has('.ai-view .add-password'),'关闭密码管理时仍可手动新增')
        await ui("window.api.invoke('settings.update',{passwordManagerEnabled:true})")
        await ui("window.api.invoke('password.save',"+JSON.stringify(A)+",'sample','fictional-only')")
        await open(A+'/fixtures/login.html?empty')
        await wc.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<a href=\"https://example.org/sso\" onclick=\"event.preventDefault()\">SSO</a>')")
        const snapshot=await (await request('page_snapshot',{tab})).json() as {snapshot:string;elements:{label:string;id:number}[]}
        const sso=snapshot.elements.find(el=>el.label==='SSO')
        assert(sso&&(await request('browser_click',{tab,snapshot:snapshot.snapshot,element:sso.id})).ok,'未填充时可点击登录导航')
        assert((await request('vault_fill',{tab})).status===400,'未授权密码箱应拒绝')
        browser.send('show-view','settings')
        await sleep(200)
        browser.send('show-view','ai')
        await waitFor(()=>has('.ai-view [data-permission=vault] [data-mode=allow]:not(:disabled)'),4000,'密码箱授权开关')
        await click('[data-permission=vault] [data-mode=allow]')
        await confirmPermission(true)
        await waitFor(async()=>(await state()).fullVault,3000,'授权填入密码')
        const fillResult=await request('vault_fill',{tab})
        assert(fillResult.ok,'授权填充请求')
        const nextSubmit=await fillResult.json() as {snapshot:string;submits:number[]}
        assert(nextSubmit.snapshot && nextSubmit.submits.length===1,'填充后取得更新的提交引用')
        await waitFor(()=>wc.executeJavaScript("document.querySelector('#secret').value==='fictional-only'"),3000,'虚构密码填入')
        assert((await request('browser_click',{tab,snapshot:snapshot.snapshot,element:sso.id})).status===400,'填充后旧登录链接失效')
        await click('[data-permission=vault] [data-mode=off]')
        await waitFor(async()=>!(await state()).fullVault,3000,'关闭密码授权')
        await waitFor(()=>has('.ai-view .add-password'),3000,'新增入口')
        await click('.ai-view .add-password')
        await type('.new-password textarea','one.example, two.example')
        await type('.new-password input[autocomplete=off]','fixture-user')
        await type('.new-password input[type=password]','fixture-secret')
        await type('.new-password input[placeholder]','课程测试')
        await click('.new-password .save-password')
        await waitFor(async()=>!(await has('.new-password')),4000,'保存多域名记录')
        const saved=await ui("window.api.invoke('password.list')")
        assert(saved.some((r:{origin:string})=>r.origin==='one.example、two.example'),'多域名保存')
        await click('.ai-view .add-password')
        await type('.new-password input[autocomplete=off]','wild-user')
        await type('.new-password input[type=password]','wild-secret')
        await type('.new-password input[placeholder]','通用测试')
        assert(await has('.new-password .save-password:disabled'),'任意域名需确认')
        await click('.new-password input[type=checkbox]')
        await click('.new-password .save-password')
        await waitFor(async()=>!(await has('.new-password')),4000,'保存任意域名记录')
        await waitFor(async()=>await entries()===3,4000,'新增后 AI 密码列表即时显示')
        await click('[data-permission=vault] [data-mode=allow]')
        assert(!(await state()).fullVault,'确认风险前不开启')
        await confirmPermission(false)
        await click('[data-permission=vault] [data-mode=allow]')
        await confirmPermission(true)
        await waitFor(async()=>(await state()).fullVault,3000,'完全授权')
        for(let i=0;i<2;i++){
          await open(A+'/fixtures/login.html?attempt='+i)
          const choices=await (await request('vault_options',{tab})).json() as {description:string;account_index:number}[]
          const record=choices.find(c=>c.description==='通用测试')
          assert(record && choices.length===2 && choices.every(c=>Object.keys(c).sort().join(',')==='account_index,description'),'只返回匹配描述及序号')
          const fill=await request('vault_fill',{tab,account_index:record!.account_index})
          assert(fill.ok&&!/wild-secret|wild-user/.test(await fill.text()),'填充时不返回凭据')
          await waitFor(()=>wc.executeJavaScript("document.querySelector('#secret').value==='wild-secret'"),3000,'全授权连续填充')
          assert(!(await request('browser_screenshot',{tab})).ok,'填充后不允许截取表单')
        }
        await click('[data-permission=vault] [data-mode=off]')
        await waitFor(async()=>!(await state()).fullVault,3000,'撤销完全授权')
        assert(!(await request('vault_options',{tab})).ok,'撤销后不可查看描述')
        await open(B+'/media/sample.mp4')
        assert((await request('page_text',{tab})).ok,'跨站后无需重新授权')
        assert(!(await request('vault_fill',{tab})).ok,'未授权密码箱仍不可调用')
        await setHistory(true)
        const status = async () => (await (await request('app_status', {})).json()) as any
        const interrupt = () => {
          const wc = browser.activeTab!.wc
          wc.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' })
          wc.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' })
        }
        const shellClick = async (selector: string) => {
          const shell = browser.window!.webContents
          const point = await ui(`(() => {
            const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
          })()`)
          shell.focus()
          for (const type of ['mouseDown', 'mouseUp'] as const)
            shell.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
          await sleep(150)
        }
        const sidebarInput = async () => {
          await shellClick('.sidebar .connection strong')
          const shell = browser.window!.webContents
          await ui("document.querySelector('.ai-view .toggle').focus()")
          for (const type of ['keyDown', 'keyUp'] as const)
            shell.sendInputEvent({ type, keyCode: 'A', modifiers: ['control'] })
          await sleep(150)
        }
        await ui("document.querySelector('.ai-view').scrollTop = 0")
        await sidebarInput()
        assert(!(await state()).pauseReason, '右侧点击和快捷键不打断')
        await shellClick('.omnibox-input')
        await waitFor(async () => (await state()).pauseReason === 'interrupted', 2500, '左侧地址栏打断')
        const deadline = (await state()).pauseUntil
        await sidebarInput()
        assert((await state()).pauseUntil === deadline, '右侧操作不重置倒计时')
        await click('.pause-ai')
        await waitFor(() => has('.workspace.ai-running'), 2500, '恢复浏览区')
        assert(await has('.workspace.ai-running .status-bar.running'), '运行中显示边框和底栏')
        await click('.pause-ai')
        await waitFor(() => has('.status-bar.paused'), 2500, '手动暂停')
        const manualPause = await status()
        assert((await request('model_list',{})).ok,'暂停仍可查询模型')
        assert(!(await request('browser_sequence',{tab,steps:[{action:'mouse_click',x:70,y:105}]})).ok,'暂停不允许序列')
        assert(!(await request('mouse_probe',{tab,points:[[70,105]]})).ok,'暂停不允许悬停探测')
        assert(manualPause.pauseReason === 'manual' && !manualPause.actions && manualPause.onExpiry === 'stop', '主动暂停状态')
        assert(!await has('.workspace.ai-running'), '暂停时移除边框')
        interrupt()
        assert((await request('browser_tabs', {})).ok && (await request('browser_viewport', {tab})).ok, '暂停保留读取')
        assert(!(await request('browser_viewport', {tab, zoom: 110})).ok, '暂停禁止缩放')
        assert((await status()).pauseUntil === manualPause.pauseUntil, '操作不延长手动暂停')
        await click('.pause-ai')
        await waitFor(() => has('.workspace.ai-running'), 2500, '手动恢复')
        interrupt()
        await waitFor(async () => (await state()).pauseReason === 'interrupted', 3000, '用户打断')
        const auto = await status()
        assert(auto.onExpiry === 'resume' && auto.remainingSeconds <= 15, '打断状态')
        assert(!(await request('browser_close',{tab})).ok, '打断禁止关闭标签')
        interrupt()
        await waitFor(async () => (await state()).pauseUntil > auto.pauseUntil, 2500, '打断续期')
        if (process.env.VD_TEST_PAUSE_TIMEOUT === '1') {
          await waitFor(() => has('.workspace.ai-running'), 18000, '打断后自动恢复')
          await click('.pause-ai')
          await waitFor(async () => !(await state()).url, 125000, '手动暂停自动关闭')
        } else await click('.ai-view .toggle')
        await waitFor(async()=>!(await state()).url,3000,'停止 API')
        assert((await state()).historyAllowed, '关闭服务保留浏览记录授权')
        await setHistory(false)
        await setHistory(true)
        assert(!(await state()).url, '离线授权不启动服务')
        assert(!existsSync(join(app.getPath('userData'),file)),'令牌文件已清除')
        assert(await fetch(ai.url+'/api/v1/tools').then(()=>false,()=>true),'端口已关闭')
        await click('[data-permission=vault] [data-mode=allow]')
        await confirmPermission(true)
        await waitFor(async () => (await state()).fullVault, 3000, '离线完全授权')
        await click('[data-permission=extensions] [data-mode=allow]')
        await waitFor(async () => (await state()).extensionsAllowed,3000,'离线模型授权')
        assert(!(await state()).url, '授权不启动服务')
        await ui("window.api.invoke('extensions.set','video',false)")
        return '普通页、无痕隔离、多域名、任意域名、密码箱开关、撤权、停用均正常'
      }finally{await ui("window.api.invoke('ai.change','stop')")}
    },390000)
  }

  await step('地址栏：输入网址并回车', async () => {
    const target = `${A}/fixtures/empty.html`
    await ui(`(function () {
      const input = document.querySelector('.omnibox-input')
      input.focus()
      input.value = ${JSON.stringify(target)}
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form.requestSubmit()
    })()`)
    await waitFor(() => active()!.url === target && !active()!.isLoading, 15000, '页面跳转', async () => `地址 ${active()?.url}`)
    const title = await waitFor(
      () => browser.tabsState().tabs[0].title,
      5000,
      '标题',
      async () => JSON.stringify(browser.tabsState().tabs.map((tab) => ({ url: tab.url, title: tab.title })))
    )
    assert(title === '空白页', `标题为「${title}」`)
    await waitFor(async () => (await ui("document.querySelector('.omnibox-input').value")) === target, 5000, '地址栏显示网址')
    return target
  })

  /* -------------------------------- 直链视频 -------------------------------- */

  await step('直链页面：发现 3 个 <video>，合并标题、时长与大小', async () => {
    await http.get(`${B}/__reset`)
    const seenByServer = async (): Promise<string> => {
      const log = (await json(`${B}/__requests?contains=/media/`)) as Array<Record<string, any>>
      return log
        .filter((entry) => !entry.range || entry.range === 'bytes=0-')
        .slice(-8)
        .map((entry) => `${entry.path.split('?')[0].split('/').pop()} → ${entry.status}，Referer=${entry.referer ?? '无'}，Cookie=${entry.cookie ?? '无'}`)
        .join('；')
    }
    await open(`${A}/fixtures/direct.html`)
    await waitFor(() => {
      const list = items()
      const sample = byFile(list, 'sample.mp4')
      const flower = byFile(list, 'flower.mp4')
      return list.length >= 3 && sample?.size != null && sample.duration != null && flower?.width != null
    }, 20000, '识别出视频及其元信息', async () => `${brief(items())}；服务器收到：${await seenByServer()}`)
    directItems = items()
    const sample = byFile(directItems, 'sample.mp4')
    const flower = byFile(directItems, 'flower.mp4')
    const slow = byFile(directItems, 'slow.mp4')
    assert(sample && flower && slow, `识别到的地址：${directItems.map((item) => item.url).join(', ')}`)
    assert(sample.name === 'Sintel Trailer 预告', `sample 名称「${sample.name}」`)
    assert(flower.name === '小黄花', `没有 title 的 video 应使用所在的图注，实际「${flower.name}」`)
    assert(slow.name === '慢速样本', `slow 名称「${slow.name}」`)
    assert(sample.kind === 'file' && sample.ext === 'mp4', `sample 类型 ${sample.kind}/${sample.ext}`)
    // sample.mp4 需要 Referer 与 Cookie 才能访问：页面里能播放，说明浏览器带着页面的凭据去取了它。
    assert(sample.size === expected['sample.mp4'].size, `sample 大小 ${sample.size}`)
    assert(sample.duration === 52 && sample.width === 854, `sample 时长 ${sample.duration} 分辨率 ${sample.width}`)
    // preload="none" 的视频浏览器不会去请求，只能靠读 DOM 发现，因此没有大小和时长。
    assert(slow.size == null && slow.duration == null, `preload=none 的视频不应有元信息，实际 ${slow.size} / ${slow.duration}`)
    return `${directItems.length} 个视频；${brief(directItems)}`
  })

  await step('缩略图：封面抓取 + 跨域视频画面截取，并在卡片上显示', async () => {
    const thumbs = await waitFor(() => {
      const sample = byFile(items(), 'sample.mp4')
      const flower = byFile(items(), 'flower.mp4')
      return sample?.thumb && flower?.thumb ? { sample, flower } : false
    }, 20000, '带封面与不带封面的视频都有缩略图', async () => brief(items()))
    assert(thumbs.sample.thumb!.startsWith('data:image/') && thumbs.flower.thumb!.startsWith('data:image/'), '缩略图应是 data URL')
    // 登记表里有图不等于界面上画出来了：等卡片里的图片真正解码完成再截图。
    const wanted = [thumbs.sample.id, thumbs.flower.id]
    let shown: ThumbStat[]
    try {
      shown = await waitFor(
        async () => {
          const stats = await thumbStats()
          return wanted.every((id) => stats.find((stat) => stat.id === id)?.loaded) ? stats : false
        },
        10000,
        '卡片显示缩略图',
        describeThumbs
      )
    } catch (err) {
      // 界面上没画出来：再确认图片本身能不能解码，并把图存下来，区分是图的问题还是界面的问题。
      const files = [await saveThumb(thumbs.sample), await saveThumb(thumbs.flower)]
      const decoded = [await decodeInUi(thumbs.sample.thumb!), await decodeInUi(thumbs.flower.thumb!)]
      throw new Error(`${describe(err)}；单独加载：${decoded.join('，')}；图片已存到 ${files.join('，')}`)
    }
    for (const id of wanted) {
      const stat = shown.find((entry) => entry.id === id)!
      assert(stat.width >= 100 && stat.spread > 8, `缩略图应是有内容的图片，实际 ${JSON.stringify(stat)}`)
    }
    await sleep(250)
    assert(await ui(`(() => {
      const bar = document.querySelector('.card .actions')
      const buttons = bar.querySelectorAll('.btn')
      if (buttons.length !== 2) return false
      const prev = bar.style.width
      try {
        for (const width of ['', '210px']) {
          bar.style.width = width
          const [a, b] = Array.from(buttons, el => el.getBoundingClientRect())
          if (Math.abs(a.width - b.width) > 1 || a.height !== b.height || a.top !== b.top ||
              Array.from(buttons).some(el => el.scrollWidth > el.clientWidth)) return false
        }
        return true
      } finally { bar.style.width = prev }
    })()`), '下载视频和转为文字按钮应等宽等高，窄栏中也不能溢出')
    await screenshot('02-direct-videos.png')
    return `封面 ${Math.round(thumbs.sample.thumb!.length / 1024)}KB，截图 ${Math.round(thumbs.flower.thumb!.length / 1024)}KB；${await describeThumbs()}`
  })

  await step('侧边栏：视频理解子页面、地址栏浏览记录、收起与展开', async () => {
    const button = '.activity-bar .entry'
    const expanded = viewWidth()
    await click(`${button}:first-child[aria-label="AI 控制"]`)
    await waitFor(() => has('.ai-view'), 5000, '首个入口打开 AI 控制页')
    await click(`${button}[aria-label="视频理解"]`)
    await click('.video-pages [data-page="downloads"]')
    await waitFor(() => has('.downloads-view'), 5000, '下载页面')
    await screenshot('03-downloads-empty.png')
    await click('.video-pages [data-page="transcribe"]')
    await waitFor(() => has('.transcribe-view .model-select'), 5000, '转写页面')
    assert((await text('.transcribe-view .view-header h2')) === '转写', '转写页标题')
    // 还没有任何转写：显示引导，以及可以用的识别模型
    assert(await has('.transcribe-view .empty-state'), '没有记录时应显示引导')
    assert(/SenseVoice/.test(await text('.transcribe-view .model-select')), '应能选到 SenseVoice 模型')
    await screenshot('03b-transcribe-empty.png')
    await click(`${button}[aria-label="设置"]`)
    await waitFor(() => has('.settings-view'), 5000, '设置页')
    assert(await has('.toolbar .omnibox + .open-history'), '浏览记录紧邻地址栏右侧')
    assert(!(await has('.settings-view .open-history, .activity-bar .fa-clock-rotate-left')), '其他位置不重复')
    await click('.open-history')
    await waitFor(() => has('.history-view .close-history'), 5000, '浏览记录页面')
    assert(await has('.settings-view') && await has('.browser .history-view'), '内部历史页不改变设置侧栏')
    await click('.close-history')
    assert(!(await has('.settings-view .path, .settings-view [data-model]')), '全局设置不包含视频选项')
    await click('.activity-bar .entry[aria-label="拓展"]')
    await waitFor(() => has('.extension-settings'),3000,'拓展列表')
    await click('.extension-settings')
    await waitFor(async () => (await has('.settings-view h2')) && (await has('.settings-view .path')), 5000, '设置页面')
    assert((await text('.settings-view h2')) === '视频理解', '设置页标题')
    assert((await text('.settings-view .path')).includes('downloads'), '设置页应显示下载目录')
    assert(await ui("document.querySelectorAll('.settings-view [data-model]').length === 6"), '设置中应列出六个模型')
    await screenshot('04-settings.png')
    await click('.settings-view .view-header .text-btn')
    await waitFor(() => has('.extensions-view'), 3000, '返回拓展页')
    await screenshot('04-extensions.png')

    await click(`${button}[aria-label="视频理解"]`)
    await click('.video-pages [data-page="videos"]')
    await waitFor(() => has('.videos-view .card'), 5000, '视频页面')
    const badge = await text(`${button}[aria-label="视频理解"] .badge`)
    assert(badge === '3', `角标应显示 3，实际「${badge}」`)

    // 与 VS Code 一致：再次点击当前页面的图标会收起侧边栏。
    await click(`${button}[aria-label="视频理解"]`)
    await waitFor(() => viewWidth() > expanded + 200, 5000, '收起后页面视图变宽')
    const collapsed = viewWidth()
    await click('.open-history')
    await waitFor(() => has('.history-view'), 5000, '从收起状态打开历史')
    await click('.open-history')
    await waitFor(async () => !(await has('.sidebar')), 5000, '再次点击恢复收起状态')
    await click(`${button}[aria-label="视频理解"]`)
    await waitFor(() => Math.abs(viewWidth() - expanded) < 2, 5000, '展开后恢复原宽度')
    return `展开 ${Math.round(expanded)}px，收起 ${Math.round(collapsed)}px`
  })

  await step('就地重命名：点击名称编辑、过滤非法字符、Esc 取消、恢复默认', async () => {
    const first = byFile(directItems, 'sample.mp4')!
    const card = cardOf(first.id)
    await click(`${card} .name`)
    await waitFor(() => has(`${card} .name-input`), 3000, '出现输入框')
    await type(`${card} .name-input`, '我的:预告/片?*')
    await screenshot('05-rename-editing.png')
    await press(`${card} .name-input`, 'Enter')
    await waitFor(() => entry(first.id)?.customNamed, 5000, '名称写入', async () => `当前「${entry(first.id)?.name}」`)
    assert(entry(first.id)!.name === '我的 预告 片', `非法字符应被替换为空格，实际「${entry(first.id)!.name}」`)
    assert(entry(first.id)!.defaultName === 'Sintel Trailer 预告', `默认名应为「Sintel Trailer 预告」，实际「${entry(first.id)!.defaultName}」`)
    await waitFor(async () => (await text(`${card} .name`)) === '我的 预告 片', 5000, '界面更新')
    await screenshot('06-renamed.png')

    await click(`${card} .name`)
    await waitFor(() => has(`${card} .name-input`), 3000, '输入框')
    await type(`${card} .name-input`, '不会生效')
    await press(`${card} .name-input`, 'Escape')
    await sleep(400)
    assert(entry(first.id)!.name === '我的 预告 片', 'Esc 应放弃修改')

    await click(`${card} .mini-btn[title^="恢复默认"]`)
    const restored = await waitFor(() => {
      const current = entry(first.id)
      return current && !current.customNamed ? current : false
    }, 5000, '恢复默认名')
    assert(restored.name === 'Sintel Trailer 预告', `恢复后「${restored.name}」`)
    return '编辑、过滤、取消、恢复均生效'
  })

  await step('下载直链：带上 Referer 与 Cookie，内容与原文件一致，重名自动避让', async () => {
    await http.get(`${B}/__reset`)
    const sample = byFile(directItems, 'sample.mp4')!
    const file = await expectFile(await download(sample, { name: 'renamed-trailer' }), 'sample.mp4', '直链下载', /^renamed-trailer\.mp4$/)
    const again = await download(sample, { name: 'renamed-trailer' })
    await expectFile(again, 'sample.mp4', '重名下载', /^renamed-trailer \(2\)\.mp4$/)

    const log = (await json(`${B}/__requests?contains=/media/sample.mp4`)) as Array<Record<string, any>>
    const mine = log.filter((r) => r.range === null && r.status === 200).pop()
    assert(mine, '服务器没有收到下载请求')
    assert(String(mine.referer).startsWith(`${A}/fixtures/direct.html`), `下载请求的 Referer 为「${mine.referer}」`)
    assert(String(mine.cookie).includes('smoke=yes'), `下载请求的 Cookie 为「${mine.cookie}」`)
    assert(!/Electron\//.test(String(mine.userAgent)), `UA 中不应出现 Electron：${mine.userAgent}`)
    return `${basename(file)}（防盗链校验通过）`
  })

  await step('暂停与续传：从断点用 Range 继续下载', async () => {
    const slow = byFile(directItems, 'slow.mp4')!
    const task = downloads.add(registry.toItem(entry(slow.id)!), active()!.url, { name: 'slow-resume' })
    await waitFor(() => (downloads.list().find((t) => t.id === task.id)?.received ?? 0) > 1_200_000, 30000, '下载到 1.2MB')
    await screenshot('07-downloading.png')
    downloads.control('pause', task.id)
    const paused = await waitTask(task.id, ['paused'], 10000)
    const pausedAt = paused.received
    assert(existsSync(join(tempRoot, String(task.id), 'file.part')), '暂停后应保留临时文件')
    await screenshot('08-paused.png')
    await sleep(600)
    downloads.control('resume', task.id)
    const done = await waitTask(task.id, FINISHED, 90000)
    await expectFile(done, 'slow.mp4', '续传下载', /^slow-resume\.mp4$/)
    const log = (await json(`${B}/__requests?contains=/media/slow.mp4`)) as Array<Record<string, any>>
    const resumed = log.filter((r) => r.status === 206 && r.start > 0).pop()
    assert(resumed, '续传时应发送带起点的 Range 请求')
    assert(Math.abs(resumed.start - pausedAt) < 65536, `续传起点 ${resumed.start} 与暂停位置 ${pausedAt} 相差过大`)
    return `在 ${Math.round(pausedAt / 1024)}KB 处暂停，从 ${Math.round(resumed.start / 1024)}KB 处续传`
  }, 150000)

  await step('取消：任务标记为已取消并清理中间文件', async () => {
    const slow = byFile(directItems, 'slow.mp4')!
    const task = downloads.add(registry.toItem(entry(slow.id)!), active()!.url, { name: 'slow-cancel' })
    await waitFor(() => (downloads.list().find((t) => t.id === task.id)?.received ?? 0) > 200_000, 30000, '开始接收数据')
    downloads.control('cancel', task.id)
    const cancelled = await waitTask(task.id, ['cancelled'], 10000)
    assert(cancelled.files.length === 0, '取消的任务不应有产物')
    await waitFor(() => !existsSync(join(tempRoot, String(task.id))), 5000, '临时目录被清理')
    assert(!existsSync(join(downloadDir, 'slow-cancel.mp4')), '不应留下最终文件')
    return '已清理'
  })

  await step('异常链接：失效链接返回网页、私有文件返回 403', async () => {
    const expired = await downloadUrl(`${B}/media/expired.mp4`)
    assert(expired.status === 'error' && /网页/.test(expired.error ?? ''), `失效链接：${expired.status} ${expired.error ?? ''}`)
    const forbidden = await downloadUrl(`${B}/media/private.mp4`)
    assert(forbidden.status === 'error' && /403/.test(forbidden.error ?? ''), `403：${forbidden.status} ${forbidden.error ?? ''}`)
    // 「重新下载」从头开始：换一个新的中间目录，旧目录随后被清掉。
    const oldDir = join(tempRoot, String(forbidden.id))
    downloads.control('retry', forbidden.id)
    const again = await waitTask(forbidden.id, ['error'], 30000)
    assert(/403/.test(again.error ?? ''), `重新下载后仍应是 403，实际 ${again.error ?? ''}`)
    await waitFor(() => !existsSync(oldDir), 8000, '旧的中间目录被清理', async () => `仍存在：${readdirSafe(oldDir)}`)
    // 播放地址带时效签名的站点在地址过期后拒绝提供播放列表：提示要能照着做。
    const stale = await downloadUrl(`${B}/fixtures/hls/expired/index.m3u8`)
    assert(stale.status === 'error' && /HTTP 403/.test(stale.error ?? '') && /重新播放/.test(stale.error ?? ''), `过期地址：${stale.error ?? ''}`)
    // 失败原因要写进日志文件，事后才能查。
    const logFile = join(env('VD_SMOKE_USERDATA'), 'logs', 'main.log')
    const logged = await waitFor(
      async () => (existsSync(logFile) ? await fs.readFile(logFile, 'utf8') : ''),
      5000,
      '日志文件'
    )
    const lines = logged.split('\n').filter((line) => line.includes('任务 #') && line.includes('失败'))
    assert(lines.length >= 4, `每次失败都应写入日志，实际 ${lines.length} 行：${lines.slice(0, 3).join(' | ')}`)
    assert(logged.includes('/media/private.mp4') && !logged.includes('requireReferer='), '日志里应有地址路径，但不应有查询参数')
    return '两种错误都被识别，重新下载正常，失败已写入日志'
  })

  /* ---------------------------------- HLS ----------------------------------- */

  await step('HLS 页面：识别主播放列表、解析清晰度与时长', async () => {
    await open(`${A}/fixtures/hls.html`)
    const master = await waitFor(
      () => items().find((item) => item.url.endsWith('/hls/master.m3u8') && !item.probing && item.qualities.length === 2),
      25000,
      '主播放列表解析完成'
    )
    assert(master.kind === 'hls' && master.ext === 'ts', `类型 ${master.kind}/${master.ext}`)
    assert(
      (master.qualities[0].height ?? 0) === 360 &&
        (master.qualities[1].height ?? 0) === 180 &&
        (master.qualities[0].bandwidth ?? 0) > (master.qualities[1].bandwidth ?? 0),
      `清晰度应按分辨率从高到低排列，实际 ${master.qualities.map((q) => `${q.id}:${q.height}p`).join(' | ')}`
    )
    assert(Math.abs((master.duration ?? 0) - 59.86) < 0.5, `时长 ${master.duration}`)
    assert(master.segmentCount === 6, `分片数 ${master.segmentCount}`)
    assert(!items().some((item) => item.kind === 'segment'), 'HLS 分片不应单独列出')
    await screenshot('09-hls.png')
    return master.qualities.map((q) => q.label).join(' | ')
  })

  await step('HLS 下载：最高画质与指定清晰度（隐式 IV 解密）', async () => {
    const master = items().find((item) => item.url.endsWith('/hls/master.m3u8'))!
    const best = await download(master, { name: 'hls-best' })
    await expectFile(best, 'hls.ts', 'HLS 最高画质', /^hls-best\.ts$/)
    const low = await download(master, { name: 'hls-low', qualityId: master.qualities[1].id })
    await expectFile(low, 'hls.ts', 'HLS 指定清晰度', /^hls-low\.ts$/)
    return '两档内容均校验通过'
  })

  await step('HLS 变体：显式 IV 解密、fMP4 初始化段、字节范围分片', async () => {
    await expectFile(await downloadUrl(`${B}/fixtures/hls/enc/index.m3u8`, { name: 'hls-aes' }), 'hls.ts', '显式 IV', /^hls-aes\.ts$/)
    await expectFile(await downloadUrl(`${B}/fixtures/hls/fmp4/index.m3u8`, { name: 'hls-fmp4' }), 'sample.mp4', 'fMP4', /^hls-fmp4\.mp4$/)
    await expectFile(await downloadUrl(`${B}/fixtures/hls/range/index.m3u8`, { name: 'hls-range' }), 'hls.ts', '字节范围', /^hls-range\.ts$/)
    return '三种变体均校验通过'
  })

  await step('分片任务续传：一个分片反复失败后任务报错，继续时只补下缺失的分片', async () => {
    await http.get(`${B}/__reset`)
    const failed = await downloadUrl(`${B}/fixtures/hls/faulty/index.m3u8`, { name: 'hls-resume' })
    assert(
      failed.status === 'error' && failed.canResume && /第 3\/6 个分片/.test(failed.error ?? ''),
      `应因第 3 个分片失败而报错并可继续，实际 ${failed.status}（${failed.error ?? ''}）`
    )
    await screenshot('09b-stream-failed.png')
    downloads.control('resume', failed.id)
    const done = await waitTask(failed.id, FINISHED, 60000)
    await expectFile(done, 'hls.ts', '续传后的分片任务', /^hls-resume\.ts$/)
    const log = (await json(`${B}/__requests?contains=/hls/faulty/`)) as Array<Record<string, any>>
    const hits = (name: string, status: number): number =>
      log.filter((entry) => entry.path.endsWith(name) && entry.status === status).length
    assert(hits('fileSequence0.ts', 200) === 1 && hits('fileSequence5.ts', 200) === 1, `已下载的分片不应重复下载，实际 ${hits('fileSequence0.ts', 200)} / ${hits('fileSequence5.ts', 200)} 次`)
    assert(hits('fileSequence2.ts', 200) === 1, `失败的分片应在继续后补下且只成功一次，实际 ${hits('fileSequence2.ts', 200)} 次`)
    return '只补下了第 3 个分片'
  }, 90000)

  await step('地址过期：分片被拒绝后任务报错；页面重新播放换了新地址，原任务「继续」即可完成', async () => {
    await open(`${A}/fixtures/expiring.html`)
    const play = (): Promise<unknown> => activeWc()!.executeJavaScript("document.getElementById('play').click()", true)
    await http.get(`${B}/__reset`)
    await play()
    const playlist = (): VideoItem | undefined => items().find((item) => item.url.includes('/hls/expiring/index.m3u8'))
    const first = await waitFor(
      () => {
        const item = playlist()
        return item && !item.probing ? item : false
      },
      15000,
      '识别出播放列表',
      async () => brief(items())
    )
    const tokenOf = (url: string): string => new URL(url).searchParams.get('token') ?? ''
    const served = async (token: string): Promise<number> => {
      const log = (await json(`${B}/__requests?contains=/hls/expiring/`)) as Array<Record<string, any>>
      return log.filter((entry) => /\.ts\?token=/.test(entry.path) && entry.path.endsWith(`token=${token}`) && entry.status === 200).length
    }

    const failed = await download(first, { name: 'expiring' })
    assert(failed.status === 'error' && /403/.test(failed.error ?? ''), `分片被拒绝后任务应报错，实际 ${failed.status}：${failed.error ?? ''}`)
    assert(playlist()?.stale === true, '被拒绝的地址应标记为过期')
    assert((await served(tokenOf(first.url))) === 3, `第一个地址应恰好下好 3 个分片，实际 ${await served(tokenOf(first.url))}`)
    await screenshot('09c-address-expired.png')

    // 用户在页面上重新播放：播放器申请新地址，并用它请求播放列表
    await play()
    const revived = await waitFor(
      () => {
        const item = playlist()
        return item && !item.stale && !item.probing && tokenOf(item.url) !== tokenOf(first.url) ? item : false
      },
      15000,
      '新地址接替了过期的那一条',
      async () => brief(items())
    )
    assert(revived.id === first.id, '条目的 id 应保持不变（名字和失败的任务靠它关联）')
    assert(revived.name === first.name, `名字应保持不变，实际「${revived.name}」`)
    assert(items().filter((item) => item.url.includes('/hls/expiring/')).length === 1, '列表里不应出现第二条重复的条目')

    downloads.control('resume', failed.id)
    const done = await waitTask(failed.id, FINISHED, 60000)
    const requestTrail = async (): Promise<string> =>
      JSON.stringify(
        ((await json(`${B}/__requests?contains=/hls/expiring/`)) as Array<Record<string, any>>).map((entry) =>
          [entry.path.split('/').pop(), entry.status].join(':')
        )
      )
    assert(done.status === 'completed', `继续后应完成，实际 ${done.status}：${done.error ?? ''}；请求记录：${await requestTrail()}`)
    assert(done.url === revived.url, `任务应改用新地址，实际 ${done.url}`)
    await expectFile(done, 'hls.ts', '地址过期后继续', /^expiring\.ts$/)
    assert((await served(tokenOf(revived.url))) === 3, `新地址应只补下剩下的 3 个分片，实际 ${await served(tokenOf(revived.url))}`)
    return '沿用前 3 个分片，用新地址补下了其余 3 个'
  }, 90000)

  /* ---------------------------------- DASH ---------------------------------- */

  await step('DASH 页面：识别清单、列出清晰度、分片不单列', async () => {
    await open(`${A}/fixtures/dash.html`)
    const manifest = await waitFor(
      () => items().find((item) => item.url.endsWith('/dash/manifest.mpd') && !item.probing && item.qualities.length === 2),
      25000,
      '清单解析完成'
    )
    assert(manifest.kind === 'dash' && manifest.duration === 10 && !manifest.hasAudio && !manifest.drm, '清单元信息')
    assert(manifest.qualities[0].id === 'v1', `最高画质应为 v1，实际 ${manifest.qualities[0].id}`)
    assert(!items().some((item) => item.kind === 'segment'), 'DASH 分片不应单独列出')
    await screenshot('10-dash.png')
    return manifest.qualities.map((q) => q.label).join(' | ')
  })

  await step('DASH 下载：自动与指定清晰度', async () => {
    const manifest = items().find((item) => item.url.endsWith('/dash/manifest.mpd'))!
    await expectFile(await download(manifest, { name: 'dash-best' }), 'sample.mp4', 'DASH 最高画质', /^dash-best\.mp4$/)
    await expectFile(await download(manifest, { name: 'dash-low', qualityId: 'v2' }), 'flower.mp4', 'DASH 指定清晰度', /^dash-low\.mp4$/)
    return '两档内容均校验通过'
  })

  await step('DASH 分离音轨：无 ffmpeg 时音视频分别保存', async () => {
    const task = await downloadUrl(`${B}/fixtures/dash/manifest-av.mpd`, { name: 'dash-av' })
    assert(task.status === 'completed', `任务状态 ${task.status}（${task.error ?? ''}）`)
    assert(task.files.length === 2, `应有 2 个文件，实际 ${task.files.length}`)
    const video = task.files.find((file) => file.endsWith('dash-av [视频].mp4'))
    const audio = task.files.find((file) => file.endsWith('dash-av [音频].m4a'))
    assert(video && audio, `文件名 ${task.files.map(basename).join(', ')}`)
    assert((await sha256File(video)) === expected['sample.mp4'].sha256, '视频轨内容不一致')
    assert((await sha256File(audio)) === expected['flower.mp4'].sha256, '音轨内容不一致')
    await screenshot('11-downloads.png')
    return '音视频两个文件均校验通过'
  })

  /* -------------------------------- 其他页面 -------------------------------- */

  await step('纯链接页：只凭链接发现视频，忽略非视频的 .ts', async () => {
    await open(`${A}/fixtures/links.html`)
    await waitFor(() => {
      const dash = items().find((item) => item.kind === 'dash')
      return items().length >= 3 && dash && !dash.probing
    }, 25000, '识别出链接并解析清单')
    const urls = items().map((item) => item.url)
    assert(urls.some((url) => url.endsWith('/media/sample.mp4')) && urls.some((url) => url.endsWith('/media/flower.mp4')), '应有 sample 与 flower')
    assert(!urls.some((url) => url.includes('noise.ts')), '不应把 .ts 文本当视频')
    assert(items().find((item) => item.url.endsWith('flower.mp4'))!.name === 'flower-clip', '应使用 download 属性作为名称')
    assert(items().find((item) => item.url.endsWith('sample.mp4'))!.name === '样本视频：Sintel', '应使用链接 title 作为名称')
    const manifest = items().find((item) => item.url.endsWith('/dash/manifest.mpd'))!
    assert(manifest.qualities.length === 2 && manifest.duration === 10, '链接指向的清单也应被解析')
    await screenshot('12-links.png')
    return `${items().length} 个`
  })

  await step('全部下载：一次把列表里的视频加入队列', async () => {
    const known = new Set(downloads.list().map((task) => task.id))
    browser.showView('videos')
    await waitFor(() => has('.videos-view .view-header .btn'), 5000, '视频列表可见')
    await click('.videos-view .view-header .btn')
    await waitFor(() => has('.downloads-view'), 5000, '切换到下载页面')
    const fresh = await waitFor(
      () => {
        const list = downloads.list().filter((task) => !known.has(task.id))
        return list.length >= 3 && list.every(isFinished) ? list : false
      },
      60000,
      '全部下载完成'
    )
    const failedTasks = fresh.filter((task) => task.status !== 'completed')
    assert(
      !failedTasks.length,
      fresh.map((task) => `${task.fileName}: ${task.status}${task.error ? `（${task.error}）` : ''}`).join('; ')
    )
    const names = fresh.map((task) => basename(task.files[0]))
    for (const name of ['样本视频：Sintel.mp4', 'flower-clip.mp4', 'DASH 清单.mp4']) {
      assert(names.includes(name), `缺少 ${name}，实际 ${names.join(', ')}`)
    }
    return names.join('，')
  })

  await step('动态插入：脚本稍后创建的 video 也能发现', async () => {
    await open(`${A}/fixtures/dynamic.html`, 200)
    assert(items().length === 0, '页面初始不应有视频')
    // 网络嗅探会先建出一条以页面标题命名的条目，随后页面脚本的报告才带来 video 的 title。
    const item = await waitFor(() => items().find((i) => i.name === '动态插入的视频'), 15000, '动态插入的视频', async () => brief(items()))
    assert(item.url.endsWith('/media/flower.mp4'), `地址 ${item.url}`)
    return 'MutationObserver 生效'
  })

  await step('blob 播放：靠响应的 Content-Type 发现无扩展名地址', async () => {
    await open(`${A}/fixtures/blob.html`)
    const item = await waitFor(() => items().find((i) => i.url.endsWith('/media/blob-stream')), 15000, 'blob 流地址')
    assert(item.kind === 'file' && item.ext === 'mp4' && item.mimeType === 'video/mp4', `识别结果 ${item.kind}/${item.ext}/${item.mimeType}`)
    assert(item.size === expected['sample.mp4'].size, `大小 ${item.size}`)
    assert(!items().some((i) => i.url.startsWith('blob:')), 'blob: 地址不应被列出')
    await expectFile(await download(item, { name: 'blob-stream' }), 'sample.mp4', 'blob 流下载', /^blob-stream\.mp4$/)
    return '识别并下载成功'
  })

  await step('误报检查：大量普通请求不会产生视频条目', async () => {
    await open(`${A}/fixtures/heavy.html`, 2500)
    assert(items().length === 0, `不应有视频条目，实际 ${items().length}`)
    return '0 个'
  })

  await step('网页自身的下载链接：进入下载任务列表', async () => {
    await open(`${A}/fixtures/download.html`)
    void activeWc()!.executeJavaScript("document.getElementById('dl').click()", true)
    const task = await waitFor(
      () => downloads.list().find((t) => t.kind === 'web' && t.url.endsWith('/fixtures/file.zip')),
      15000,
      '网页下载任务'
    )
    await expectFile(await waitTask(task.id, FINISHED, 30000), 'file.zip', '网页下载', /^file\.zip$/)
    return '网页触发的下载同样进入任务列表'
  })

  await step('网页下载被中断：任务报错并可继续，而不是一直显示下载中', async () => {
    await open(`${A}/fixtures/download.html`)
    void activeWc()!.executeJavaScript("document.getElementById('dl2').click()", true)
    const task = await waitFor(
      () => downloads.list().find((t) => t.kind === 'web' && t.url.endsWith('/fixtures/interrupt.bin')),
      15000,
      '被中断的网页下载任务'
    )
    const broken = await waitTask(task.id, ['error'], 15000)
    assert(/中断/.test(broken.error ?? ''), `应报告下载被中断，实际 ${broken.status}：${broken.error ?? ''}`)
    assert(broken.canResume, '应能从断点继续')
    // 移除记录时要把浏览器那边的下载项一并取消，否则它会留在会话里继续自动重试。
    downloads.control('remove', task.id)
    assert(!downloads.list().some((t) => t.id === task.id), '移除后记录应消失')
    assert(!(await fs.readdir(downloadDir)).some((name) => name.startsWith('interrupt')), '不应留下不完整的文件')
    return '中断后任务报错，可继续；移除记录后没有残留文件'
  })

  await step('网页下载的暂停与继续：暂停后不再接收数据，继续后文件完整', async () => {
    await open(`${A}/fixtures/download.html`)
    void activeWc()!.executeJavaScript("document.getElementById('dl3').click()", true)
    const task = await waitFor(
      () => downloads.list().find((t) => t.kind === 'web' && t.url.endsWith('/fixtures/slow.bin')),
      15000,
      '网页下载任务'
    )
    await waitFor(() => (downloads.list().find((t) => t.id === task.id)?.received ?? 0) > 60_000, 20000, '下载到 60KB')
    downloads.control('pause', task.id)
    const paused = await waitTask(task.id, ['paused'], 10000)
    assert(paused.canResume, '暂停后应能继续')
    await sleep(600)
    assert((downloads.list().find((t) => t.id === task.id)?.received ?? 0) === paused.received, '暂停后不应继续接收数据')
    downloads.control('resume', task.id)
    const done = await waitTask(task.id, FINISHED, 30000)
    assert(done.status === 'completed', `继续后应完成，实际 ${done.status}：${done.error ?? ''}`)
    await expectFile(done, 'slow.bin', '继续后的网页下载', /^slow\.bin$/)
    // 浏览器是从断点（带 Range）还是从头接着下由它自己决定；这里只记录，不作为判定条件。
    const log = (await json(`${A}/__requests?contains=slow.bin`)) as Array<Record<string, any>>
    const how = log.some((entry) => entry.status === 206 && entry.start > 0) ? '从断点' : '从头'
    return `在 ${Math.round(paused.received / 1024)}KB 处暂停，继续后${how}接着下并完成`
  })

  await step('新窗口：target=_blank 与 window.open 都在当前窗口的新标签页打开', async () => {
    await open(`${A}/fixtures/newwindow.html`)
    const opener = activeWc()!
    const before = browser.debugState().length
    void opener.executeJavaScript("document.getElementById('blank').click()", true)
    await waitFor(() => browser.debugState().length === before + 1, 15000, '新标签页')
    assert(state().url.endsWith('/fixtures/links.html'), `新标签页地址 ${state().url}`)
    void opener.executeJavaScript("document.getElementById('popup').click()", true)
    await waitFor(() => browser.debugState().length === before + 2, 15000, 'window.open 标签页')
    assert(state().url.endsWith('/fixtures/direct.html'), `弹窗标签页地址 ${state().url}`)
    assert(BrowserWindow.getAllWindows().length === 1, '不应出现第二个窗口')
    await screenshot('13-three-tabs.png')
    for (const tab of browser.debugState().slice(1)) browser.closeTab(tab.id)
    await waitFor(() => browser.debugState().length === 1, 5000, '关闭多余标签页')
    return `${before + 2} 个标签页，1 个窗口`
  })

  await step('快捷键：Ctrl+T / Ctrl+W / Ctrl+Tab / Ctrl+9 / Ctrl+L', async () => {
    win.focus()
    await sleep(300)
    const key = async (keyCode: string, modifiers: 'control'[]): Promise<void> => {
      const wc = activeWc()!
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      await sleep(300)
    }
    const count = () => browser.debugState().length
    const n0 = count()
    await key('T', ['control'])
    await waitFor(() => count() === n0 + 1, 5000, 'Ctrl+T 新建标签页')
    assert(browser.tabsState().tabs.find((tab) => tab.id === browser.tabsState().activeTabId)!.isHome, 'Ctrl+T 应打开新标签页')
    const current = browser.tabsState().activeTabId
    await key('Tab', ['control'])
    await waitFor(() => browser.tabsState().activeTabId !== current, 5000, 'Ctrl+Tab 切换')
    await key('1', ['control'])
    await waitFor(() => browser.tabsState().activeTabId === browser.debugState()[0].id, 5000, 'Ctrl+1')
    await key('9', ['control'])
    await waitFor(() => browser.tabsState().activeTabId === browser.debugState().at(-1)!.id, 5000, 'Ctrl+9')
    await key('W', ['control'])
    await waitFor(() => count() === n0, 5000, 'Ctrl+W 关闭')
    await key('L', ['control'])
    await waitFor(async () => (await ui("document.activeElement === document.querySelector('.omnibox-input')")), 5000, 'Ctrl+L 聚焦地址栏')
    await ui("document.querySelector('.omnibox-input').blur()")
    return '均生效'
  })

  await step('错误页：连接失败时显示内置错误页，地址栏保留原地址', async () => {
    // 一个刚释放的端口：连接会被拒绝（固定的 9 之类的端口是被浏览器直接拦下，原因不同）。
    const target = `${process.env.VD_SMOKE_DEAD ?? 'http://127.0.0.1:9/'}`
    await open(target, 600)
    await waitFor(() => state().failedUrl === target, 10000, '显示错误页')
    assert(state().title === '无法访问此网站', `标题「${state().title}」`)
    assert((await ui("document.querySelector('.omnibox-input').value")) === target, '地址栏应保留原地址')
    await screenshot('14-error-page.png')
    browser.reload()
    await sleep(1500)
    assert(state().failedUrl === target, '重新加载后仍应指向原地址')
    return '错误页与重试均正常'
  })

  await step('页面内全屏：视频全屏时页面视图铺满窗口', async () => {
    await open(`${A}/fixtures/direct.html`)
    if (win.isMinimized()) win.restore()
    // 侧边栏此刻是展开还是收起，取决于前面的步骤和测试期间窗口有没有被点过：先确保它是展开的。
    browser.showView('videos')
    await waitFor(
      () => (active()!.view.getBounds().width < win.getContentSize()[0] - 200 ? true : false),
      8000,
      '侧边栏展开后视图窄于窗口',
      async () => `视图宽 ${Math.round(viewWidth())}，窗口内容区宽 ${win.getContentSize()[0]}`
    )
    const [width, height] = win.getContentSize()
    const normal = active()!.view.getBounds()
    void activeWc()!.executeJavaScript("document.querySelector('video').requestFullscreen()", true).catch(() => undefined)
    // 进入全屏时 Electron 会把窗口一并切成全屏，内容区随之变大，所以尺寸要进去之后再量。
    const full = await waitFor(
      () => {
        const [currentWidth, currentHeight] = win.getContentSize()
        const current = state()
        return current.htmlFullscreen && current.bounds.width === currentWidth && current.bounds.height === currentHeight
          ? { ...current, width: currentWidth, height: currentHeight }
          : false
      },
      8000,
      '进入全屏',
      async () => JSON.stringify({ state: state(), size: win.getContentSize(), full: win.isFullScreen() })
    )
    assert(win.isFullScreen(), '页面内全屏时窗口应一并进入全屏')
    // 全屏后窗口铺满屏幕：宽度通常不变，任务栏让出的高度会变多。
    assert(
      full.bounds.x === 0 && full.bounds.y === 0 && full.bounds.width >= width && full.bounds.height >= height && full.width > normal.width,
      `全屏 bounds ${JSON.stringify(full.bounds)}，普通状态内容区 ${width}×${height}，页面视图宽 ${Math.round(normal.width)}`
    )
    await screenshot('15-fullscreen.png')
    void activeWc()!.executeJavaScript('document.exitFullscreen()', true).catch(() => undefined)
    await waitFor(
      () => (!state().htmlFullscreen && !win.isFullScreen() && Math.abs(state().bounds.width - normal.width) < 2 ? true : false),
      8000,
      '退出全屏',
      async () => JSON.stringify({ state: state(), size: win.getContentSize(), full: win.isFullScreen() })
    )
    return `全屏 ${full.width}×${full.height}，退出后恢复 ${Math.round(normal.width)}px`
  })

  await step('内嵌框架：同源与跨域 iframe 里的视频、链接都能发现，且不改变当前页面的标题', async () => {
    await open(`${A}/fixtures/iframe.html`, 1500)
    const byName = (name: string): VideoItem | undefined => items().find((item) => item.name === name)
    await waitFor(
      () => byName('跨域内嵌视频') && byName('样本视频：Sintel') && items().find((item) => item.kind === 'dash' && !item.probing),
      20000,
      '内嵌框架里的视频与链接',
      async () => brief(items())
    )
    const found = byName('跨域内嵌视频')!
    assert(found.url.endsWith('/media/flower.mp4?embed=1'), `跨域框架里的视频地址 ${found.url}`)
    // 这个 video 是 preload="none"，浏览器没有请求过它，只能来自注入到子框架里的脚本。
    assert(found.size == null, `preload=none 的内嵌视频不应被请求，实际大小 ${found.size}`)
    const title = browser.tabsState().tabs.find((tab) => tab.id === active()!.id)!.title
    assert(title === '内嵌框架测试页', `子框架不应改写标签页标题，实际「${title}」`)
    await screenshot('17-iframes.png')
    return `${items().length} 个条目；${brief(items())}`
  })

  await step('直接打开视频地址：记录默认行为', async () => {
    await open(`${B}/media/flower.mp4`, 1500)
    const wc = activeWc()!
    const hasVideo = await wc.executeJavaScript("!!document.querySelector('video')").catch(() => false)
    const webTask = downloads.list().some((task) => task.kind === 'web' && task.url.endsWith('/media/flower.mp4'))
    await screenshot('16-direct-video-url.png')
    return `地址 ${wc.getURL().slice(0, 70)}，页面含 video：${hasVideo}，触发了下载：${webTask}`
  })

  /* ---------------------------------- 转写 ----------------------------------- */

  const transcribe = ctx.transcribe
  const speechDir = process.env.VD_SMOKE_ASR ?? ''
  const speechReady = !!speechDir && existsSync(join(speechDir, 'manifest.json'))
  const noSpeech = speechReady ? null : '没有语音素材（请先生成语音测试素材）'
  const workRoot = join(env('VD_SMOKE_USERDATA'), 'transcribe-tmp')
  /** 英文讲座里的两句话；识别结果里必须原样出现。 */
  const ENGLISH = ['Schrodinger equation', 'approximation methods']
  const CHINESE = ['理论与计算化学', '量子化学']
  const speechFile = (name: string): string => join(speechDir, name)
  const textOf = (job: TranscribeJob): string => job.segments.map((segment) => segment.text).join(' ')
  const lectureSeconds = speechReady ? (JSON.parse(await fs.readFile(speechFile('manifest.json'), 'utf8')) as { seconds: number }).seconds : 0

  const waitJob = (id: string, statuses: TranscribeStatus[], timeoutMs: number, what = '状态变化'): Promise<TranscribeJob> =>
    waitFor(
      () => {
        const job = transcribe.load(id)
        return job && statuses.includes(job.status) ? job : false
      },
      timeoutMs,
      what,
      async () => {
        const job = transcribe.load(id)
        if (!job) return '记录不存在'
        return `${job.status}：${job.detail ?? ''} ${job.percent == null ? '' : `${Math.round(job.percent)}%`}，已识别 ${job.duration.toFixed(1)} 秒 ${job.error ?? ''}`
      }
    )

  /** 转写成功，并且把该说的话都识别出来了。 */
  async function expectTranscript(id: string, phrases: string[], label: string): Promise<TranscribeJob> {
    const job = await waitJob(id, ['done', 'error', 'cancelled'], 90000, '转写结束')
    assert(job.status === 'done', `${label}：状态 ${job.status}（${job.error ?? ''}）`)
    const text = textOf(job)
    for (const phrase of phrases) assert(text.includes(phrase), `${label}：结果里没有「${phrase}」：${text}`)
    assert(!existsSync(join(workRoot, id)), `${label}：不应该留下临时文件`)
    return job
  }
  const folderListing = async (dir: string): Promise<string> => (await fs.readdir(dir).catch(() => [])).sort().join(' | ')
  const hits = async (part: string): Promise<Array<Record<string, any>>> =>
    (await json(`${B}/__requests?contains=${encodeURIComponent(part)}`)) as Array<Record<string, any>>
  const backToList = async (): Promise<void> => {
    browser.showView('transcribe')
    if (await has('.transcribe-view .result')) await click('.transcribe-view .result-bar .icon-btn[title="返回列表"]')
    await waitFor(() => has('.transcribe-view .list'), 5000, '回到转写列表')
  }

  if (process.env.VD_SMOKE_MODELS === join(outDir, 'fresh-models')) {
    await step('转写：首次联网下载单个模型', async () => {
      const initial = transcribe.state()
      assert(initial.models.every(m => !m.ready && !m.received && !m.downloading), '必须从空模型目录开始')
      if (process.env.VD_SMOKE_AI_MODEL === '1') {
        browser.send('show-view', 'ai')
        const ai = await ui("window.api.invoke('ai.change','start',0)")
        try {
          const dir = app.getPath('userData')
          const file = (await fs.readdir(dir)).find(n => /^ai-[a-f0-9]+\.token$/.test(n))!
          const secret = await fs.readFile(join(dir,file),'utf8')
          const call = (name:string) => fetch(ai.url+'/api/v1/tools/'+name,{
            method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
            body:JSON.stringify({id:'whisper-tiny'})
          })
          const grant = async (enabled:boolean) => {
            await click('[data-permission=extensions] [data-mode='+(enabled?'allow':'off')+']')
            await waitFor(async () => (await ui("window.api.invoke('ai.state')")).extensionsAllowed === enabled,3000,'变更下载权限')
          }
          const current = () => transcribe.state().models.find(m => m.id === 'whisper-tiny')!
          await waitFor(() => has('[data-permission=extensions]'),5000,'拓展授权开关')
          assert(!(await call('model_download')).ok,'未授权禁止下载')
          await grant(true)
          assert((await call('model_download')).ok,'授权下载')
          await waitFor(async () => current().received > 0 && await has('.ai-model-progress'),60000,'AI 下载进度')
          await grant(false)
          await waitFor(() => !current().downloading,5000,'撤销暂停')
          assert(!current().ready && !(await call('model_resume')).ok,'撤销后禁止继续')
          await grant(true)
          assert((await call('model_resume')).ok,'恢复下载')
          await waitFor(() => current().error || current().ready,240000,'模型校验')
          assert((await call('model_select')).ok,current().error || '切换已下载模型')
        } finally {
          await ui("window.api.invoke('ai.change','stop')")
        }
      } else {
        browser.send('show-view', 'extensions')
        await waitFor(() => has('.extension-settings'),3000,'拓展页')
        await click('.extension-settings')
        const row = '[data-model="whisper-tiny"] '
        await waitFor(() => has(row + '.fa-download'), 5000, '设置页下载按钮')
        assert(!/ffmpeg/i.test(await text('.settings-view .group')), '空模型目录只提示下载模型')
        await click(row + 'button')
        await waitFor(() => has(row + 'progress'), 10000, '模型下载进度条')
        await waitFor(() => {
          const model = transcribe.state().models.find(m => m.id === 'whisper-tiny')
          return model?.error || model?.ready
        }, 285000, '模型下载和校验')
      }
      const state = transcribe.state()
      const target = state.models.find(m => m.id === 'whisper-tiny')
      assert(target?.ready && state.selectedModel === target.id, target?.error || '未自动选中下载的模型')
      assert(state.models.every(m => m.id === 'whisper-tiny' || !m.received), '不应同时下载其他模型')
      return state.decoder ?? '未找到解码器'
    }, 310000)
  }

  await step('转写：解码程序、识别引擎与模型都已就绪', async () => {
    const state = transcribe.state()
    assert(state.canDecode, `转写功能不可用：解码程序 ${state.decoder ?? '没有'}`)
    assert(/ffmpeg/i.test(state.decoder ?? ''), `解码程序的说明「${state.decoder}」`)
    for (const id of ['sensevoice', 'whisper-tiny']) {
      assert(state.models.find((model) => model.id === id)?.ready, `模型 ${id} 没有准备好（请先运行 npm run setup:fixtures）`)
    }
    return `${state.decoder}；${state.models.length} 个模型可选`
  })

  await step('转写：缺少模型只提示，手动下载仅获取所选模型', async () => {
    const spec = await json(`${B}/__fake-model`)
    const root = join(outDir, 'manual-models')
    const manager = new TranscribeManager({
      store: new ModelStore(root, {
        catalog: [{ ...spec, id: 'sensevoice' }, { ...spec, id: 'whisper-tiny' }],
        sources: [`${B}/models/source-b`]
      }),
      http,
      decoderPath: () => null,
      decoderLabel: () => null,
      workRoot: join(outDir, 'manual-work'),
      stateFile: join(outDir, 'manual-state.json'),
      onState: () => undefined,
      onJob: () => undefined
    })
    try {
      await http.get(`${B}/__reset`)
      let message = ''
      try { manager.startFile('test.mp4') } catch (err) { message = String(err) }
      assert(message.includes('设置') && !manager.state().jobs.length, '缺模型时应引导设置，且不创建任务')
      assert(!(await hits('/models/')).length, '未点击下载时不能联网取模型')
      const pending = manager.downloadModel('whisper-tiny')
      assert(manager.state().models.some((m) => m.id === 'whisper-tiny' && m.downloading), '应显示所选模型进度')
      let blocked = false
      try { manager.deleteModel('whisper-tiny') } catch (err) { blocked = String(err).includes('正在下载') }
      assert(blocked, '下载过程中不可删除')
      await manager.downloadModel('whisper-tiny')
      manager.pauseModel('whisper-tiny')
      await pending
      assert(!manager.state().models.some((m) => m.downloading), '暂停后仍在下载')
      await manager.downloadModel('whisper-tiny')
      const state = manager.state()
      assert(state.models.filter((m) => m.ready).length === 1 && state.selectedModel === 'whisper-tiny', '仅下载并选中所需模型')
      await manager.downloadModel('sensevoice')
      manager.deleteModel('whisper-tiny')
      assert(manager.state().selectedModel === 'sensevoice', '自动切换到剩余模型')
      manager.deleteModel('sensevoice')
      assert(manager.state().models.every(m => !m.ready && !m.received), '删除后应清空进度')
      await manager.downloadModel('whisper-tiny')
      assert(manager.state().models.some(m => m.id === 'whisper-tiny' && m.ready), '删除后可重新下载')
      return message
    } finally {
      manager.shutdown()
    }
  })

  await step('转写：模型下载——换源、断点续传、按字节数校验', async () => {
    const spec = await json(`${B}/__fake-model`)
    const total = spec.files.reduce((n: number, file: { size: number }) => n + file.size, 0) as number
    const root = join(outDir, 'model-store')
    const store = new ModelStore(root, { sources: [`${B}/models/source-a`, `${B}/models/source-b`], catalog: [spec] })
    assert(!store.status('fake').ready, '还没下载时不应该就绪')
    await http.get(`${B}/__reset`)
    const progress: number[] = []
    await store.download('fake', (received) => progress.push(received), new AbortController().signal)
    assert(store.status('fake').ready, '下载完成后应该就绪')
    assert(progress.length >= 2 && progress[progress.length - 1] === total, `进度应该一路报到 ${total}，实际 ${progress.join(', ')}`)
    const statuses = (await hits('/models/')).map((entry) => entry.status)
    assert(statuses.includes(404), `第一个源应该返回 404：${statuses.join(' → ')}`)
    assert(statuses.includes(206), `断开后应该带 Range 续传：${statuses.join(' → ')}`)
    // 内容逐字节正确：服务器按下标生成这份数据，续传回来的每一字节都要对得上。
    const bin = await fs.readFile(join(root, 'fake', 'model.bin'))
    assert(bin.every((byte, i) => byte === ((i * 31 + (i >> 8)) & 0xff)), '续传后的文件内容不对')
    assert((await fs.readFile(join(root, 'fake', 'tokens.txt'), 'utf8')) === '<unk> 0', 'tokens.txt 的内容不对')
    // 已经齐全时再下载一次：什么都不用再取。
    await store.download('fake', () => undefined, new AbortController().signal)
    assert((await hits('/models/')).length === statuses.length, '模型已经齐全时不应该再下载')
    return `请求 ${statuses.join(' → ')}`
  })

  await step('转写：限定时间段验证音频、字节范围和分片', async () => {
    const range={start:4.25,end:8.75}
    let invalid=false
    try{transcribe.startFile(speechFile('lecture.mp4'),{start:8,end:5})}catch{invalid=true}
    assert(invalid,'倒置区间必须拒绝')
    const results:string[]=[]
    const checkClip=async (id:string,label:string)=>{
      const job=await waitJob(id,['done','error','cancelled'],40000,label)
      assert(job.status==='done',label+' '+job.error)
      assert(Math.abs(job.duration-4.5)<0.05,label+' 时长 '+job.duration)
      assert(job.segments.length>0&&job.segments.every(s=>s.start>=range.start&&s.end<=range.end+0.001),label+' 原时间戳越界或无内容')
      assert(!job.usedTempFile,label+' 不应落盘整段视频')
      results.push(label+' '+job.duration.toFixed(2)+' 秒 '+textOf(job).slice(0,26))
    }
    await checkClip(transcribe.startFile(speechFile('lecture.mp4'),range).id,'本地')
    const video=(kind:string,url:string)=>({kind,url:B+url,name:'片段测试',duration:14,drm:false} as VideoItem)
    await http.get(B+'/__reset')
    await checkClip(transcribe.startVideo(video('file','/asr/lecture.mp4'),A,undefined,range).id,'直链')
    const parts=await hits('/asr/lecture.mp4')
    const bytes=parts.reduce((n,r)=>n+Number(r.contentLength),0)
    const total=(await fs.stat(speechFile('lecture.mp4'))).size
    assert(parts.length>0&&parts.every(p=>p.status===206)&&bytes<total,'应只按范围读取 MP4，实际 '+bytes+'/'+total)
    results.push(bytes+'/'+total+' 字节')
    await checkClip(transcribe.startVideo(video('hls','/fixtures/asr-hls/master.m3u8'),A,undefined,range).id,'HLS')
    const low=(await hits('/asr-hls/low/')).filter(r=>r.path.endsWith('.ts'))
    assert(low.length===2&&low.every(r=>/seg[12]\.ts$/.test(r.path)),'HLS 仅取中间两片')
    results.push('HLS '+low.map(r=>r.path.split('/').pop()).join(','))
    await checkClip(transcribe.startVideo(video('dash','/fixtures/asr-dash/manifest.mpd'),A,undefined,range).id,'DASH')
    const audio=await hits('/asr-dash/a1/')
    assert(audio.length===3&&audio.every(r=>/(init\.mp4|seg00[23]\.m4s)$/.test(r.path)),'DASH 仅取初始化段和中间两片')
    results.push('DASH '+audio.map(r=>r.path.split('/').pop()).join(','))
    assert(!(await hits('/asr-dash/v1/')).length,'不读取视频轨')
    browser.showView('videos')
    await open(A+'/fixtures/ai.html')
    const item=await waitFor(()=>items().find(v=>v.url.endsWith('/asr/lecture-faststart.mp4')),8000,'在线录音')
    const card=cardOf(item.id)
    await waitFor(()=>has(card+' .speech-range input'),4000,'转写区间选项')
    await click(card+' .speech-range input')
    await type(card+' [aria-label="转写开始时间"]','00:04.25')
    await type(card+' [aria-label="转写结束时间"]','8.75')
    await click(card+' .btn-transcribe')
    const uiJob=await waitFor(()=>transcribe.state().jobs.find(j=>j.source===item.url && j.range?.start===4.25),5000,'界面限定时间')
    await checkClip(uiJob.id,'界面')
    return results.join('；')
  },160000,noSpeech)

  await step('转写：本地 MP4（索引在开头）——数据只在内存里流过', async () => {
    const before = await folderListing(downloadDir)
    const job = transcribe.startFile(speechFile('lecture-faststart.mp4'))
    const result = await expectTranscript(job.id, ENGLISH, '索引在开头的 MP4')
    assert(!result.usedTempFile, '索引在开头的 MP4 应该直接从管道里读，不需要临时文件')
    assert(Math.abs(result.duration - lectureSeconds) < 1.5, `音频时长 ${result.duration.toFixed(1)} 秒，应为 ${lectureSeconds}`)
    assert(result.segments.length >= 1, `至少应该有一句，实际 ${result.segments.length} 句`)
    assert(result.segments[0].start < 0.6, `第一句应该从音频开头附近开始，实际 ${result.segments[0].start} 秒`)
    assert((await folderListing(downloadDir)) === before, '下载文件夹里不应该多出任何文件')
    return `${result.segments.length} 句，${result.duration.toFixed(1)} 秒：${textOf(result).slice(0, 70)}`
  }, 90000, noSpeech)

  await step('转写：本地 MP4（索引在末尾）——管道里读不了，先存临时文件，读完即删', async () => {
    const job = transcribe.startFile(speechFile('lecture.mp4'))
    const result = await expectTranscript(job.id, ENGLISH, '索引在末尾的 MP4')
    assert(result.usedTempFile, '索引在末尾的 MP4 应该走「先存临时文件」这条路')
    return `${result.segments.length} 句，${result.duration.toFixed(1)} 秒`
  }, 90000, noSpeech)

  await step('转写：中文', async () => {
    const job = transcribe.startFile(speechFile('lecture-zh.mp4'))
    const result = await expectTranscript(job.id, CHINESE, '中文')
    assert(result.segments.length >= 3, `中文讲座句间停顿够长，应该按句切成几段，实际 ${result.segments.length} 句`)
    return `${result.segments.length} 句：${textOf(result)}`
  }, 90000, noSpeech)

  await step('转写：切换识别模型（Whisper tiny），再切回来', async () => {
    transcribe.selectModel('whisper-tiny')
    assert(transcribe.state().selectedModel === 'whisper-tiny', '选中的模型没有变')
    // Whisper 不会自己判断语言（传 auto 会让引擎直接终止进程），这里指明是英语。
    transcribe.selectLanguage('en')
    assert(transcribe.state().language === 'en', '语言没有切换成英语')
    const job = transcribe.startFile(speechFile('lecture-faststart.mp4'))
    const result = await waitJob(job.id, ['done', 'error', 'cancelled'], 150000, 'Whisper 转写结束')
    assert(result.status === 'done' && result.model === 'whisper-tiny', `状态 ${result.status}，模型 ${result.model}（${result.error ?? ''}）`)
    // tiny 是最小的一档，拼写可能有出入，只核对这两个关键词。
    const lower = textOf(result).toLowerCase()
    assert(lower.includes('equation') && lower.includes('approximation'), `Whisper tiny 的结果：${textOf(result)}`)
    transcribe.selectModel('sensevoice')
    transcribe.selectLanguage('zh')
    await waitFor(() => transcribe.state().selectedModel === 'sensevoice', 5000, '切回 SenseVoice')
    return textOf(result).slice(0, 90)
  }, 180000, noSpeech)

  await step('转写：网页上的多码率 HLS——经视频卡片按钮，只取最低码率，不保存视频', async () => {
    await open(`${A}/fixtures/asr.html`)
    const master = await waitFor(
      () => items().find((item) => item.url.endsWith('/asr-hls/master.m3u8') && !item.probing),
      15000,
      '识别出 HLS',
      async () => brief(items())
    )
    assert(master.kind === 'hls' && master.qualities.length === 2, `主清单应解析出两档：${master.qualities.map((q) => q.label).join(' | ')}`)
    const before = await folderListing(downloadDir)
    await http.get(`${B}/__reset`)
    browser.showView('videos')
    await waitFor(() => has(`${cardOf(master.id)} .btn-transcribe:not([disabled])`), 5000, '卡片上的转写按钮可用')
    await click(`${cardOf(master.id)} .btn-transcribe`)
    await waitFor(() => has('.transcribe-view .result .segments'), 5000, '跳到转写页并打开这条记录')
    const info = await waitFor(() => transcribe.state().jobs.find((job) => job.source === master.url), 5000, '转写记录出现')
    const result = await expectTranscript(info.id, ENGLISH, '网页上的 HLS')
    const low = (await hits('/asr-hls/low/')).filter((entry) => entry.path.endsWith('.ts'))
    const high = (await hits('/asr-hls/high/')).filter((entry) => entry.path.endsWith('.ts'))
    assert(low.length === 4, `应该只下载低码率的 4 个分片，实际 ${low.length} 个`)
    assert(high.length === 0, `不应该下载高码率的分片，实际 ${high.length} 个`)
    assert((await folderListing(downloadDir)) === before, '下载文件夹里不应该多出任何文件')
    await waitFor(async () => (await text('.transcribe-view .result .segments')).includes('Schrodinger'), 5000, '界面显示识别结果')
    await screenshot('18-transcribe-result.png')
    return `低码率 4 个分片、高码率 0 个；${result.segments.length} 句`
  }, 90000, noSpeech)

  await step('转写：加密的 HLS', async () => {
    const target = await waitFor(
      () => items().find((item) => item.url.endsWith('/asr-hls/enc/index.m3u8') && !item.probing),
      15000,
      '识别出加密的 HLS',
      async () => brief(items())
    )
    const info = transcribe.startVideo(target, active()!.url)
    const result = await expectTranscript(info.id, ENGLISH, '加密的 HLS')
    return `${result.segments.length} 句`
  }, 90000, noSpeech)

  await step('转写：音视频分离的 DASH 只读取音轨', async () => {
    const manifest = await waitFor(
      () => items().find((item) => item.url.endsWith('/asr-dash/manifest.mpd') && !item.probing),
      15000,
      '识别出 DASH',
      async () => brief(items())
    )
    await http.get(`${B}/__reset`)
    const info = transcribe.startVideo(manifest, active()!.url)
    const result = await expectTranscript(info.id, ENGLISH, 'DASH')
    const audio = (await hits('/asr-dash/a1/')).filter((entry) => entry.status === 200)
    const video = (await hits('/asr-dash/v1/')).filter((entry) => entry.path.endsWith('.m4s'))
    assert(audio.length === 5, `应该读取音轨的初始化段和 4 个分片，实际 ${audio.length} 个`)
    assert(video.length === 0, `不应该读取视频轨的分片，实际 ${video.length} 个`)
    assert(!result.usedTempFile, 'fMP4 从管道里就能读，不应该再存临时文件重读一遍')
    return `音轨 5 个请求、视频轨 0 个；${result.segments.length} 句`
  }, 90000, noSpeech)

  await step('转写：停止与重试——停止时保留已识别的内容，重试后完成', async () => {
    const target = registry.adopt(activeWc()!.id, `${B}/asr/lecture-faststart.mp4?speed=12000`)
    assert(target, '无法登记测试地址')
    const info = transcribe.startVideo(target, active()!.url)
    await waitJob(info.id, ['running'], 10000, '开始转写')
    await backToList()
    await waitFor(() => has(`.transcribe-view .job[data-id="${info.id}"]`), 5000, '列表里出现这条记录')
    await click(`.transcribe-view .job[data-id="${info.id}"]`)
    await waitFor(() => has('.transcribe-view .result .live'), 5000, '显示进行中的状态')
    await sleep(600)
    await screenshot('20-transcribe-running.png')
    await click('.transcribe-view .result-bar .btn[title^="停止"]')
    const stopped = await waitJob(info.id, ['cancelled'], 10000)
    assert(!stopped.error, `停止不算出错：${stopped.error ?? ''}`)
    assert(!existsSync(join(workRoot, info.id)), '停止后应该清掉临时文件')
    await waitFor(async () => (await text('.transcribe-view .result-bar .meta')).includes('已取消'), 5000, '界面显示已取消')
    transcribe.control('retry', info.id)
    await expectTranscript(info.id, ENGLISH, '重试')
    await backToList()
    await screenshot('19-transcribe-list.png')
    return `停止时已识别 ${stopped.segments.length} 句，重试后完成`
  }, 120000, noSpeech)

  await step('转写：导出文本和字幕', async () => {
    const job = transcribe.state().jobs.find((item) => item.status === 'done' && item.segmentCount >= 2)
    assert(job, '没有已完成的转写可供导出')
    assert(toText([{ start: 6001, end: 6002, text: '测试' }]) === '[100:01] 测试', '百分钟后时间不能归零')
    const txt = join(outDir, 'transcript.txt')
    const srt = join(outDir, 'transcript.srt')
    await transcribe.exportFile(job.id, 'txt', txt)
    await transcribe.exportFile(job.id, 'srt', srt)
    const text = (await fs.readFile(txt, 'utf8')).split('\n')
    assert(text.length >= 2 && text.every((line) => /^\[\d+:\d\d\] \S/.test(line)), `文本每一行都该是「[分:秒] 内容」：${text[0]}`)
    const cues = (await fs.readFile(srt, 'utf8')).split('\n\n').filter((block) => block.trim())
    assert(cues.length >= 3, `至少 3 条字幕，实际 ${cues.length}`)
    const first = cues[0].split('\n')
    assert(first[0] === '1' && /^00:00:0\d,\d{3} --> /.test(first[1]), `字幕的编号和时间格式不对：${cues[0]}`)
    assert(cues.every((cue) => cue.split('\n').slice(2).join('\n').trim().length <= 42), '每条字幕不该超过 42 个字')
    return `文本 ${text.length} 行，字幕 ${cues.length} 条`
  }, 30000, noSpeech)

  await step('转写：下载中文视频后从下载记录转写', async () => {
    const task = await downloadUrl(`${B}/asr/lecture-zh.mp4`, { name: '中文课程' })
    const file = await expectFile(task, 'lecture-zh.mp4', '中文课程下载', /^中文课程\.mp4$/)
    const info = (await ui(`window.api.invoke('transcribe.startDownload', ${task.id})`)) as TranscribeJob
    assert(info.source === file, '转写来源应为下载完成的文件')
    const result = await expectTranscript(info.id, CHINESE, '中文课程下载后转写')
    return textOf(result)
  }, 160000, noSpeech)

  await step('转写：已下载的文件直接转写（路径里有中文）', async () => {
    const target = registry.adopt(activeWc()!.id, `${B}/asr/lecture-faststart.mp4`)
    assert(target, '无法登记测试地址')
    const task = downloads.add(registry.toItem(target), active()!.url, { name: 'lecture-for-transcribe' })
    const file = await expectFile(await waitTask(task.id, FINISHED, 60000), 'lecture-faststart.mp4', '为转写准备的下载', /^lecture-for-transcribe\.mp4$/)
    // 走界面用的那条路：按下载任务的编号发起转写。
    const info = (await ui(`window.api.invoke('transcribe.startDownload', ${task.id})`)) as TranscribeJob
    assert(info.source === file, `来源应该是已下载的那个文件：${info.source}`)
    const result = await expectTranscript(info.id, ENGLISH, '已下载的文件')
    await backToList()
    await waitFor(() => has(`.transcribe-view .job[data-id="${info.id}"]`), 5000, '列表里出现这条记录')
    return `${result.segments.length} 句`
  }, 120000, noSpeech)

  await step('转写：结果保存后重新加载还在', async () => {
    const doneJobs = transcribe.state().jobs.filter((job) => job.status === 'done')
    assert(doneJobs.length >= 3, `应该已有至少 3 条完成的记录，实际 ${doneJobs.length}`)
    const stateFile = join(env('VD_SMOKE_USERDATA'), 'transcripts.json')
    const savedOnDisk = async (): Promise<boolean> => {
      if (!existsSync(stateFile)) return false
      const data = JSON.parse(await fs.readFile(stateFile, 'utf8')) as { jobs?: Array<{ id: string; segments?: unknown[] }> }
      // 结果是延迟写盘的，要等到每条记录的句数都和内存里的一致。
      return doneJobs.every((job) => data.jobs?.some((item) => item.id === job.id && item.segments?.length === job.segmentCount))
    }
    await waitFor(savedOnDisk, 5000, '结果写入磁盘')
    const original = transcribe.load(doneJobs[0].id)!
    const reloaded = new TranscribeManager({
      store: new ModelStore(join(outDir, 'unused-models')),
      http,
      decoderPath: () => null,
      decoderLabel: () => null,
      workRoot: join(outDir, 'unused-work'),
      stateFile,
      onState: () => undefined,
      onJob: () => undefined
    })
    let count = 0
    try {
      const job = reloaded.load(original.id)
      assert(
        job && job.segments.length === original.segments.length && textOf(job) === textOf(original),
        `重新加载后逐句内容应该完全一致：磁盘上 ${job?.segments.length ?? '无'} 句，内存里 ${original.segments.length} 句`
      )
      assert(reloaded.state().selectedModel === transcribe.state().selectedModel, '选中的模型没有保存')
      count = reloaded.state().jobs.length
    } finally {
      reloaded.shutdown()
    }
    return `${count} 条记录，${original.segments.length} 句逐字一致`
  })

  const picker = () => webContents.getAllWebContents().find(wc => !wc.isDestroyed() &&
    wc.getURL().startsWith('data:text/html') && wc.getTitle() === 'CourseNeedMe 登录账号')
  const pickerUi = async (code: string) => {
    const wc = await waitFor(() => picker(), 4000, '独立的账号选择器')
    await waitFor(() => wc.executeJavaScript("!!document.querySelector('main')"), 3000, '账号列表加载')
    return wc.executeJavaScript(code)
  }
  const pickerClick = async (selector: string) => {
    const point = await pickerUi(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: Math.round(r.left + 14), y: Math.round(r.top + r.height / 2) }
    })()`)
    const wc = picker()!
    wc.focus()
    for (const type of ['mouseDown', 'mouseUp'] as const)
      wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    await sleep(120)
  }
  const pick = async (name: string) => {
    const index = await pickerUi(`Array.from(document.querySelectorAll('.account')).findIndex(button =>
      button.querySelector('span').textContent === ${JSON.stringify(name)})`)
    assert(index >= 0, '列表中应存在目标账号')
    await pickerClick('.account:nth-child(' + (index + 1) + ')')
    await waitFor(() => !picker(), 3000, '选中后收起')
    await sleep(250)
  }
  await step('登录提示：登录后确认、拒绝、失败与临时填充', async () => {
    const loginPage = A + '/fixtures/login.html'
    const normal = browser.newTab()
    const wc = normal.wc
    const hit = async (selector: string) => {
      win.focus()
      wc.focus()
      await sleep(100)
      const point = await wc.executeJavaScript(`(() => {
        const r = document.querySelector('${selector}').getBoundingClientRect()
        return { x: Math.round(r.x + 8), y: Math.round(r.y + 8) }
      })()`)
      for (const type of ['mouseDown', 'mouseUp'] as const)
        wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    }
    const enter = async () => {
      await open(loginPage, 400)
      await hit('#account')
      await wc.insertText('demo')
      await hit('#secret')
      await wc.insertText('dummy-test')
      assert(!(await has('.login-offer')), '输入时不能提示')
    }
    await open(loginPage, 400)
    assert(!settings.get().passwordManagerEnabled, '默认不开启密码管理')
    await hit('#secret')
    assert(await pickerUi("!!document.querySelector('.consent') && !document.querySelector('input')"), '密码框旁先显示授权')
    await pickerClick('.consent')
    await waitFor(() => settings.get().passwordManagerEnabled, 5000, '在密码框旁授权')
    assert(await pickerUi("!!document.querySelector('input[type=password]') && !document.querySelector('.consent')"), '开启后原地进入面板')
    await pickerClick('header button')
    await enter()
    await wc.executeJavaScript("document.forms[0].action='/fixtures/login.html?failed'")
    await hit('button')
    await waitFor(() => normal.url.endsWith('?failed') && !normal.isLoading, 5000, '失败后回到登录页')
    await sleep(1600)
    assert(!(await has('.login-offer')), '失败不提示')
    await enter()
    await hit('button')
    await waitFor(() => normal.url.endsWith('/session'), 5000, '手动登录成功')
    await sleep(1400)
    assert(!(await has('.login-offer')), '不应再显示要求重新填写的弹窗')
    const prepareNew = async () => {
      await open(loginPage, 400)
      await hit('#secret')
      await pickerClick('input:first-of-type')
      await picker()!.insertText('demo')
      await pickerClick('input[type=password]')
      await picker()!.insertText('temporary-fake')
      await pickerClick('.submit')
      await waitFor(() => wc.executeJavaScript("document.querySelector('#secret').value === 'temporary-fake'"), 5000, '首次直接填充')
    }
    await prepareNew()
    await hit('button')
    await waitFor(() => has('.login-offer'), 5000, '登录后直接确认')
    assert((await text('.login-offer b')) === A, '登录来源')
    assert((await text('.login-offer bdi')) === 'demo', '显示待保存账号')
    assert((await ui("window.api.invoke('password.list')")).length === 0, '确认前不可保存')
    await click('.login-offer .decline')
    await waitFor(async () => !(await has('.login-offer')), 2000, '拒绝保存')
    assert((await ui("window.api.invoke('password.list')")).length === 0, '拒绝不写入')
    await prepareNew()
    await waitFor(() => wc.executeJavaScript("document.querySelector('#secret').value === 'temporary-fake'"), 5000, '临时填充')
    await sleep(200)
    await hit('button')
    await waitFor(() => has('.login-offer'), 5000, '登录后询问')
    assert(!(await has('.login-offer input')), '临时填充后无需再次输入')
    await click('.login-offer .btn-primary')
    await waitFor(() => has('.login-key.saved'), 5000, '确认后写入')
    await open(loginPage, 400)
    await hit('#account')
    await pick('demo')
    await waitFor(() => wc.executeJavaScript("document.querySelector('#secret').value === 'temporary-fake'"), 5000, '再次自动填充')
    browser.send('show-view', 'settings')
    await waitFor(() => has('.password-toggle:checked'), 4000, '设置反映授权')
    await click('.password-toggle')
    await waitFor(() => !settings.get().passwordManagerEnabled, 4000, '设置关闭生效')
    await open(loginPage, 400)
    await hit('#account')
    assert(await pickerUi("!!document.querySelector('.consent') && !document.querySelector('.account')"), '关闭后不显示已保存账号')
    assert((await ui("window.api.invoke('password.list')")).length === 1, '关闭保留已保存记录')
    await pickerClick('header button')
    browser.send('show-view', 'videos')
    await ui(`window.api.invoke('password.list').then(rows => window.api.invoke('password.remove', rows[0].id))`)
    browser.closeTab(normal.id)
    return '失败不提示，登录后可拒绝或确认，已保存项再次填充'
  })

  await step('记住密码：加密保存、点击填充和访问边界', async () => {
    await ui("window.api.invoke('settings.update', { passwordManagerEnabled: true })")
    const loginPage = A + '/fixtures/login.html'
    const normal = browser.newTab()
    const account = 'demo-only@example.invalid'
    const dummy = 'fake-test-' + Date.now()
    const empty = "document.querySelector('#secret').value === ''"
    const filled = `document.querySelector('#account').value === ${JSON.stringify(account)} &&
      document.querySelector('#secret').value === ${JSON.stringify(dummy)}`
    const hit = async (selector = '#account') => {
      const wc = activeWc()!
      win.focus()
      wc.focus()
      await sleep(100)
      const point = await wc.executeJavaScript(`(() => {
        const r = document.querySelector('${selector}').getBoundingClientRect()
        return { x: Math.round(r.x + 10), y: Math.round(r.y + r.height / 2) }
      })()`)
      for (const type of ['mouseDown', 'mouseUp'] as const) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
      await sleep(350)
    }
    await open(loginPage, 400)
    await waitFor(() => has('.login-key'), 4000, '钥匙入口')
    await click('.login-key')
    await type('.login-panel input:first-of-type', account)
    await type('.login-panel input[type=password]', dummy)
    await click('.login-panel .btn-primary')
    await waitFor(() => has('.login-key.saved'), 5000, '加密保存')
    await waitFor(() => normal.wc.executeJavaScript(filled), 4000, '保存后首次填充')
    const raw = await fs.readFile(join(app.getPath('userData'), 'passwords.sqlite'))
    assert(!raw.includes(dummy) && !raw.includes(account), '数据库不应含明文账号密码')
    await open(loginPage + '?again', 350)
    await normal.wc.executeJavaScript("document.querySelector('#account').click()")
    await sleep(300)
    assert(await normal.wc.executeJavaScript(empty), '页面脚本不能触发填充')
    await hit()
    assert(await normal.wc.executeJavaScript(empty), '未选择时不应写入密码')
    await pick(account)
    assert(await normal.wc.executeJavaScript(filled), '再次访问并点击账号框应自动填充')
    assert(normal.url.endsWith('?again'), '不应自动提交')
    await click('.login-key')
    await type('.login-panel input:first-of-type', 'demo-two')
    await type('.login-panel input[type=password]', 'dummy-two')
    await click('.login-panel .btn-primary')
    await waitFor(async () => !(await has('.login-panel')), 5000, '添加第二个账号')
    await hit('#secret')
    assert(await pickerUi("document.querySelectorAll('.account').length === 2"), '同站两个账号均可选择')
    await pick('demo-two')
    assert(await normal.wc.executeJavaScript("document.querySelector('#account').value==='demo-two' && document.querySelector('#secret').value==='dummy-two'"), '切换账号和密码')
    await hit()
    await pick(account)
    assert(await normal.wc.executeJavaScript(filled), '切回原账号')
    await ui(`window.api.invoke('password.save', '${A}', 'demo-two', 'dummy-updated')`)
    assert((await ui("window.api.invoke('password.list')")).length === 2, '更新同名账号不重复')
    await hit('#secret')
    await pick('demo-two')
    assert(await normal.wc.executeJavaScript("document.querySelector('#secret').value==='dummy-updated'"), '更新密码生效')
    await ui(`window.api.invoke('password.list').then(rows => window.api.invoke('password.remove', rows.find(row => row.username === 'demo-two').id))`)
    await open(loginPage + '?script', 350)
    await normal.wc.executeJavaScript(`document.body.innerHTML = '<main><input id="account"><input id="secret" type="password"><input placeholder="验证码"><button>登 录</button></main>'; true`)
    await hit()
    await pick(account)
    assert(await normal.wc.executeJavaScript(filled), '独立脚本登录框也可填充')
    await open(loginPage + '?unsafe', 350)
    await normal.wc.executeJavaScript(`document.forms[0].action = '${B}/session'`)
    await hit()
    assert(await normal.wc.executeJavaScript(empty), '不能向跨站提交表单填充')
    await normal.wc.executeJavaScript("document.forms[0].action='/session'; document.forms[0].method='get'")
    await hit()
    assert(await normal.wc.executeJavaScript(empty), 'GET 表单不能填充')
    await normal.wc.executeJavaScript("document.forms[0].method='post'; document.querySelector('#secret').autocomplete='new-password'")
    await hit()
    assert(await normal.wc.executeJavaScript(empty), '新密码框不能填充')
    await normal.wc.executeJavaScript("document.querySelector('#secret').autocomplete='current-password'; document.querySelector('#secret').value='edited'")
    await hit()
    assert(await normal.wc.executeJavaScript("document.querySelector('#secret').value==='edited'"), '保留已有输入')
    const hidden = browser.newTab(undefined, { incognito: true })
    await open(loginPage, 400)
    await hit()
    assert(!picker() && !(await has('.login-key')) && await hidden.wc.executeJavaScript(empty), '无痕页不应显示或填充')
    browser.closeTab(hidden.id)
    await open(loginPage.replace('127.0.0.1', 'localhost'), 400)
    await hit()
    assert(!picker() && !(await has('.login-key')) && await normal.wc.executeJavaScript(empty), '禁止其他来源读取')
    browser.send('show-view', 'settings')
    await waitFor(() => has('.remove-login'), 4000, '已保存网站列表')
    await click('.remove-login')
    await click('.forget')
    await waitFor(async () => !(await has('.remove-login')), 4000, '删除密码')
    await open(loginPage, 350)
    await hit()
    assert(await normal.wc.executeJavaScript(empty), '删除后不能填充')
    browser.toggleHistory()
    browser.closeTab(normal.id)
    browser.send('show-view', 'videos')
    return '账号及密码框选择、多账号切换、同名更新、隔离与删除均通过'
  })

  await step('本地存储：localhost 地址、Cookie、localStorage 与 sessionStorage', async () => {
    const local = 'localhost:' + new URL(A).port + '/fixtures/empty.html'
    const target = 'http://' + local
    assert(browser.resolveInput(local) === target, 'localhost 默认使用 HTTP')
    assert(browser.resolveInput('127.0.0.1:3000') === 'http://127.0.0.1:3000', 'IPv4 回环')
    assert(browser.resolveInput('[::1]:3000') === 'http://[::1]:3000', 'IPv6 回环')
    assert(browser.resolveInput('https://localhost:3443') === 'https://localhost:3443', '显式 HTTPS')
    assert(browser.resolveInput('example.org:8443') === 'https://example.org:8443', '外部域名保留 HTTPS')
    const first = browser.newTab()
    await waitFor(() => first.wc.executeJavaScript("!!document.querySelector('.search input')"), 5000, '新标签页搜索')
    await first.wc.executeJavaScript(`(() => {
      const box = document.querySelector('.search input')
      box.value = '${local}'
      box.dispatchEvent(new Event('input', {bubbles:true}))
      box.form.requestSubmit()
    })()`).catch(() => {})
    await waitFor(() => first.wc.getURL() === target && first.title === '空白页', 8000, '从搜索框打开 localhost')
    await first.wc.executeJavaScript("localStorage.setItem('demo','local'); sessionStorage.setItem('demo','tab'); document.cookie='demo=shared; Path=/'")
    const shared = "document.cookie.includes('demo=shared') && localStorage.getItem('demo')==='local'"
    const reloaded = new Promise<void>(resolve => first.wc.once('did-finish-load', () => resolve()))
    first.wc.reload()
    await reloaded
    await waitFor(() => !first.wc.isLoading() && first.wc.executeJavaScript(shared + " && sessionStorage.getItem('demo')==='tab'"), 6000, '刷新保留')
    const second = browser.newTab()
    await open(local, 350)
    assert(second.wc.getURL() === target && await second.wc.executeJavaScript(shared + " && !sessionStorage.getItem('demo')"), '同源共享 Cookie 与 localStorage，sessionStorage 按标签页独立')
    const privateTab = browser.newTab(undefined, {incognito:true})
    await open(local, 350)
    assert(await privateTab.wc.executeJavaScript("!document.cookie.includes('demo=shared') && !localStorage.getItem('demo')"), '无痕隔离')
    browser.closeTab(privateTab.id)
    browser.closeTab(second.id)
    browser.closeTab(first.id)
    return '两个入口打开 HTTP localhost，刷新、同源和无痕隔离通过'
  })

  await step('地址建议：去重、键盘选择、点击、清除和无痕隔离', async () => {
    const url = A + '/fixtures/empty.html?hint-test='
    const normal = browser.newTab()
    await open(url + 'one', 300)
    await open(url + 'two', 300)
    await open(url + 'one', 300)
    const field = '.omnibox-input'
    const query = async (value: string) => {
      await waitFor(async () => {
        win.focus()
        win.webContents.focus()
        await ui("document.querySelector('.omnibox-input').focus()")
        return has('.omnibox.focused')
      }, 4000, '地址栏焦点')
      await type(field, value)
    }
    await normal.wc.executeJavaScript("document.title='Course Test'")
    await waitFor(() => browser.history.suggest('c').some(row => row.url === url + 'one'), 4000, '单字母标题匹配')
    win.focus()
    normal.wc.focus()
    normal.wc.sendInputEvent({ type: 'keyDown', keyCode: 'L', modifiers: ['control'] })
    normal.wc.sendInputEvent({ type: 'keyUp', keyCode: 'L', modifiers: ['control'] })
    await waitFor(() => has('.omnibox.focused'), 3000, 'Ctrl+L 切换到地址栏')
    await sleep(120)
    for (const type of ['keyDown', 'char', 'keyUp'] as const) {
      win.webContents.sendInputEvent({ type, keyCode: 'c' })
    }
    await waitFor(() => ui(`document.querySelector('.omnibox-input').value === 'c' && !!document.querySelector('.suggestion[title$="=one"]')`), 4000, '输入单个 c 出现联想')
    await query('HINT-TEST')
    await waitFor(() => ui("document.querySelectorAll('.suggestion').length === 2"), 4000, '地址去重')
    await waitFor(async () => normal.view.getBounds().y >= Math.floor(await ui("document.querySelector('#address-suggestions').getBoundingClientRect().bottom")), 4000, '原生视图避开建议')
    await press(field, 'Escape')
    assert(!(await has('.suggestion')), 'Esc 收起')
    await query('hint-test')
    await waitFor(() => has('.suggestion'), 4000, '重新展开')
    await press(field, 'ArrowDown')
    await press(field, 'ArrowDown')
    await ui("document.querySelector('.omnibox').requestSubmit()")
    await waitFor(() => normal.url === url + 'two' && !normal.isLoading, 5000, '键盘打开记录')
    await normal.wc.executeJavaScript("document.title='联想测试'")
    await query('联想')
    await waitFor(() => has('.suggestion'), 4000, '中文标题')
    await query('hint-test=one')
    await waitFor(() => has('.suggestion'), 4000, '网址')
    await click('.suggestion')
    await waitFor(() => normal.url === url + 'one' && !normal.isLoading, 5000, '点击打开记录')
    const privateTab = browser.newTab(undefined, { incognito: true })
    try {
      await waitFor(async () => !privateTab.wc.isLoading() && await has('.private-label') &&
        await privateTab.wc.executeJavaScript("!!document.querySelector('.search input')"), 5000, '无痕新标签页就绪')
      await query('hint-test')
      await sleep(350)
      assert(!(await has('.suggestion')) && !(await ui("window.api.invoke('history.suggest','hint-test')")).length, '无痕不联想')
    } finally {
      browser.closeTab(privateTab.id)
    }
    await waitFor(async () => !(await has('.private-label')), 5000, '普通状态')
    await query('hint-test')
    await waitFor(() => has('.suggestion'), 4000, '显示建议')
    browser.clearHistory(browser.history.list().filter(row => row.url.startsWith(url)).map(row => row.id))
    await sleep(350)
    assert(!(await has('.suggestion')), '清除后不再提示')
    browser.closeTab(normal.id)
    return '地址联想及隐私验证通过'
  })

  await step('浏览记录：无痕隔离、关闭重置、组合筛选和删除确认', async () => {
    const url = A + '/fixtures/empty.html?history-test='
    browser.newTab()
    await open(url + 'keep', 300)
    const normal = active()!
    await normal.wc.executeJavaScript("localStorage.setItem('mode','normal'); document.cookie='mode=normal'")
    await open(url + 'remove', 300)
    await normal.wc.executeJavaScript("document.title='HistoryMarker'")
    await waitFor(() => browser.history.list().some(row => row.title === 'HistoryMarker'), 5000, '更新标题')
    await click('.private-tab')
    await waitFor(() => active()?.incognito && !active()?.isLoading, 5000, '无痕标签页')
    await open(url + 'secret', 300)
    const first = active()!
    assert(await has('.private-label'), '地址栏显示无痕标识')
    assert(!first.wc.session.isPersistent() && browser.privateHttpFor(first.wc.id)?.browserSession === first.wc.session, '媒体使用无痕会话')
    const clean = "localStorage.getItem('mode') === null && !document.cookie.includes('mode=')"
    assert(await first.wc.executeJavaScript(clean), '不能读取普通页站点数据')
    await first.wc.executeJavaScript("localStorage.setItem('mode','private'); document.cookie='mode=private'")
    const child = browser.newTab(url + 'child', { after: first.id })
    await waitFor(() => child.url === url + 'child' && !child.isLoading, 5000, '子标签页')
    assert(child.incognito && child.wc.session === first.wc.session, '子标签继承无痕状态')
    browser.closeTab(first.id)
    assert(await child.wc.executeJavaScript("localStorage.getItem('mode') === 'private'"), '其他无痕页继续使用该会话')
    browser.closeTab(child.id)
    const fresh = browser.newTab(undefined, { incognito: true })
    await open(url + 'fresh', 400)
    assert(await fresh.wc.executeJavaScript(clean), '最后一个无痕页关闭后清空站点数据')
    browser.closeTab(fresh.id)
    assert(await normal.wc.executeJavaScript("localStorage.getItem('mode') === 'normal'"), '普通会话未受影响')
    const rows = () => browser.history.list().filter(row => row.url.startsWith(url))
    assert(rows().length === 2, '仅记录普通页')
    browser.toggleHistory()
    await waitFor(() => has('.history-view .visit'), 5000, '记录列表')
    await type('.history-view input[type=search]', 'historymarker')
    const period = (value: string) => ui(`(() => {
      const el = document.querySelector('.history-view select')
      el.value = '${value}'
      el.dispatchEvent(new Event('change'))
    })()`)
    await period('custom')
    assert(await has('.clear-history:disabled'), '自定义范围无效时不能删除')
    await type('.history-view label:first-of-type input', '2000-01-01T00:00')
    await type('.history-view label:last-of-type input', '2000-01-01T23:59')
    assert(await has('.clear-history:disabled') && !(await has('.history-view .visit')), '排除时间范围外的记录')
    await type('.history-view label:last-of-type input', '2099-01-01T23:59')
    assert(await has('.history-view .visit'), '自定义时间范围内可匹配')
    await period('1')
    await waitFor(() => has('.visit .open[title$="=remove"]'), 5000, '匹配标题')
    await click('.clear-history')
    assert((await text('.confirm strong')).includes(' 1 '), '仅一条匹配')
    await click('.confirm .btn')
    assert(rows().length === 2, '取消不删除')
    await type('.history-view input[type=search]', 'HISTORY-TEST=REMOVE')
    await click('.clear-history')
    await click('.confirm-delete')
    await waitFor(() => rows().length === 1, 5000, '删除匹配项')
    await normal.wc.executeJavaScript("document.title='changed'")
    await sleep(200)
    assert(rows().length === 1 && rows()[0].url.endsWith('keep'), '保留未匹配项且标题变化不会恢复记录')
    browser.closeTab(normal.id)
    browser.send('show-view', 'videos')
    return '普通与无痕会话隔离，关闭重置，时间与关键词组合清除通过'
  })

  if (process.env.VD_SMOKE_MODELS === join(outDir, 'disposable-models')) {
    await step('转写：设置页取消及确认删除模型', async () => {
      browser.send('show-view', 'extensions')
      await waitFor(() => has('.extension-settings'),3000,'拓展页')
      await click('.extension-settings')
      await waitFor(() => has('.settings-view .delete-model'), 5000, '可删除的模型')
      assert(!(await has('.settings-view .setup')), '已就绪不应显示准备框')
      const row = '[data-model="sensevoice"] '
      await click(row + '.delete-model')
      await click(row + '.cancel-delete')
      assert(await has(row + '.delete-model'), '取消后模型仍可用')
      const count = transcribe.state().jobs.length
      for (const model of transcribe.state().models.filter(m => m.ready)) {
        const prefix = '[data-model="' + model.id + '"] '
        await click(prefix + '.delete-model')
        await click(prefix + '.confirm-delete')
        await waitFor(() => has(prefix + '.fa-download'), 5000, '删除后恢复下载按钮')
      }
      assert(transcribe.state().jobs.length === count, '保留转写记录')
      assert(!/ffmpeg/i.test(await text('.settings-view .group')), '未下载时模型区域不提示解码器')
      browser.send('show-view', 'videos')
    })
  }

  await step('收尾：停止所有任务后没有残留的中间文件', async () => {
    for (const task of downloads.list()) {
      if (!isFinished(task)) downloads.control('cancel', task.id)
    }
    await waitFor(() => downloads.list().every(isFinished), 15000, '所有任务结束')
    for (const job of transcribe.state().jobs) {
      if (job.status === 'waiting' || job.status === 'running') transcribe.control('cancel', job.id)
    }
    await waitFor(
      () => transcribe.state().jobs.every((job) => job.status !== 'waiting' && job.status !== 'running'),
      15000,
      '转写都停了下来'
    )
    for (const task of downloads.list()) {
      if (task.status !== 'completed') downloads.control('remove', task.id)
    }
    const leftovers = async (): Promise<string> => {
      const names = await fs.readdir(tempRoot, { recursive: true }).catch(() => [])
      return names.slice(0, 20).join(', ') || '（空）'
    }
    await waitFor(async () => !existsSync(tempRoot) || (await fs.readdir(tempRoot)).length === 0, 10000, '临时目录清空', leftovers)
    await waitFor(
      async () => !existsSync(workRoot) || (await fs.readdir(workRoot)).length === 0,
      10000,
      '转写的临时目录清空',
      async () => (await fs.readdir(workRoot).catch(() => [])).slice(0, 10).join(', ') || '（空）'
    )
    return '无残留'
  })

  const failed = checks.filter((check) => check.status === 'fail')
  const skipped = checks.filter((check) => check.status === 'skip').length
  const report = {
    passed: checks.length - failed.length - skipped,
    failed: failed.length,
    skipped,
    timestamp: new Date().toISOString(),
    checks,
    downloads: downloads.list().map((task) => ({ name: task.fileName, status: task.status, error: task.error })),
    transcribe: transcribe.state().jobs.map((job) => ({ title: job.title, status: job.status, error: job.error, segments: job.segmentCount }))
  }
  await fs.writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
  await downloads.shutdown()
  process.stdout.write(`\n冒烟测试：${report.passed} 通过，${report.failed} 失败，${report.skipped} 跳过\n`)
  await sleep(400)
  app.exit(failed.length ? 1 : 0)
}
