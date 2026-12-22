import { WebContentsView, type BrowserWindow } from 'electron'
import { join } from 'node:path'

export interface Choice {
  id?: number
  username?: string
  password?: string
}

export interface Account { id: number; username: string; origin: string }

// 独立、禁用网络的应用视图。账号列表和新账号输入框均不进入网站 DOM。
export function showChooser(onInput: () => void, win: BrowserWindow, anchor: { x: number; y: number; top: number },
  origin: string, accounts: Account[] | null, enable: () => Promise<Account[]>,
  finish: (choice: Choice | null) => void): () => void {
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/chooser.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false
    }
  })
  const wc = view.webContents
  wc.ipc.on('course:user-input', onInput)
  let done = false
  function close(choice: Choice | null = null): void {
    if (done) return
    done = true
    win.off('blur', cancel)
    win.off('resize', cancel)
    win.off('closed', cancel)
    if (!win.isDestroyed()) win.contentView.removeChildView(view)
    if (!wc.isDestroyed()) wc.close()
    finish(choice)
  }
  function cancel(): void { close() }
  const [width, height] = win.getContentSize()
  const w = Math.min(348, width - 16)
  function resize(size: number): void {
    const below = height - anchor.y - 8
    const above = anchor.top - 14
    const down = below >= size || below >= above
    const h = Math.min(size, Math.max(100, down ? below : above))
    const y = down ? anchor.y : Math.max(8, anchor.top - h - 6)
    view.setBounds({ x: Math.max(8, Math.min(width - w - 8, anchor.x)), y, width: w, height: h })
  }
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', event => event.preventDefault())
  wc.on('render-process-gone', cancel)
  wc.on('blur', cancel)
  win.on('blur', cancel)
  win.on('resize', cancel)
  win.on('closed', cancel)
  // 只有本地独立选择器能发出开启请求，网页没有设置写入权限。
  wc.ipc.handle('picker:enable', async event => {
    if (done || event.senderFrame !== wc.mainFrame || !wc.isFocused() || accounts !== null)
      throw new Error('授权窗口已失效')
    accounts = await enable()
    return accounts
  })
  wc.ipc.on('picker:select', (_, choice: Choice | null) => close(choice))
  wc.ipc.on('picker:resize', (_, h: number) => {
    if (!done && Number.isFinite(h)) resize(Math.min(350, Math.ceil(h)))
  })
  wc.once('did-finish-load', () => {
    if (done) return
    view.setBorderRadius(10)
    resize(148)
    win.contentView.addChildView(view)
    wc.send('picker:show', { origin, accounts })
  })
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <title>CourseNeedMe 登录账号</title></head><body></body></html>`
  void wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(cancel)
  return cancel
}
