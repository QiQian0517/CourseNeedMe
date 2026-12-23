import { enabled, extensionPanels, type ExtensionId } from '@shared/extensions'
import { computed, reactive, ref } from 'vue'
import type { Api } from '@shared/api'
import type {
  DownloadAction,
  DownloadStatus,
  DownloadTask,
  FfmpegInfo,
  Settings,
  AiState,
  SidebarView,
  TabsState,
  ToastLevel,
  TranscribeJobInfo,
  TranscribeState,
  VideoListState
} from '@shared/types'

const api: Api = window.api

export interface Toast {
  id: number
  level: ToastLevel
  message: string
}

export const ACTIVE_STATUSES: DownloadStatus[] = ['queued', 'downloading', 'processing']

export const isActiveStatus = (status: DownloadStatus): boolean => ACTIVE_STATUSES.includes(status)

interface Store {
  ready: boolean
  appVersion: string
  tabs: TabsState
  videos: VideoListState
  downloads: DownloadTask[]
  transcribe: TranscribeState
  settings: Settings | null
  ffmpeg: FfmpegInfo
  /** 鼠标悬停在页面链接上时的目标地址 */
  targetUrl: string
  toast: Toast | null
  /** 每次主进程要求聚焦地址栏时自增，由工具栏监听 */
  focusAddressTick: number
  sidebarOpen: boolean
  sidebarWidth: number
  ai: AiState | null
  view: SidebarView
}

export const store = reactive<Store>({
  ready: false,
  appVersion: '',
  tabs: { tabs: [], activeTabId: null },
  videos: { tabId: null, pageUrl: '', pageTitle: '', loading: false, items: [] },
  downloads: [],
  transcribe: { jobs: [], models: [], selectedModel: 'sensevoice', language: 'zh', canDecode: false, decoder: null },
  settings: null,
  ffmpeg: { path: null, source: null, version: null },
  targetUrl: '',
  toast: null,
  focusAddressTick: 0,
  sidebarOpen: true,
  sidebarWidth: 400,
  ai: null,
  view: 'videos'
})

export const activeTab = computed(() => store.tabs.tabs.find((tab) => tab.id === store.tabs.activeTabId) ?? null)

export const activeDownloads = computed(() => store.downloads.filter((task) => isActiveStatus(task.status)))

export const TRANSCRIBE_ACTIVE: TranscribeJobInfo['status'][] = ['waiting', 'running']

export const activeTranscriptions = computed(() => store.transcribe.jobs.filter((job) => TRANSCRIBE_ACTIVE.includes(job.status)))

/** 别的页面请求转写页打开某条记录；tick 每次加一，重复打开同一条也能触发。 */
export const transcriptRequest = ref<{ id: string; tick: number } | null>(null)

/** 开始转写后跳到转写页并打开这条记录。 */
export function showTranscript(id: string): void {
  transcriptRequest.value = { id, tick: (transcriptRequest.value?.tick ?? 0) + 1 }
  setView('transcribe', { forceOpen: true })
}

/** 某个视频正在排队或转写中的记录（同一个视频同时只会有一条）。 */
export function transcriptionForVideo(url: string): TranscribeJobInfo | undefined {
  return store.transcribe.jobs.find((job) => job.source === url && TRANSCRIBE_ACTIVE.includes(job.status))
}

/** 某个视频当前进行中的下载任务（同一视频同时只会有一个）。 */
export function taskForVideo(videoId: string): DownloadTask | undefined {
  return store.downloads.find((task) => task.videoId === videoId && isActiveStatus(task.status))
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/* ---------------------------------- 提示条 ---------------------------------- */

let toastSeq = 0
let toastTimer: number | null = null

/** 在状态栏显示一条提示。同一时刻只显示最新的一条。 */
export function toast(level: ToastLevel, message: string): void {
  if (toastTimer != null) window.clearTimeout(toastTimer)
  store.toast = { id: ++toastSeq, level, message }
  toastTimer = window.setTimeout(() => {
    store.toast = null
    toastTimer = null
  }, level === 'error' ? 7000 : 4000)
}

/* --------------------------------- 界面状态 --------------------------------- */


let persistTimer: number | null = null

/** 侧边栏的布局偏好延迟合并写入主进程的设置。 */
export function persistUi(): void {
  if (persistTimer != null) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    void api.invoke('settings.update', {
      sidebarOpen: store.sidebarOpen,
      sidebarWidth: Math.round(store.sidebarWidth),
      activeView: store.view
    })
  }, 400)
}

/** 切换侧边栏页面。与 VS Code 一致：再次点击当前页面的图标会收起侧边栏。 */
export const extensionSettings = ref<ExtensionId | null>(null)
export const activePanels = computed(() => extensionPanels.filter(p => enabled(store.settings, p.owner)))
export const videoPages = computed(() => activePanels.value.filter((p):p is typeof p & {id:keyof typeof videoCounts.value}=>p.owner==='video'))
export const videoCounts = computed(() => ({
  videos:store.videos.items.length,
  downloads:activeDownloads.value.length,
  transcribe:activeTranscriptions.value.length
}))
export const videoEnabled = computed(() => enabled(store.settings, 'video'))
function accessible(view: SidebarView): boolean {
  return !extensionPanels.some(p => p.id === view && !enabled(store.settings, p.owner))
}
export function setView(view: SidebarView, options: { forceOpen?: boolean } = {}): void {
  if (!accessible(view)) return
  extensionSettings.value = null
  if (view === 'history') return api.send('history.toggle')
  if (!options.forceOpen && store.sidebarOpen && store.view === view) {
    store.sidebarOpen = false
  } else {
    store.view = view
    store.sidebarOpen = true
  }
  persistUi()
}

export const decoderInstall = reactive({ progress: '', error: '', received: 0, total: 0 })

export function checkTranscription(): boolean {
  const state = store.transcribe
  const selected = state.models.find((m) => m.id === state.selectedModel)
  if (selected?.ready && state.canDecode) return true
  setView('extensions', { forceOpen: true })
  extensionSettings.value = 'video'
  toast('info', !selected?.ready
    ? `请先在「转写模型」中下载 ${selected?.label ?? '所需模型'}，也可以选用其他已下载的模型`
    : state.decoder ? '识别引擎加载失败，请重新安装应用' : '请先在视频理解设置中下载或指定 FFmpeg')
  return false
}

export function setSidebarOpen(open: boolean): void {
  store.sidebarOpen = open
  persistUi()
}

export const SIDEBAR_MIN = 300
export const SIDEBAR_MAX = 900

export function setSidebarWidth(width: number): void {
  store.sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)))
}

/* --------------------------------- 下载操作 --------------------------------- */

export async function controlDownload(action: DownloadAction, id: number): Promise<void> {
  try {
    await api.invoke('downloads.control', action, id)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  try {
    store.settings = await api.invoke('settings.update', patch)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

/* --------------------------------- 初始化 ---------------------------------- */

let initialized = false

export async function initStore(): Promise<void> {
  if (initialized) return
  initialized = true
  try {
    api.on('ai', value => { store.ai = value })
    store.ai = await api.invoke('ai.state')
    const snapshot = await api.invoke('app.snapshot')
    store.appVersion = snapshot.appVersion
    store.tabs = snapshot.tabs
    store.videos = snapshot.videos
    store.downloads = snapshot.downloads
    store.settings = snapshot.settings
    store.ffmpeg = snapshot.ffmpeg
    store.transcribe = snapshot.transcribe
    store.sidebarOpen = snapshot.settings.sidebarOpen
    store.sidebarWidth = snapshot.settings.sidebarWidth
    store.view = snapshot.settings.activeView === 'history' ? 'videos' : snapshot.settings.activeView

    api.on('tabs', (payload) => {
      store.tabs = payload
    })
    api.on('videos', (payload) => {
      store.videos = payload
    })
    api.on('downloads', (payload) => {
      store.downloads = payload
    })
    api.on('transcribe', (payload) => {
      store.transcribe = payload
    })
    api.on('settings', (payload) => {
      store.settings = payload
      if (!accessible(store.view)) store.view = 'extensions'
    })
    api.on('decoderProgress', ({ status, received, total }) => {
      Object.assign(decoderInstall, { progress: status, received, total })
    })
    api.on('ffmpeg', (payload) => {
      store.ffmpeg = payload
    })
    api.on('target-url', (payload) => {
      store.targetUrl = payload
    })
    api.on('toast', (payload) => {
      toast(payload.level, payload.message)
    })
    api.on('focus-address', () => {
      store.focusAddressTick++
    })
    api.on('show-view', (payload) => {
      setView(payload, { forceOpen: true })
    })
  } catch (err) {
    toast('error', `初始化失败：${errorMessage(err)}`)
  } finally {
    store.ready = true
  }
}
