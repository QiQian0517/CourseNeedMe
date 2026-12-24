import { Plugins } from './plugins'
import { nativeMode, openNative } from './nativeBrowser'
import { Automation } from './automation/service'
import { Passwords } from './passwords'
import { installDecoder } from './downloads/decoder'
import { installUpdate } from './installUpdate'
import { checkUpdate } from './update'
import { app, net, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { mkdirSync } from 'node:fs'
import { IPC } from '../shared/types'
import type { FfmpegInfo, InvokeApi, SendApi, Settings } from '../shared/types'
import { PAGE_CHANNEL, type PageCaptureReply, type PageReport } from '../shared/page'
import type { Browser } from './browser'
import type { DownloadManager } from './downloads/manager'
import { describeError } from './http'
import { log } from './log'
import type { SettingsStore } from './settings'
import type { TranscribeManager } from './transcribe/manager'
import type { VideoRegistry } from './videoRegistry'

type InvokeHandlers = {
  [K in keyof InvokeApi]: (
    event: IpcMainInvokeEvent,
    ...args: InvokeApi[K]['args']
  ) => InvokeApi[K]['result'] | Promise<InvokeApi[K]['result']>
}

type SendHandlers = { [K in keyof SendApi]: (...args: SendApi[K]) => void }

export interface IpcDeps {
  http: import('./http').HttpService
  browser: Browser
  registry: VideoRegistry
  settings: SettingsStore
  downloads: DownloadManager
  transcribe: TranscribeManager
  ffmpegInfo: () => FfmpegInfo
  /** 设置里的 ffmpeg 路径变化后重新探测 */
  refreshFfmpeg: (configured: string) => Promise<FfmpegInfo>
  broadcastSettings: () => void
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 「转写本地文件」的文件选择框里列出的扩展名。 */
const MEDIA_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'ts', 'm4v', 'mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus']

export async function registerIpc(deps: IpcDeps): Promise<Automation> {
  const { browser, registry, settings, downloads } = deps

  /** 对外暴露的设置：downloadDir 永远是解析后的实际目录。 */
  const publicSettings = (): Settings => ({ ...settings.get(), downloadDir: settings.downloadDir })

  const activeWcId = (): number | null => browser.activeTab?.wc.id ?? null

  /** 文件对话框挂在发起请求的窗口上，避免弹到别的窗口后面。 */
  const pickFile = async (
    event: IpcMainInvokeEvent,
    options: Electron.OpenDialogOptions
  ): Promise<Electron.OpenDialogReturnValue> => {
    const parent = BrowserWindow.fromWebContents(event.sender) ?? browser.window
    return parent && !parent.isDestroyed() ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
  }

  const passwords = new Passwords(browser, settings, deps.broadcastSettings)
  const ai = new Automation(deps, passwords)
  const plugins = new Plugins(deps,ai.native,() => ai.pluginsChanged())
  ai.usePlugins(() => plugins.activePermissionGroups(), () => plugins.activePrompts(), (key) => plugins.autoApprovePermission(key), (key, value) => plugins.setAutoApprovePermission(key, value), () => plugins.learningPacks())
  await plugins.start()
  app.on('before-quit', () => ai.stop())
  ipcMain.handle('course:video-active', () => settings.enabled('video'))
  const invokeHandlers: InvokeHandlers = {
    'plugins.state': () => plugins.state(),
    'plugins.cached': (_,url) => plugins.cached(url),
    'plugins.catalog': (_,url) => plugins.list(url),
    'plugins.forget': (_,url) => plugins.forget(url),
    'plugins.cancel': () => plugins.cancel(),
    'plugins.open': () => plugins.open(),
    'plugins.refresh': () => plugins.refresh(),
    'plugins.install': (_,kind,value,choice) => plugins.install(kind,value,choice),
    'plugins.remove': (_,id,revision) => plugins.remove(id,revision),
    'plugins.toggle': (_,id,value,revision) => plugins.toggle(id,value,revision),
    'plugins.feature': async (_,id,feature,value,revision) => {
      const state=await plugins.feature(id,feature,value,revision)
      if(feature==='autoApprove')ai.pluginFeatureChanged()
      return state
    },
    'plugins.resetLearning': async (_,id,kind,revision) => {
      if(kind!=='memory'&&kind!=='skill')throw Error('无效的内置资料类型')
      const pack=await plugins.learningPack(id,revision)
      return ai.resetPluginLearning(pack,kind)
    },
    'classic.open': () => browser.classic.open(),
    'classic.site': (_, origin, allow) => {
      const tab = browser.activeTab
      const sites = new Set(settings.get().classicSites)
      const changed=sites.has(origin)!==allow
      if (allow) {
        if (!tab || tab.incognito || !/^https?:/.test(origin) || new URL(tab.wc.getURL()).origin !== origin)
          throw Error('请先打开普通网页')
        sites.add(origin)
      } else sites.delete(origin)
      settings.update({classicSites: [...sites]})
      deps.broadcastSettings()
      if(changed&&settings.enabled('classic'))browser.updateClassic(origin, allow)
      return publicSettings()
    },
    'extensions.skillPolicy': (_,change) => ai.skillPolicy(change),
    'extensions.memoryPolicy': (_,change) => ai.memoryPolicy(change),
    'extensions.writing': (_,id,allow) => ai.writingPreference(id,allow),
    'extensions.set': async (_, id, enabled) => {
      ai.native.set(id, enabled)
      if(id==='classic')await plugins.onNativeChange()
      return publicSettings()
    },
    'memory.request': (_, name, args) => ai.panelRequest('memory',name,args),
    'skill.request': (_, name, args) => ai.panelRequest('skill',name,args),
    'fast_response.request': (_, name, args) => ai.panelRequest('fast_response',name,args),
    'ai.state': () => ai.state(),
    'ai.permission': (_,key,mode) => ai.permission(key,mode),
    'ai.change': (_, action, id, value) => ai.change(action, id, value),
    'password.prepare': (_event, origin, username, password) => passwords.save(origin, username, password, true),
    'browser.nativeMode': () => nativeMode(),
    'browser.openNative': (_event, id, origin) => openNative(browser, id, origin),
    'password.confirm': (_event, id) => passwords.confirm(id),
    'password.dismiss': (_event, id) => passwords.dismiss(id),
    'password.site': () => passwords.site(),
    'password.list': () => passwords.list(),
    'password.add': (_, record) => passwords.add(record),
    'password.remove': (_event, id) => {
      passwords.remove(id)
      ai.accountRemoved()
    },
    'password.save': (_event, origin, username, password) => passwords.save(origin, username, password),
    'app.installUpdate': async () => installUpdate(browser.window!),
    'app.checkUpdate': () => checkUpdate(app.getVersion(), net.fetch.bind(net)),
    'history.suggest': (_event, query) => {
      if (!browser.activeTab || browser.activeTab.incognito || typeof query !== 'string') return []
      return browser.history.suggest(query)
    },
    'history.list': () => browser.history.list(),
    'history.clear': (_event, ids) => browser.clearHistory(ids),
    'app.snapshot': () => ({
      tabs: browser.tabsState(),
      videos: browser.videosState(activeWcId()),
      downloads: downloads.list(),
      settings: publicSettings(),
      ffmpeg: deps.ffmpegInfo(),
      transcribe: deps.transcribe.state(),
      appVersion: app.getVersion()
    }),

    'videos.list': () => browser.videosState(activeWcId()),

    'videos.rename': (_event, id, name) => {
      if (typeof id !== 'string' || typeof name !== 'string') throw new Error('参数无效')
      return registry.rename(activeWcId(), id, name)
    },

    'downloads.add': (_event, videoId, options) => {
      const wcId = activeWcId()
      const entry = typeof videoId === 'string' ? registry.get(wcId, videoId) : undefined
      if (!entry) throw new Error('该视频已不在当前页面中，请刷新列表后重试')
      return downloads.add(registry.toItem(entry), browser.urlOf(wcId), options ?? {}, browser.privateHttpFor(wcId))
    },

    'downloads.control': (_event, action, id) => {
      downloads.control(action, id)
    },

    'downloads.clearFinished': () => {
      downloads.clearFinished()
    },

    'downloads.openFile': async (_event, id) => {
      await downloads.openFile(id)
    },

    'downloads.showInFolder': (_event, id) => {
      downloads.showInFolder(id)
    },

    'settings.update': async (_event, patch) => {
      const current = settings.get()
      if (patch?.developerMode === true && !current.developerMode &&
          !await ai.confirmDeveloperMode(patch.autoApproveAsk ?? current.autoApproveAsk)) {
        return { ...settings.get(), downloadDir: settings.downloadDir }
      }
      const wasEnabled = settings.get().passwordManagerEnabled
      const next = settings.update(patch as Record<string, unknown>)
      browser.aiPointer.setTrail(next.developerMode ? next.pointerTrail : 0)
      if (next.passwordManagerEnabled !== wasEnabled) {
        ai.resetVault()
        passwords.reset()
      }
      deps.broadcastSettings()
      // ffmpeg 路径变了就重新探测，探测结果通过 ffmpeg 事件推送，这里不阻塞设置的返回。
      if (patch && typeof patch === 'object' && 'ffmpegPath' in patch) {
        void deps.refreshFfmpeg(next.ffmpegPath).then((info) => browser.send('ffmpeg', info))
      }
      return { ...next, downloadDir: settings.downloadDir }
    },

    'settings.chooseDir': async (event) => {
      const { canceled, filePaths } = await pickFile(event, {
        title: '选择下载文件夹',
        defaultPath: settings.downloadDir,
        properties: ['openDirectory', 'createDirectory']
      })
      const dir = filePaths[0]
      if (canceled || !dir) return null
      ai.native.check('settings.chooseDir')
      settings.update({ downloadDir: dir })
      deps.broadcastSettings()
      return settings.downloadDir
    },

    'settings.chooseFfmpeg': async (event) => {
      const { canceled, filePaths } = await pickFile(event, {
        title: '选择 ffmpeg 可执行文件',
        defaultPath: settings.get().ffmpegPath || undefined,
        properties: ['openFile'],
        ...(process.platform === 'win32' ? { filters: [{ name: '程序', extensions: ['exe'] }] } : {})
      })
      if (canceled || !filePaths[0]) return deps.ffmpegInfo()
      ai.native.check('settings.chooseFfmpeg')
      settings.update({ ffmpegPath: filePaths[0] })
      const info = await deps.refreshFfmpeg(filePaths[0])
      deps.broadcastSettings()
      return info
    },

    'settings.openDir': async () => {
      const dir = settings.downloadDir
      mkdirSync(dir, { recursive: true })
      const error = await shell.openPath(dir)
      if (error) throw new Error(error)
    },

    'shell.openExternal': async (_event, url) => {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('只允许打开 http / https 链接')
      await shell.openExternal(url)
    },

    /* --------------------------------- 转写 -------------------------------- */

    'transcribe.startVideo': (_event, videoId, range) => {
      const wcId = activeWcId()
      const entry = typeof videoId === 'string' ? registry.get(wcId, videoId) : undefined
      if (!entry) throw new Error('该视频已不在当前页面中，请刷新列表后重试')
      return deps.transcribe.startVideo(registry.toItem(entry), browser.urlOf(wcId), browser.privateHttpFor(wcId), range)
    },

    'transcribe.startFile': (_event, path, range) => deps.transcribe.startFile(String(path), range),

    'transcribe.startDownload': (_event, id, range) => {
      const task = downloads.list().find((item) => item.id === Number(id))
      const file = task?.files[0]
      if (!task || task.status !== 'completed' || !file) throw new Error('这个下载还没有完成，没法转写')
      return deps.transcribe.startFile(file,range)
    },

    'transcribe.pickFile': async (event,range) => {
      const { canceled, filePaths } = await pickFile(event, {
        title: '选择要转写的视频或音频',
        properties: ['openFile'],
        filters: [{ name: '视频和音频', extensions: MEDIA_EXTENSIONS }]
      })
      if (canceled || !filePaths[0]) return null
      ai.native.check('transcribe.pickFile')
      return deps.transcribe.startFile(filePaths[0],range)
    },

    'transcribe.load': (_event, id) => deps.transcribe.load(String(id)),
    'transcribe.control': (_event, action, id) => deps.transcribe.control(action, String(id)),
    'transcribe.clearFinished': () => deps.transcribe.clearFinished(),
    'settings.downloadModel': (_event, id) => deps.transcribe.downloadModel(id),
    'settings.pauseModel': (_event, id) => deps.transcribe.pauseModel(id),
    'settings.deleteModel': (_event, id) => {
      try { deps.transcribe.deleteModel(id) }
      finally { ai.native.checkVideoModels() }
    },
    'settings.downloadDecoder': async () => {
      await installDecoder((status) => browser.send('decoderProgress', status))
      await deps.refreshFfmpeg(settings.get().ffmpegPath)
    },
    'transcribe.selectModel': (_event, id) => deps.transcribe.selectModel(id),
    'settings.removeAcceleration': (_event, mode) => deps.transcribe.removeAcceleration(mode),
    'transcribe.acceleration': (_event, mode, install) => deps.transcribe.acceleration(mode, install),
    'transcribe.selectLanguage': (_event, language) => deps.transcribe.selectLanguage(language),

    'transcribe.exportFile': async (event, id, format) => {
      const job = deps.transcribe.load(String(id))
      if (!job) throw new Error('这条转写记录已经不在了')
      const parent = BrowserWindow.fromWebContents(event.sender) ?? browser.window
      const base = job.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || '转写'
      const options: Electron.SaveDialogOptions = {
        title: '导出转写结果',
        defaultPath: `${base}.${format}`,
        filters: [{ name: format === 'srt' ? '字幕文件' : '文本文件', extensions: [format] }]
      }
      const { canceled, filePath } = parent && !parent.isDestroyed() ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
      if (canceled || !filePath) return null
      await deps.transcribe.exportFile(job.id, format, filePath)
      return filePath
    }
  }

  const sendHandlers: SendHandlers = {
    'history.toggle': () => browser.toggleHistory(),
    'history.visit': (id) => {
      if (!browser.activeTab?.historyPage || !Number.isSafeInteger(id)) return
      const record = browser.history.byId(id)
      if (record) browser.newTab(record.url)
    },
    'tabs.private': () => void browser.newTab(undefined, { incognito: true }),
    'tabs.create': (url) => {
      if (typeof url === 'string' && url) browser.newTab(url, { incognito: browser.activeTab?.incognito })
      else browser.newTab()
    },
    'tabs.move': (id, target) => browser.moveTab(id, target),
    'tabs.close': (id) => browser.closeTab(Number(id)),
    'tabs.activate': (id) => browser.activateTab(Number(id)),
    'nav.go': (input) => browser.navigate(String(input ?? '')),
    'nav.back': () => browser.goBack(),
    'nav.forward': () => browser.goForward(),
    'nav.reload': (ignoreCache) => browser.reload(!!ignoreCache),
    'nav.stop': () => browser.stop(),
    'nav.home': () => browser.loadHome(),
    'view.setSlotRect': (rect) => {
      if (rect && [rect.x, rect.y, rect.width, rect.height].every((n) => typeof n === 'number' && Number.isFinite(n))) {
        browser.setSlotRect({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
      }
    },
    'view.menu': () => browser.showViewportMenu(),
    'view.focus': () => browser.focusActiveView(),
    'videos.rescan': () => browser.rescan()
  }

  const shellWc = (): Electron.WebContents | null => {
    const wc = deps.browser.window?.webContents
    return wc && !wc.isDestroyed() ? wc : null
  }

  ipcMain.handle(IPC.invoke, async (event, method: string, ...args: unknown[]) => {
    if (event.sender !== shellWc() || event.senderFrame !== event.sender.mainFrame) throw new Error('不允许的调用来源')
    const handler = (invokeHandlers as Record<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>)[method]
    if (typeof handler !== 'function') throw new Error(`未知的调用：${String(method)}`)
    try {
      ai.native.check(method, args[0])
      return await handler(event, ...args)
    } catch (err) {
      throw new Error(errorMessage(err))
    }
  })

  ipcMain.on(IPC.send, (event, method: string, ...args: unknown[]) => {
    if (event.sender !== shellWc()) return
    const handler = (sendHandlers as Record<string, (...args: unknown[]) => void>)[method]
    if (typeof handler !== 'function') return
    try {
      ai.native.check(method)
      handler(...args)
    } catch (err) {
      log.error('ipc', `${method} 失败：${describeError(err)}`)
    }
  })

  // 页面脚本运行在隔离世界里，只有本程序的 preload 能发出这两个消息；仍要求来源是某个标签页。
  ipcMain.on(PAGE_CHANNEL.report, (event, report: PageReport) => {
    if (!browser.tabByWc(event.sender.id)) return
    try {
      browser.handlePageReport(event.sender.id, report)
    } catch (err) {
      log.error('ipc', `页面报告处理失败：${describeError(err)}`)
    }
  })
  ipcMain.on(PAGE_CHANNEL.thumb, (event, reply: PageCaptureReply) => {
    if (!browser.tabByWc(event.sender.id)) return
    try {
      browser.handlePageThumb(event.sender.id, reply)
    } catch (err) {
      log.error('ipc', `缩略图回执处理失败：${describeError(err)}`)
    }
  })
  return ai
}
