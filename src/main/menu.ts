import { clipboard, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { kindFromUrl } from '../shared/media'
import type { ToastLevel } from '../shared/types'

export interface ContextMenuActions {
  choose: (labels:string[])=>Promise<number>
  canGoBack: boolean
  canGoForward: boolean
  back: () => void
  forward: () => void
  reload: () => void
  newTab: (url: string) => void
  notify: (level: ToastLevel, message: string) => void
  videoEnabled: boolean
  downloadUrl: (url: string) => void
}

const separator = (): MenuItemConstructorOptions => ({ type: 'separator' })

/** 页面内的右键菜单。编辑类操作直接调用对应 webContents，避免角色落到别的窗口上。 */
export function showContextMenu(
  wc: WebContents,
  params: ContextMenuParams,
  actions: ContextMenuActions
): void {
  const template: MenuItemConstructorOptions[] = []
  const srcUrl = params.srcURL
  const isMedia = params.mediaType === 'video' || params.mediaType === 'audio'

  if (actions.videoEnabled && isMedia && srcUrl) {
    if (srcUrl.startsWith('blob:')) {
      template.push({
        label: '下载此视频',
        click: () =>
          actions.notify(
            'info',
            '这个播放器使用 blob 流播放，无法直接保存。请在右侧「当前页面视频」中选择对应的流下载。'
          )
      })
    } else {
      template.push({ label: '下载此视频', click: () => actions.downloadUrl(srcUrl) })
    }
    template.push(
      { label: '在新标签页中打开视频', click: () => actions.newTab(srcUrl) },
      { label: '复制视频地址', click: () => clipboard.writeText(srcUrl) },
      separator()
    )
  }

  if (params.linkURL) {
    template.push(
      { label: '在新标签页中打开链接', click: () => actions.newTab(params.linkURL) },
      { label: '复制链接地址', click: () => clipboard.writeText(params.linkURL) }
    )
    if (kindFromUrl(params.linkURL)) {
      template.push({ label: '下载链接指向的视频', click: () => wc.downloadURL(params.linkURL) })
    }
    template.push(separator())
  }

  if (params.mediaType === 'image' && srcUrl) {
    template.push(
      { label: '复制图片', click: () => wc.copyImageAt(params.x, params.y) },
      { label: '图片另存为…', click: () => wc.downloadURL(srcUrl) },
      separator()
    )
  }

  if (params.isEditable) {
    template.push(
      { label: '剪切', enabled: params.selectionText.length > 0, click: () => wc.cut() },
      { label: '复制', enabled: params.selectionText.length > 0, click: () => wc.copy() },
      { label: '粘贴', click: () => wc.paste() },
      { label: '全选', click: () => wc.selectAll() },
      separator()
    )
  } else if (params.selectionText) {
    template.push({ label: '复制', accelerator: 'CmdOrCtrl+C', click: () => wc.copy() }, separator())
  }

  template.push(
    { label: '返回', enabled: actions.canGoBack, click: actions.back },
    { label: '前进', enabled: actions.canGoForward, click: actions.forward },
    { label: '重新加载', click: actions.reload },
    separator(),
    { label: '检查元素', click: () => wc.inspectElement(params.x, params.y) }
  )

  const items=template.filter(item=>item.label && item.enabled!==false)
  void actions.choose(items.map(item=>item.label!)).then(index=>{
    if (!wc.isDestroyed() && index>=0) (items[index]?.click as (()=>void)|undefined)?.()
  })
}
