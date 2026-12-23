import { installClassic } from '../shared/classic'
import { webFrameMain, BrowserWindow, protocol, session, type Session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'

protocol.registerSchemesAsPrivileged([{
  scheme: 'cnm-classic', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}])
const base = 'cnm-classic://player/'
let assets: ReadonlyMap<string, Buffer> = new Map()
export function setClassicAssets(files?: ReadonlyMap<string, Buffer>) {
  assets = files ?? new Map()
}

function serve(ses: Session, local: boolean, active = () => true) {
  ses.protocol.handle('cnm-classic', async req => {
    const url = new URL(req.url)
    const name = url.pathname.slice(1)
    if (!assets.has(name === 'index.html' ? 'player.html' : name) || !active() || url.host !== 'player') return new Response(null, {status: 404})
    if (local && name === 'index.html') return new Response(assets.get('player.html')!.toString(), { headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src 'self'; img-src data: blob:; media-src blob:; object-src 'none'"
    }})
    if (name !== 'ruffle.js' && !/^ruffle_web(?:-wasm_mvp)?_bg\.[a-zA-Z0-9_-]+\.wasm$/.test(name))
      return new Response(null, {status: 404})
    try {
      return new Response(new Uint8Array(assets.get(name)!), { headers: {
        'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'application/wasm',
        'Access-Control-Allow-Origin': '*'
      }})
    } catch { return new Response(null, {status: 404}) }
  })
}

export const isGameFrame = (url: string) => /^https:\/\/s\d+\.4399\.com\/4399swf\/upload_swf\/[\w./-]+\/game[0-9]*\.htm(?:[?#]|$)/.test(url)

export class Classic {
  private serving = false
  private win?: BrowserWindow
  private attached = new Set<WebContents>()
  constructor(ses: Session) {
    serve(ses, false, () => this.serving)
  }
  open() {
    if (this.win && !this.win.isDestroyed()) return this.win.focus()
    const ses = session.fromPartition('classic-' + randomUUID(), { cache: false })
    serve(ses, true)
    ses.setPermissionRequestHandler((_wc, _p, done) => done(false))
    ses.setPermissionCheckHandler(() => false)
    ses.webRequest.onBeforeRequest((req, done) => done({cancel: !req.url.startsWith(base) && !req.url.startsWith('blob:') && !req.url.startsWith('data:')}))
    const win = this.win = new BrowserWindow({width: 960, height: 680, webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false
    }})
    win.webContents.setWindowOpenHandler(() => ({action: 'deny'}))
    win.webContents.on('will-navigate', e => e.preventDefault())
    win.on('closed', () => { ses.protocol.unhandle('cnm-classic') })
    return win.loadURL(base + 'index.html')
  }
  prepare(wc: WebContents) {
    this.serving = true
    this.attached.add(wc)
  }
  attach(wc: WebContents, sites: string[]) {
    if (!/^https?:/.test(wc.getURL())) return
    const url = new URL(wc.getURL())
    if (!sites.includes(url.origin)) return
    this.prepare(wc)
    const source = `(() => {
      if (location.origin !== ${JSON.stringify(url.origin)} || window.RufflePlayer) return
      ;(${installClassic.toString()})()
    })()`
    void wc.executeJavaScript(source).catch(() => {})
  }
  attachGameFrame(wc: WebContents, pid: number, rid: number, sites: string[]) {
    // Only direct game frames on opted-in 4399 pages. Leave ads and nested frames alone.
    if (!sites.includes('https://www.4399.com') || !wc.getURL().startsWith('https://www.4399.com/flash/')) return
    const frame = webFrameMain.fromId(pid, rid)
    if (!frame || frame.parent !== wc.mainFrame ||
        !isGameFrame(frame.url)) return
    this.prepare(wc)
    void frame.executeJavaScript(`if (location.href === ${JSON.stringify(frame.url)} && !window.RufflePlayer) {
      (${installClassic.toString()})(true)
    }`).catch(() => {})
  }
  detach(wc: WebContents) {
    if (this.attached.delete(wc)) wc.reload()
  }
  forget(wc: WebContents) { this.attached.delete(wc) }
  stop() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    for (const wc of this.attached) if (!wc.isDestroyed()) wc.reload()
    this.attached.clear()
    this.serving = false
  }
}
