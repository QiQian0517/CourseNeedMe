import { siteKeys, mediaPermissions } from '../shared/permissions'
import { classicHeaders } from './classicPolicy'
import { mkdirSync, promises as fs } from 'node:fs'
import { trackNetwork } from './automation/network'
import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, Menu, session, type Session } from 'electron'
import { join } from 'node:path'
import type { FfmpegInfo, ToastLevel } from '../shared/types'
import { configureDirectHosts } from './directHosts'
import { Browser } from './browser'
import { decoderInfo, describeDecoder, detectFfmpeg, locateDecoder } from './downloads/ffmpeg'
import { DownloadManager } from './downloads/manager'
import { headerValue, HttpService } from './http'
import { registerIpc } from './ipc'
import { log } from './log'
import { SettingsStore } from './settings'
import { ModelStore } from './transcribe/models'
import { TranscribeManager } from './transcribe/manager'
import { VideoRegistry } from './videoRegistry'

/** 网页使用独立的持久化会话：登录状态、缓存与界面层互不影响。 */
const BROWSER_PARTITION = 'persist:browser'

let downloads: DownloadManager | null = null
let transcribe: TranscribeManager | null = null
let quitting = false

// CSS hex colors are sRGB. Keep capturePage and compositor frames in the
// same space on wide-gamut Macs. Respect an explicit Chromium profile.
if (process.platform === 'darwin' && !app.commandLine.hasSwitch('force-color-profile')) {
  app.commandLine.appendSwitch('force-color-profile', 'srgb')
}

// 正式版保留旧数据目录。开发版和测试分别隔离设置、会话、模型与单实例锁。
app.setPath('userData', process.env.VD_SMOKE_USERDATA ?? join(app.getPath('appData'), app.isPackaged ? 'videodownloader' : 'CourseNeedMe-dev'))
mkdirSync(app.getPath('userData'), {recursive:true})
app.setPath('sessionData', app.getPath('userData'))
const directHosts = configureDirectHosts(app.getPath('userData'))
log.init(join(app.getPath('userData'), 'logs'))

// 同一时间只运行一个实例；再次启动时把已有窗口带到前台。
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  app.on('before-quit', (event) => {
    if (!downloads || quitting) return
    // 先停掉进行中的下载并清理中间文件，再真正退出。
    event.preventDefault()
    quitting = true
    transcribe?.shutdown()
    void downloads.shutdown().finally(() => app.quit())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  process.on('unhandledRejection', (reason) => {
    const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)
    console.error('[main] 未处理的 Promise 拒绝:', reason)
    log.error('main', `未处理的 Promise 拒绝：${text}`)
  })

  app.on('will-quit', () => {
    log.info('app', '退出')
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    app.setAppUserModelId('io.github.qiqian0517.courseneedme')

    const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'))
    log.info('app', `启动：版本 ${app.getVersion()}，下载目录 ${settings.downloadDir}`)
    const browserSession = session.fromPartition(BROWSER_PARTITION)
    // 很多站点会拦截带 Electron 标识的 UA，这里只保留与 Chrome 一致的部分。
    browserSession.setUserAgent(cleanUserAgent(browserSession.getUserAgent()))

    const http = new HttpService(browserSession)
    let ffmpegInfo: FfmpegInfo = { path: null, source: null, version: null }
    let decoderLabel: string | null = null
    const refreshFfmpeg = async (configured: string): Promise<FfmpegInfo> => {
      ffmpegInfo = await detectFfmpeg(configured)
      // 转写用的解码程序可能是另一份（应用自带的），它的说明单独更新。
      decoderLabel = describeDecoder(await decoderInfo(configured))
      if (transcribe) browser?.send('transcribe', transcribe.state())
      return ffmpegInfo
    }

    let browser: Browser | null = null
    const notify = (level: ToastLevel, message: string): void => browser?.send('toast', { level, message })
    const downloadManager = new DownloadManager({
      http,
      settings,
      notify,
      onChange: () => browser?.send('downloads', downloadManager.list()),
      currentUrl: (videoId) => registry.currentUrl(videoId),
      onRefused: (videoId, message) => registry.markStale(videoId, message),
      chooseSaveLocation: (info) => browser?.askDownloadSave(info) ?? Promise.resolve(undefined)
    })
    downloads = downloadManager

    const registry = new VideoRegistry({
      http: (wcId) => browser?.privateHttpFor(wcId) ?? http,
      pageTitle: (wcId) => browser?.pageTitle(wcId) ?? '',
      pageUrl: (wcId) => browser?.urlOf(wcId) ?? '',
      captureThumb: (wcId, entry) => browser?.captureThumb(wcId, entry) ?? Promise.resolve(null),
      onChange: (wcId) => browser?.onVideosChanged(wcId)
    })

    function wireSession(ses: Session): void {
      installNetworkSniffer(ses, registry, () => settings.enabled('video'), () =>
        ses === browserSession && settings.enabled('classic') && settings.get().classicSites.includes('https://www.4399.com'))
      installPermissionHandler(ses, () => browser)
      ses.on('will-download', (_event, item, wc) => {
        if (!settings.enabled('video')) return
        downloadManager.attachBrowserItem(item, wc && !wc.isDestroyed() ? wc.getURL() : '', !ses.isPersistent())
      })
    }

    browser = new Browser(browserSession, {
      settings, registry, downloads: downloadManager, notify,
      createPrivate: () => {
        const partition = 'private-' + randomUUID()
        const ses = session.fromPartition(partition, { cache: false })
        ses.setUserAgent(browserSession.getUserAgent())
        wireSession(ses)
        return { session: ses, http: new HttpService(ses, partition + '-media') }
      }
    })

    // 转写：在本机把视频里的语音识别成文字。模型在设置中按需下载；冒烟测试用已经准备好的模型目录。
    const transcribeManager = new TranscribeManager({
      store: new ModelStore(process.env.VD_SMOKE_MODELS ?? join(app.getPath('userData'), 'asr-models')),
      http,
      decoderPath: () => locateDecoder(settings.get().ffmpegPath)?.path ?? null,
      decoderLabel: () => decoderLabel,
      workRoot: join(app.getPath('userData'), 'transcribe-tmp'),
      stateFile: join(app.getPath('userData'), 'transcripts.json'),
      onState: (state) => browser?.send('transcribe', state),
      onJob: (job) => browser?.send('transcribe.job', job)
    })
    transcribe = transcribeManager
    const publicSettings = () => ({ ...settings.get(), downloadDir: settings.downloadDir })

    const ai = await registerIpc({
      http,
      browser,
      registry,
      settings,
      downloads: downloadManager,
      transcribe: transcribeManager,
      ffmpegInfo: () => ffmpegInfo,
      refreshFfmpeg,
      broadcastSettings: () => browser?.send('settings', publicSettings())
    })
    ai.native.checkVideoModels()
    wireSession(browserSession)

    const openWindow = () => {
      if (!browser) return
      browser.createWindow()
      browser.newTab()
      if (!app.isPackaged && !process.argv.includes('--smoke') && (!process.env.VD_SMOKE_USERDATA || process.env.CNM_DEV_AI === '1') &&
          process.env.CNM_DEV_AI !== '0') {
        void ai.change('start').catch(error => console.warn('[CourseNeedMe Dev] AI 启动失败', error))
      }
    }
    openWindow()
    if (directHosts.length) {
      void Promise.all(directHosts.map(host => browserSession.resolveProxy('https://' + host + '/')))
        .then(routes => log.info('network', `直连规则生效 ${routes.filter(r => r === 'DIRECT').length}/${routes.length}`))
        .catch(() => log.warn('network', '无法核对直连规则'))
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        openWindow()
      }
    })

    await downloadManager.sweep()
    await sweepTemp()
    await refreshFfmpeg(settings.get().ffmpegPath)
    browser.send('ffmpeg', ffmpegInfo)

    if (process.argv.includes('--smoke')) {
      const { runSmoke } = await import('./smoke')
      await runSmoke({ browser, registry, downloads: downloadManager, http, settings, transcribe: transcribeManager })
    }
  })
}

/** 监听所有响应头，把视频、播放列表识别出来交给登记表。 */
function installNetworkSniffer(ses: Session, registry: VideoRegistry, active: () => boolean, classic: () => boolean): void {
  trackNetwork(ses)
  ses.webRequest.onHeadersReceived((details, callback) => {
    try {
      // 没有 webContentsId 的是主进程自己的请求；出错状态码的响应不含可用的媒体信息。
      if (active() && details.webContentsId && details.statusCode > 0 && details.statusCode < 400) {
        const headers = details.responseHeaders ?? {}
        const contentRange = /\/(\d+|\*)\s*$/i.exec(headerValue(headers, 'content-range') ?? '')
        const contentLength = Number(headerValue(headers, 'content-length'))
        const length = contentRange?.[1] === '*' ? null : Number(contentRange?.[1]) || (contentLength > 0 ? contentLength : null)
        registry.applyNetwork(details.webContentsId, details.url, headerValue(headers, 'content-type') ?? undefined, {
          referrer: details.referrer || null,
          length
        })
      }
    } catch {
      // 嗅探只是辅助功能，任何异常都不能影响请求本身。
    }
    if (details.url.startsWith('https://sxiao.4399.com/4399swf/') && classic()) {
      void classicHeaders(details, classic).then(headers => callback(headers ? {responseHeaders: headers} : {}), () => callback({}))
    } else callback({})
  })
}

const AUTO_GRANT = new Set(['fullscreen', 'automatic-fullscreen', 'pointerLock', 'screen-wake-lock'])
const AUTO_DENY = new Set([
  'openExternal',
  'mediaKeySystem',
  'display-capture',
  'captured-surface-control',
  'background-fetch',
  'web-app-installation',
  'payment-handler',
  'deprecated-sync-clipboard-read'
])
const PERMISSION_TEXT: Record<string, string> = {
  notifications: '发送通知',
  geolocation: '获取你的位置信息',
  'geolocation-approximate': '获取大致位置信息',
  media: '使用摄像头或麦克风',
  midi: '访问 MIDI 设备',
  midiSysex: '访问 MIDI 设备',
  hid: '访问 HID 设备',
  serial: '访问串口设备',
  usb: '访问 USB 设备',
  nfc: '访问 NFC 设备',
  'smart-card': '访问智能卡',
  'clipboard-read': '读取剪贴板',
  'idle-detection': '检测你是否在使用电脑',
  'persistent-storage': '在本地持久保存数据',
  sensors: '访问运动传感器',
  vr: '访问 VR 设备',
  fileSystem: '读写文件系统',
  'storage-access': '使用第三方 Cookie',
  'top-level-storage-access': '使用第三方 Cookie',
  'local-network': '访问本地网络中的设备',
  'local-network-access': '访问本地网络中的设备',
  'loopback-network': '访问本机的其他服务',
  'window-management': '管理窗口',
  keyboardLock: '锁定键盘',
  'system-wake-lock': '阻止系统休眠',
  'speaker-selection': '选择音频输出设备',
  'hand-tracking': '访问手部追踪设备',
  'local-fonts': '读取本机安装的字体'
}

/** 像普通浏览器一样：无害的直接放行，敏感的询问用户，其余按默认处理。 */
function installPermissionHandler(ses: Session, current: () => Browser | null): void {
  const requests=new WeakMap<Electron.WebContents,Map<string,Promise<boolean>>>()
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if(permission==='clipboard-sanitized-write'&&!current()?.aiControlsPage?.())return callback(true)
    if (AUTO_GRANT.has(permission)) return callback(true)
    if (AUTO_DENY.has(permission)) return callback(false)

    const win = wc.isDestroyed() ? undefined : BrowserWindow.fromWebContents(wc)
    if (!win) return callback(false)
    let origin = ''
    try {
      origin = new URL(details.requestingUrl).origin
    } catch {
      origin = details.requestingUrl
    }
    const action = PERMISSION_TEXT[permission] ?? `使用「${permission}」权限`
    const target = current()
    if (!target) return callback(false)
    let cache=requests.get(wc)
    if (!cache) {
      cache=new Map()
      requests.set(wc,cache)
      wc.once('did-navigate',()=>requests.delete(wc))
    }
    const required=permission==='media'?mediaPermissions('mediaTypes' in details?details.mediaTypes:undefined):[siteKeys[permission]]
    const key=JSON.stringify([origin,permission,required,target.permissionRevision])
    let answer=cache.get(key)
    if (!answer) {
      const frame=wc.mainFrame
      answer=(async()=>{
        for(const item of required){
          if(wc.isDestroyed()||wc.mainFrame!==frame)return false
          const label=item==='camera'?'使用摄像头':item==='microphone'?'使用麦克风':action
          if(await target.ask(wc,{kind:'permission',origin,message:'此网站想要'+label,
            cancel:'拒绝',accept:'允许',human:true,permission:item})===null)return false
        }
        return !wc.isDestroyed()&&wc.mainFrame===frame
      })().catch(()=>false)
      cache.set(key,answer)
      void answer.then(granted=>{if(granted)cache.delete(key)})
    }
    void answer.then(callback)
  })
}

function cleanUserAgent(userAgent: string): string {
  const appToken = new RegExp(`\\s*${app.getName()}/[\\d.]+`, 'i')
  return userAgent.replace(/\s*Electron\/[\d.]+/i, '').replace(appToken, '')
}

/** 清理上次异常退出遗留的录制/片段临时目录；只删除超过一小时且符合命名前缀的目录。 */
async function sweepTemp(): Promise<void> {
  try {
    const root = app.getPath('temp')
    const now = Date.now()
    for (const name of await fs.readdir(root)) {
      if (!/^cnm-(?:record|clip)-/.test(name)) continue
      const target = join(root, name)
      const stat = await fs.lstat(target).catch(() => null)
      if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || now - stat.mtimeMs < 3600_000) continue
      await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    }
  } catch {
    /* 临时目录不可读不影响启动 */
  }
}
