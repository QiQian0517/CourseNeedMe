/** 页面注入脚本（view preload）与主进程之间的消息格式。 */

export interface PageFoundItem {
  url: string
  via: 'element' | 'link' | 'resource'
  title?: string
  poster?: string
  duration?: number | null
  width?: number | null
  height?: number | null
  /** 缩略图 data URL；只在首次出现或发生变化时携带 */
  thumb?: string | null
}

export interface PageReport {
  pageUrl: string
  pageTitle: string
  /** 脚本也会注入内嵌框架；只有顶层框架的报告能决定「当前页面」的地址与标题 */
  top: boolean
  items: PageFoundItem[]
}

export interface PageCaptureReply {
  url: string
  thumb: string | null
  /** 视频元素在视口内的位置（CSS 像素）；不在顶层框架或不可见时为 null */
  rect: { x: number; y: number; width: number; height: number } | null
  top: boolean
}

export const PAGE_CHANNEL = {
  loginAttempt: 'vd:login:attempt',
  loginResult: 'vd:login:result',
  loginEdited: 'vd:login:edited',
  loginClose: 'vd:login:close',
  loginFocus: 'vd:login:focus',
  loginFill: 'vd:login:fill',
  /** 页面 → 主进程：页面上的视频清单 */
  report: 'vd:page:videos',
  /** 主进程 → 页面：请求补拍某个视频的缩略图 */
  capture: 'vd:page:capture',
  /** 页面 → 主进程：补拍结果 */
  thumb: 'vd:page:thumb',
  /** 主进程 → 页面：立即重新扫描 */
  scan: 'vd:page:scan'
} as const
