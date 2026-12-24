/** 页面视图的 preload：运行在隔离世界（contextIsolation + sandbox），负责发现页面里的视频。 */

import { domWatch } from '../main/automation/workflows/dom'
import { pageCommand } from '../main/automation/page'
import { installLoginFill } from './login'
import { contextBridge, ipcRenderer } from 'electron'
import { installClassic } from '../shared/classic'
import { observeUserInput } from './userInput'
import { PAGE_CHANNEL, type PageCaptureReply, type PageFoundItem, type PageReport } from '../shared/page'

const MEDIA_RE = /\.(mp4|m4v|webm|ogv|mov|mkv|flv|avi|3gp|mpg|mpeg|wmv|rmvb|m3u8|mpd|m4s)(?:[?#]|$)/i
const SCAN_DELAY = 300
/** 单张缩略图 data URL 的上限，避免一次上报占用过多 IPC 带宽。 */
const MAX_THUMB_CHARS = 240_000

type ThumbState = { url: string; data: string | null; settled: boolean }

ipcRenderer.on('course:learning-dispose',(_,key)=>domWatch(key,'dispose',{}))
// Preserve synchronous browser semantics while the independent dialog view stays responsive.
if (/^https?:$/.test(location.protocol)) {
  contextBridge.exposeInMainWorld('__cnmQuestion', (kind:string, message:string, initial:string) =>
    ipcRenderer.sendSync('cnm:dialog',kind,message.slice(0,8192),initial.slice(0,8192)))
  contextBridge.exposeInMainWorld('__cnmPrint',()=>ipcRenderer.send('cnm:print'))
  contextBridge.executeInMainWorld({func:()=>{
    window.print = (window as any).__cnmPrint
    const ask = (window as any).__cnmQuestion
    window.alert = (message = '') => { ask('alert',String(message),'') }
    window.confirm = (message = '') => ask('confirm',String(message),'') !== null
    window.prompt = (message = '',initial = '') => ask('prompt',String(message),String(initial))
  }})
}
// Native picker popups live outside the page surface. Preserve normal keyboard editing.
if (/^https?:$/.test(location.protocol)) {
  const formats:Record<string,string>={date:'YYYY-MM-DD',time:'HH:mm',month:'YYYY-MM',week:'YYYY-Www',
    'datetime-local':'YYYY-MM-DDTHH:mm',color:'#RRGGBB'}
  const choose = (event:Event)=>{
    const el=event.composedPath()[0]
    if(event.defaultPrevented || !(el instanceof HTMLSelectElement || el instanceof HTMLInputElement) ||
      el.matches(':disabled') || (event instanceof MouseEvent && event.button!==0))return
    if(el instanceof HTMLSelectElement){
      if(el.multiple || el.size>1 || (event.type!=='mousedown' && event.type!=='keydown' &&
        !(event instanceof MouseEvent && event.detail===0)))return
      const options=Array.from(el.options).filter(o=>!o.matches(':disabled')&&!o.hidden)
      if(!options.length || options.length>1000)return
      event.preventDefault()
      el.focus()
      const labels=options.map(o=>o.label.slice(0,200))
      void ipcRenderer.invoke('cnm:picker','select','',labels).then(value=>{
        if(value===null || !el.isConnected || el.matches(':disabled'))return
        const next=options[Number(value)]
        if(!next || next.closest('select')!==el || next.matches(':disabled') || next.selected ||
           next.label.slice(0,200)!==labels[Number(value)])return
        el.selectedIndex=next.index
        el.dispatchEvent(new Event('input',{bubbles:true}))
        el.dispatchEvent(new Event('change',{bubbles:true}))
      }).catch(()=>{})
    }else if(el.type in formats && event.type==='click' && !el.readOnly){
      event.preventDefault()
      const type=el.type, initial=el.value
      void ipcRenderer.invoke('cnm:picker',type,initial,[]).then(value=>{
        if(value===null || !el.isConnected || el.type!==type || el.readOnly || el.matches(':disabled') || el.value!==initial)return
        const test=el.cloneNode() as HTMLInputElement
        test.value=value
        if((value && !test.value) || !test.validity.valid || test.value===initial)return
        el.value=test.value
        el.dispatchEvent(new Event('input',{bubbles:true}))
        el.dispatchEvent(new Event('change',{bubbles:true}))
      }).catch(()=>{})
    }
  }
  document.addEventListener('mousedown',choose)
  document.addEventListener('click',choose)
  document.addEventListener('keydown',e=>{if(e.key==='F4'||(e.altKey&&e.key==='ArrowDown'))choose(e)})
}
const isTopFrame = window.self === window.top
// Child-frame coordinates are local; WebContents input hooks already pause on real user input there.
if (isTopFrame) observeUserInput(false)
// Legacy scripts may call attachEvent before DOMContentLoaded. Only ask for a boolean.
if (isTopFrame && /^https?:$/.test(location.protocol) && ipcRenderer.sendSync('course:classic-active', location.origin)) {
  contextBridge.executeInMainWorld({ func: installClassic })
}
if (isTopFrame) installLoginFill()
// 子页面只接受主进程的固定的页面和视频指令，不向网站暴露 IPC。
else ipcRenderer.on('course:player', async (_, request) => {
  const { id, origin, op, args } = request
  if (!['page_snapshot','browser_click','video_list','video_rect','video_frame','video_seek','video_play','video_pause','video_speed','video_subtitles','frame_rect','safe_view','classic_hit','spatial_surface','workflow_dom'].includes(op)) return
  try {
    if(op==='workflow_dom'&&!(await pageCommand(origin,'safe_view',{loginAccess:!!args.loginAccess,loginGate:!!args.loginGate})))throw Error('受保护页面')
    const value = op==='workflow_dom'?domWatch(args.key,args.op,args.args,!!args.loginAccess,!!args.loginGate):await pageCommand(origin,op,args)
    ipcRenderer.send('course:player:'+id, {value})
  } catch (err) {
    ipcRenderer.send('course:player:'+id,{error:err instanceof Error ? err.message : '播放器已变化'})
  }
})
const thumbStates = new WeakMap<HTMLVideoElement, ThumbState>()
/** 已经发给主进程的缩略图，未变化的不再重复发送。 */
const sentThumbs = new Map<string, string | null>()

let started = false
let timer: number | null = null
let lastSignature = ''

/* --------------------------------- 工具函数 --------------------------------- */

function resolveUrl(value: string | null | undefined): string {
  const raw = (value ?? '').trim()
  if (!raw || /^(blob|data|javascript|about):/i.test(raw)) return ''
  try {
    const url = new URL(raw, document.baseURI)
    return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:' ? url.href : ''
  } catch {
    return ''
  }
}

function textOf(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** 尽量给视频找一个有意义的名字：自身的说明文字 → 关联的标题 / 图注。 */
function elementLabel(video: HTMLVideoElement): string {
  for (const attr of ['title', 'aria-label', 'data-title']) {
    const value = (video.getAttribute(attr) ?? '').trim()
    if (value) return value
  }
  const labelledBy = video.getAttribute('aria-labelledby')
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => textOf(document.getElementById(id)))
      .join(' ')
      .trim()
    if (text) return text
  }
  const caption = textOf(video.closest('figure')?.querySelector('figcaption') ?? null)
  if (caption) return caption
  if (video.id) {
    const label = textOf(document.querySelector(`label[for="${CSS.escape(video.id)}"]`))
    if (label) return label
  }
  return ''
}

/** 把当前画面画成缩略图。视频尚无画面、或跨域视频污染了画布时返回 null。 */
function captureFrame(video: HTMLVideoElement): string | null {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null
  try {
    const scale = Math.min(1, 480 / video.videoWidth, 270 / video.videoHeight)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', 0.75)
    return data.length <= MAX_THUMB_CHARS ? data : null
  } catch {
    return null
  }
}

function thumbFor(video: HTMLVideoElement, url: string): string | null {
  const cached = thumbStates.get(video)
  if (cached && cached.url === url && (cached.data || cached.settled)) return cached.data
  const data = captureFrame(video)
  // 已有画面却截不出来，说明画布被跨域视频污染，之后不必再试。
  thumbStates.set(video, { url, data, settled: data === null && video.readyState >= 2 })
  return data
}

/** 视频在视口内可见部分的 CSS 像素位置，供主进程截图；不在顶层或不可见时为 null。 */
function viewportRect(video: HTMLVideoElement): PageCaptureReply['rect'] {
  if (!isTopFrame) return null
  const style = getComputedStyle(video)
  if (style.visibility === 'hidden' || style.display === 'none') return null
  const rect = video.getBoundingClientRect()
  const left = Math.max(rect.left, 0)
  const top = Math.max(rect.top, 0)
  const right = Math.min(rect.right, window.innerWidth)
  const bottom = Math.min(rect.bottom, window.innerHeight)
  if (right - left < 16 || bottom - top < 16) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function videoUrl(video: HTMLVideoElement): string {
  return (
    resolveUrl(video.currentSrc) ||
    resolveUrl(video.getAttribute('src')) ||
    resolveUrl(video.querySelector('source')?.getAttribute('src'))
  )
}

/* ---------------------------------- 扫描 ----------------------------------- */

function scan(): PageFoundItem[] {
  const items: PageFoundItem[] = []
  const seen = new Set<string>()
  const push = (item: PageFoundItem): void => {
    if (seen.has(item.url)) return
    seen.add(item.url)
    items.push(item)
  }

  // 1) <video> 元素：信息最完整，优先。
  for (const video of document.querySelectorAll('video')) {
    const url = videoUrl(video)
    if (!url) continue
    const thumb = thumbFor(video, url)
    const item: PageFoundItem = {
      url,
      via: 'element',
      duration: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : null,
      width: video.videoWidth || null,
      height: video.videoHeight || null
    }
    const label = elementLabel(video)
    if (label) item.title = label
    const poster = resolveUrl(video.poster)
    if (poster) item.poster = poster
    if (thumb) item.thumb = thumb
    push(item)
  }

  // 2) 指向视频的链接：下载页常见，元素本身不存在。
  for (const anchor of document.querySelectorAll('a[href]')) {
    const url = resolveUrl(anchor.getAttribute('href'))
    if (!url || !MEDIA_RE.test(url)) continue
    const item: PageFoundItem = { url, via: 'link' }
    const download = (anchor.getAttribute('download') ?? '').replace(/\.[^.]+$/, '').trim()
    const label = download || anchor.getAttribute('title') || textOf(anchor)
    if (label) item.title = label
    const image = anchor.querySelector('img')
    const poster = image
      ? resolveUrl(image.currentSrc || image.getAttribute('src') || image.getAttribute('data-src') || image.getAttribute('data-original'))
      : ''
    if (poster) item.poster = poster
    push(item)
  }

  // 3) 内嵌框架 / 插件直接指向媒体文件。
  for (const el of document.querySelectorAll('iframe[src], embed[src], object[data]')) {
    const url = resolveUrl(el.getAttribute('src') || el.getAttribute('data'))
    if (url && MEDIA_RE.test(url)) {
      const item: PageFoundItem = { url, via: 'link' }
      const label = el.getAttribute('title') || el.getAttribute('name') || ''
      if (label.trim()) item.title = label.trim()
      push(item)
    }
  }

  // 4) 页面实际请求过的媒体资源：能发现脚本动态创建、元素已移除的地址。
  let entries: PerformanceEntryList = []
  try {
    entries = performance.getEntriesByType('resource')
  } catch {
    entries = []
  }
  for (const entry of entries) {
    const name = (entry as PerformanceResourceTiming).name
    if (!MEDIA_RE.test(name)) continue
    const url = resolveUrl(name)
    if (url) push({ url, via: 'resource' })
  }
  return items
}

/* ---------------------------------- 上报 ----------------------------------- */

function schedule(): void {
  if (timer != null) return
  timer = window.setTimeout(() => {
    timer = null
    publish()
  }, SCAN_DELAY)
}

function publish(force = false): void {
  if (!started || !videoEnabled) return
  let items: PageFoundItem[]
  try {
    items = scan()
  } catch {
    return
  }
  const signature = items
    .map(
      (item) =>
        `${item.url}|${item.title ?? ''}|${item.duration ?? ''}|${item.width ?? ''}x${item.height ?? ''}|${item.thumb ? '1' : ''}`
    )
    .join('\n')
  if (!force && signature === lastSignature) return
  lastSignature = signature

  for (const item of items) {
    if (item.thumb === undefined) continue
    if (sentThumbs.get(item.url) === item.thumb) delete item.thumb
    else sentThumbs.set(item.url, item.thumb)
  }
  const report: PageReport = { pageUrl: location.href, pageTitle: document.title, top: isTopFrame, items }
  try {
    ipcRenderer.send(PAGE_CHANNEL.report, report)
  } catch {
    // 页面正在卸载时发送会失败，无所谓。
  }
}

let videoEnabled = false
let disconnect: (() => void) | undefined
function start(): void {
  if (started || !videoEnabled) return
  const root = document.documentElement
  // 纯 XML、图片等文档没有可观察的元素结构。
  if (!root || !(root instanceof HTMLElement)) return
  started = true
  publish()

  const observer = new MutationObserver(schedule)
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'poster', 'href'] })
  let resources: PerformanceObserver | undefined
  try {
    resources = new PerformanceObserver(schedule)
    resources.observe({ type: 'resource', buffered: true })
  } catch {
    // 旧内核没有 PerformanceObserver 时，仍会由 DOM 变化触发扫描。
  }
  const events = ['play', 'playing', 'loadeddata', 'canplay', 'loadedmetadata', 'durationchange']
  disconnect = () => {
    observer.disconnect()
    resources?.disconnect()
    for (const type of events) document.removeEventListener(type, schedule, true)
    window.removeEventListener('popstate', schedule)
    window.removeEventListener('hashchange', schedule)
    if (timer !== null) window.clearTimeout(timer)
    timer = null
    lastSignature = ''
    sentThumbs.clear()
    started = false
  }
  for (const type of events) {
    document.addEventListener(type, schedule, true)
  }
  window.addEventListener('popstate', schedule)
  window.addEventListener('hashchange', schedule)
}

/* ------------------------------- 主进程的请求 ------------------------------- */

ipcRenderer.on(PAGE_CHANNEL.capture, (_event, payload: { url?: unknown }) => {
  if (!videoEnabled) return
  const url = typeof payload?.url === 'string' ? payload.url : ''
  let reply: PageCaptureReply | null = null
  if (url) {
    for (const video of document.querySelectorAll('video')) {
      if (videoUrl(video) !== url) continue
      reply = { url, thumb: thumbFor(video, url), rect: viewportRect(video), top: isTopFrame }
      break
    }
  }
  // 请求会发到页面的每个框架。内嵌框架里没有这个视频时不出声，免得抢在真正包含它的框架之前回答。
  if (reply) ipcRenderer.send(PAGE_CHANNEL.thumb, reply)
  else if (isTopFrame && url) ipcRenderer.send(PAGE_CHANNEL.thumb, { url, thumb: null, rect: null, top: true })
})

ipcRenderer.on(PAGE_CHANNEL.scan, () => publish(true))
let updated = false
function setVideoEnabled(active: boolean): void {
  videoEnabled = active
  if (!active) {
    disconnect?.()
    disconnect = undefined
  } else if (document.readyState !== 'loading') start()
}
ipcRenderer.on('course:video-enabled', (_, active) => {
  updated = true
  setVideoEnabled(active)
})
void ipcRenderer.invoke('course:video-active').then(active => {
  if (!updated) setVideoEnabled(active)
}).catch(() => {})

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true })
} else {
  start()
}
