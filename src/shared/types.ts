/** 主进程 / preload / 渲染进程三端共用的数据类型（只含类型，不含运行时代码依赖）。 */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type SidebarView = import('./extensions').PanelId | 'developer' | 'extensions' | 'history' | 'ai' | 'settings'

/* ---------------------------------- 标签页 ---------------------------------- */

export interface HistoryEntry {
  id: number
  url: string
  title: string
  visitedAt: number
}

export interface TabInfo {
  historyPage?: 'user' | 'ai'
  incognito: boolean
  id: number
  url: string
  title: string
  isLoading: boolean
  canGoBack: boolean
  canGoForward: boolean
  favicon: string | null
  /** 当前显示的是内置新标签页 */
  isHome: boolean
}

export interface TabsState {
  tabs: TabInfo[]
  activeTabId: number | null
}

/* ---------------------------------- 视频 ----------------------------------- */

export type VideoKind = 'file' | 'hls' | 'dash' | 'segment'

/** 可选择的清晰度 / 码率（HLS 的多码率变体，或 DASH 的多档 Representation）。 */
export interface VideoQuality {
  id: string
  label: string
  height: number | null
  bandwidth: number | null
}

export interface VideoItem {
  /** 由 URL 派生的稳定 ID */
  id: string
  url: string
  kind: VideoKind
  ext: string
  /** 保存时使用的文件名（不含扩展名），用户可重命名 */
  name: string
  /** 自动生成的默认文件名，用于「恢复默认」 */
  defaultName: string
  /** 用户是否手动改过名 */
  customNamed: boolean
  /** 缩略图（data URL，由主进程从封面或页面截取） */
  thumb: string | null
  size: number | null
  estimatedSize: number | null
  duration: number | null
  width: number | null
  height: number | null
  mimeType: string | null
  qualities: VideoQuality[]
  /** 流中是否带有独立的音轨（DASH / 分离式 HLS） */
  hasAudio: boolean
  /** 受 DRM 保护，无法下载 */
  drm: boolean
  /** 解析播放列表失败时的原因 */
  error: string | null
  /**
   * 播放地址已被服务器拒绝，多半是带时效的地址过期了。
   * 在页面上重新播放拿到新地址后，这一条会自动换成新地址；在此之前无法下载。
   */
  stale: boolean
  /** 正在解析播放列表 */
  probing: boolean
  segmentCount: number | null
}

export interface VideoListState {
  tabId: number | null
  pageUrl: string
  pageTitle: string
  /** 所在标签页是否仍在加载 */
  loading: boolean
  items: VideoItem[]
}

/* ---------------------------------- 下载 ----------------------------------- */

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'processing'
  | 'completed'
  | 'cancelled'
  | 'error'

export interface DownloadTask {
  id: number
  videoId: string | null
  url: string
  pageUrl: string
  /** 'web' 表示由网页自身触发的普通文件下载 */
  kind: VideoKind | 'web'
  status: DownloadStatus
  /** 当前显示的文件名；流在合并 / 转封装后可能变化 */
  fileName: string
  received: number
  total: number | null
  percent: number | null
  /** 字节 / 秒 */
  speed: number
  /** 剩余秒数 */
  eta: number | null
  detail: string | null
  error: string | null
  warning: string | null
  canPause: boolean
  canResume: boolean
  thumb: string | null
  dir: string
  files: string[]
  createdAt: number
  finishedAt: number | null
}

export interface DownloadOptions {
  qualityId?: string | null
  name?: string | null
}

export type DownloadAction = 'pause' | 'resume' | 'cancel' | 'remove' | 'retry'

/* --------------------------------- 转写 ----------------------------------- */

/** Whisper 模型必须指定语言；它不会自己判断。SenseVoice 不受这个选项影响。 */
export type TranscribeLanguage = 'zh' | 'en' | 'yue' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'ru'

export type TranscribeModelId =
  | 'sensevoice'
  | 'whisper-tiny'
  | 'whisper-base'
  | 'whisper-small'
  | 'whisper-medium'
  | 'whisper-large-v3'

export interface TranscribeModelInfo {
  aiDownload?: boolean
  id: TranscribeModelId
  label: string
  /** 一句话说明适合什么场景 */
  hint: string
  sizeBytes: number
  received: number
  downloading: boolean
  phase: string
  error: string | null
  /** 模型文件是否已完整下载 */
  ready: boolean
}

/** waiting：排队或正在准备；running：正在转写 */
export type TranscribeStatus = 'waiting' | 'running' | 'done' | 'error' | 'cancelled'

export interface TranscribeSegment {
  /** 相对音频开头的秒数 */
  start: number
  end: number
  text: string
}

/** 列表里的一条转写记录；不带逐句内容，打开时再取。 */
export interface SpeechRange { start: number; end?: number }
export interface TranscribeJobInfo {
  covered?: Required<SpeechRange>[]
  missing?: SpeechRange[]
  retryable?: boolean
  range?: SpeechRange
  id: string
  title: string
  /** 来源地址或本地文件路径 */
  source: string
  pageUrl: string
  model: string
  status: TranscribeStatus
  /** 0–100；总量未知时为 null */
  percent: number | null
  /** 当前在做什么，例如「正在读取分片 12/60」 */
  detail: string | null
  error: string | null
  /** 已识别出的音频时长（秒） */
  duration: number
  segmentCount: number
  createdAt: number
  finishedAt: number | null
}

export interface TranscribeJob extends TranscribeJobInfo {
  segments: TranscribeSegment[]
  /** 没法从管道里读、先存成了临时文件再读（比如索引在末尾的 MP4）；临时文件读完即删 */
  usedTempFile: boolean
}

export type Acceleration = 'auto' | 'cpu' | 'directml' | 'cuda' | 'coreml'
export interface TranscribeState {
  acceleration?: { mode: Acceleration; devices: Acceleration[]; installed: Acceleration[]; installing: boolean; status: string }
  jobs: TranscribeJobInfo[]
  models: TranscribeModelInfo[]
  selectedModel: TranscribeModelId
  /** Whisper 模型按哪种语言识别 */
  language: TranscribeLanguage
  /** 能否解码音视频（需要 ffmpeg） */
  canDecode: boolean
  /** 解码程序的说明，例如「ffmpeg 6.1.1（应用自带）」 */
  decoder: string | null
}

export type TranscribeAction = 'cancel' | 'retry' | 'remove'

export type TranscriptFormat = 'txt' | 'srt'

/* ---------------------------------- 设置 ----------------------------------- */

export type SearchEngine = 'bing' | 'baidu' | 'google' | 'duckduckgo'

export interface Settings {
  disabledExtensions: string[]
  classicSites: string[]
  downloadDir: string
  /** 同时进行的下载任务数 */
  maxConcurrent: number
  /** 单个流任务的并发分片请求数 */
  segmentConcurrency: number
  /** ffmpeg 路径；留空则自动在 PATH 中查找 */
  ffmpegPath: string
  /** 有 ffmpeg 时把 TS 封装的 HLS 转封装为 MP4 */
  remuxToMp4: boolean
  searchEngine: SearchEngine
  developerMode: boolean
  pointerTrail: 0 | 5 | 10 | 20
  autoApproveAsk: boolean
  aiViewportMode: import('./viewport').AiViewportMode
  aiResolution: string
  aiAspectRatio: string
  passwordManagerEnabled: boolean
  sidebarOpen: boolean
  sidebarWidth: number
  activeView: SidebarView
}

export interface FfmpegInfo {
  path: string | null
  source: 'setting' | 'env' | 'path' | null
  version: string | null
}

export type ToastLevel = 'info' | 'success' | 'error'

export interface ToastPayload {
  level: ToastLevel
  message: string
}

export interface AppSnapshot {
  tabs: TabsState
  videos: VideoListState
  downloads: DownloadTask[]
  settings: Settings
  ffmpeg: FfmpegInfo
  transcribe: TranscribeState
  appVersion: string
}

/* --------------------------------- IPC 契约 -------------------------------- */

export const IPC = {
  invoke: 'vd:invoke',
  send: 'vd:send',
  event: 'vd:event'
} as const

/** 渲染进程 → 主进程，需要返回值（ipcRenderer.invoke）。 */
export interface ManualPassword {
  domains: string
  username: string
  password: string
  description: string
  confirmAny: boolean
}
export interface AiState {
  pauseReason: 'manual' | 'interrupted' | null
  pauseUntil: number
  tokens?:{encoding:string;source:number;returned:number}
  url: string
  prompt: string
  allAllowed: boolean
  bulkMode: import('./permissions').Mode
  permissions: import('./permissions').Modes
  pluginPermissions: import('./plugins').PluginPermissionGroup[]
  historyAllowed: boolean
  uploadsAllowed: boolean
  extensionsAllowed: boolean
  fullVault: boolean
  last: string
  recent: string[]
  stats?: { calls:number; failed:number; ms:number; chars:number; images:number; imageBytes:number; pixels:number; tokens:number; started:number; manual:number; interrupted:number }
}
export type AiAction = 'pause' | 'resume' | 'allowHistory' | 'denyHistory' | 'allowUploads' | 'denyUploads' | 'allowExtensions' | 'denyExtensions' | 'start' | 'stop' | 'fullVault' | 'resetVault'
export interface InvokeApi {
  'memory.request': {args:[name:string,args:Record<string,unknown>];result:any}
  'skill.request': {args:[name:string,args:Record<string,unknown>];result:any}
  'fast_response.request': {args:[name:string,args:Record<string,unknown>];result:any}
  'ai.state': { args: []; result: AiState }
  'ai.permission': { args: [key: string, mode: import('./permissions').Mode]; result: AiState }
  'ai.change': { args: [action: AiAction, id?: number, value?: number]; result: AiState }
  'app.installUpdate': { args: []; result: void }
  'app.checkUpdate': { args: []; result: string | null }
  'history.suggest': { args: [query: string]; result: HistoryEntry[] }
  'browser.nativeMode': { args: []; result: 'webview2' | 'system' }
  'browser.openNative': { args: [tabId: number, origin: string]; result: void }
  'password.confirm': { args: [id: string]; result: void }
  'password.dismiss': { args: [id: string]; result: void }
  'password.prepare': { args: [origin: string, username: string, password: string]; result: void }
  'password.site': { args: []; result: { origin: string; saved: boolean } | null }
  'password.save': { args: [origin: string, username: string, password: string]; result: void }
  'password.list': { args: []; result: Array<{ id: number; origin: string; username: string; description: string }> }
  'password.add': { args: [record: ManualPassword]; result: void }
  'password.remove': { args: [id: number]; result: void }
  'history.list': { args: []; result: HistoryEntry[] }
  'history.clear': { args: [ids: number[]]; result: void }
  'app.snapshot': { args: []; result: AppSnapshot }
  'videos.list': { args: []; result: VideoListState }
  /** name 传空字符串表示恢复默认文件名 */
  'videos.rename': { args: [id: string, name: string]; result: VideoItem }
  'downloads.add': { args: [videoId: string, options?: DownloadOptions]; result: DownloadTask }
  'downloads.control': { args: [action: DownloadAction, id: number]; result: void }
  'downloads.clearFinished': { args: []; result: void }
  'downloads.openFile': { args: [id: number]; result: void }
  'downloads.showInFolder': { args: [id: number]; result: void }
  'classic.open': { args: []; result: void }
  'classic.site': { args: [origin: string, allow: boolean]; result: Settings }
  'extensions.skillPolicy': { args:[change?:{required:boolean;interval:number;first?:boolean}]; result:{required:boolean;interval:number;first:boolean} }
  'extensions.memoryPolicy': { args:[change?:{required:boolean;interval:number;first?:boolean}]; result:{required:boolean;interval:number;first:boolean} }
  'extensions.writing': { args:[id:'memory'|'skill',allow?:boolean]; result:boolean }
  'plugins.state': {args: []; result: import('./plugins').PluginState}
  'plugins.refresh': {args: []; result: import('./plugins').PluginState}
  'plugins.cancel': {args: []; result: void}
  'plugins.cached': {args: [url:string]; result: import('./plugins').Registry|null}
  'plugins.catalog': {args: [url?:string]; result: import('./plugins').Registry}
  'plugins.forget': {args:[url:string];result:import('./plugins').PluginState}
  'plugins.install': {args: [kind:'official'|'github'|'repair', value:string,choice?:import('./plugins').PluginChoice]; result: import('./plugins').PluginState}
  'plugins.remove': {args: [id:string,revision:string]; result: import('./plugins').PluginState}
  'plugins.toggle': {args: [id:string,active:boolean,revision:string]; result: import('./plugins').PluginState}
  'plugins.feature': {args: [id:string,feature:keyof import('./plugins').PluginFeatures,value:boolean,revision:string]; result: import('./plugins').PluginState}
  'plugins.resetLearning': {args: [id:string,kind:'memory'|'skill',revision:string]; result: {count:number}}
  'plugins.open': {args: []; result: void}
  'extensions.set': { args: [id: import('./extensions').ExtensionId, enabled: boolean]; result: Settings }
  'settings.update': { args: [patch: Partial<Settings>]; result: Settings }
  'settings.chooseDir': { args: []; result: string | null }
  'settings.chooseFfmpeg': { args: []; result: FfmpegInfo }
  'settings.openDir': { args: []; result: void }
  'shell.openExternal': { args: [url: string]; result: void }
  /** 把当前页面列表里的一个视频转成文字；不保存视频文件 */
  'transcribe.startVideo': { args: [videoId: string, range?: SpeechRange]; result: TranscribeJobInfo }
  'transcribe.startFile': { args: [path: string, range?: SpeechRange]; result: TranscribeJobInfo }
  /** 转写一个已经下载好的文件 */
  'transcribe.startDownload': { args: [downloadId: number, range?: SpeechRange]; result: TranscribeJobInfo }
  'transcribe.pickFile': { args: [range?: SpeechRange]; result: TranscribeJobInfo | null }
  'transcribe.load': { args: [id: string]; result: TranscribeJob | null }
  'transcribe.control': { args: [action: TranscribeAction, id: string]; result: void }
  'transcribe.clearFinished': { args: []; result: void }
  'settings.downloadDecoder': { args: []; result: void }
  'settings.downloadModel': { args: [id: TranscribeModelId]; result: void }
  'settings.pauseModel': { args: [id: TranscribeModelId]; result: void }
  'settings.deleteModel': { args: [id: TranscribeModelId]; result: void }
  'transcribe.selectModel': { args: [id: TranscribeModelId]; result: void }
  'settings.removeAcceleration': { args: [mode: Acceleration]; result: void }
  'transcribe.acceleration': { args: [mode: Acceleration, install: boolean]; result: void }
  'transcribe.selectLanguage': { args: [language: TranscribeLanguage]; result: void }
  /** 弹出保存对话框并导出；用户取消时返回 null */
  'transcribe.exportFile': { args: [id: string, format: TranscriptFormat]; result: string | null }
}

/** 渲染进程 → 主进程，单向通知（ipcRenderer.send）。 */
export interface SendApi {
  'history.toggle': []
  'history.visit': [id: number]
  'tabs.private': []
  'tabs.create': [url?: string]
  'tabs.move': [id: number, target: number]
  'tabs.close': [id: number]
  'tabs.activate': [id: number]
  'nav.go': [input: string]
  'nav.back': []
  'nav.forward': []
  'nav.reload': [ignoreCache?: boolean]
  'nav.stop': []
  'nav.home': []
  'view.setSlotRect': [rect: Rect]
  'view.menu': []
  'view.focus': []
  'videos.rescan': []
}

/** 主进程 → 渲染进程的事件。 */
export interface EventApi {
  'plugins.progress': {file:string;loaded:number;total:number}
  plugins: import('./plugins').PluginState
  'ai': AiState
  tabs: TabsState
  videos: VideoListState
  downloads: DownloadTask[]
  settings: Settings
  ffmpeg: FfmpegInfo
  'focus-address': undefined
  'ai-address': { id: number; url: string } | null
  decoderProgress: { status: string; received: number; total: number }
  'target-url': string
  toast: ToastPayload
  'password-offer': { id: string; origin: string; saved: boolean; username: string } | null
  'password-changed': undefined
  'history-preview': { tab: number; query: string; items: HistoryEntry[]; offset: number; hasMore: boolean }
  'history-changed': undefined
  'show-view': SidebarView
  transcribe: TranscribeState
  /** 正在转写的那条记录（带逐句内容），界面每秒左右收到一次 */
  'transcribe.job': TranscribeJob
}
