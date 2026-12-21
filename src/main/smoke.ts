/**
 * 应用内冒烟测试：用 `electron . --smoke` 启动。依赖 tests/run-smoke.mjs 准备的本地测试站点，
 * 通过真实界面、真实网络请求逐项验证，并把截图与报告写入 VD_SMOKE_OUT。
 */
import { app, BrowserWindow, desktopCapturer, screen } from 'electron'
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
    await screenshot('01-newtab.png')
    return `视图 ${Math.round(bounds.width)}×${Math.round(bounds.height)}`
  })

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

  await step('侧边栏：活动栏切换四个页面、收起与展开', async () => {
    const button = '.activity-bar .entry'
    const expanded = viewWidth()
    await click(`${button}:nth-child(2)`)
    await waitFor(() => has('.downloads-view'), 5000, '下载页面')
    await screenshot('03-downloads-empty.png')
    await click(`${button}:nth-child(3)`)
    await waitFor(() => has('.transcribe-view .model-select'), 5000, '转写页面')
    assert((await text('.transcribe-view .view-header h2')) === '转写', '转写页标题')
    // 还没有任何转写：显示引导，以及可以用的识别模型
    assert(await has('.transcribe-view .empty-state'), '没有记录时应显示引导')
    assert(/SenseVoice/.test(await text('.transcribe-view .model-select')), '应能选到 SenseVoice 模型')
    await screenshot('03b-transcribe-empty.png')
    await click(`${button}:nth-child(4)`)
    await waitFor(async () => (await has('.settings-view h2')) && (await has('.settings-view .path')), 5000, '设置页面')
    assert((await text('.settings-view h2')) === '设置', '设置页标题')
    assert((await text('.settings-view .path')).includes('downloads'), '设置页应显示下载目录')
    assert(await ui("document.querySelectorAll('.settings-view [data-model]').length === 6"), '设置中应列出六个模型')
    await screenshot('04-settings.png')

    await click(`${button}:nth-child(1)`)
    await waitFor(() => has('.videos-view .card'), 5000, '视频页面')
    const badge = await text(`${button}:nth-child(1) .badge`)
    assert(badge === '3', `角标应显示 3，实际「${badge}」`)

    // 与 VS Code 一致：再次点击当前页面的图标会收起侧边栏。
    await click(`${button}:nth-child(1)`)
    await waitFor(() => viewWidth() > expanded + 200, 5000, '收起后页面视图变宽')
    const collapsed = viewWidth()
    await click(`${button}:nth-child(1)`)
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
      await manager.downloadModel('whisper-tiny')
      manager.pauseModel('whisper-tiny')
      await pending
      assert(!manager.state().models.some((m) => m.downloading), '暂停后仍在下载')
      await manager.downloadModel('whisper-tiny')
      const state = manager.state()
      assert(state.models.filter((m) => m.ready).length === 1 && state.selectedModel === 'whisper-tiny', '仅下载并选中所需模型')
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
