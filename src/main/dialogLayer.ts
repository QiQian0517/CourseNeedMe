import type { Permission } from '../shared/permissions'
import { WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { EventEmitter } from 'node:events'

export interface Question {
  kind: string
  origin: string
  message: string
  initial?: string
  accept?: string
  cancel?: string
  private?: boolean
  human?: boolean
  permission?:Permission
  choices?: string[]
}
type Answer = string | null
type Request = { question: Question; reply: (value: Answer) => void }

// No site markup, scripting bridge, persistent storage or shared renderer.
const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>浏览器对话框</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:radial-gradient(ellipse at top,#e8eaff,#f4f5fa);color:#20233c;font:14px/1.6 system-ui}
main{width:min(436px,100%);min-width:0;background:white;border-radius:18px;padding:24px;box-shadow:0 15px 60px #24246320;border:1px solid #fff}
header{font-weight:650;color:#5745cc;letter-spacing:.3px}small{display:block;color:#62687c;font-size:13px;margin-top:6px;overflow-wrap:anywhere}
h2{font-size:18px;font-weight:550;white-space:pre-wrap;overflow-wrap:anywhere;margin:18px 0;max-height:42vh;overflow:auto}
input,button{font:inherit;border-radius:9px;border:1px solid #dcdfea;padding:8px 16px}input{width:100%}
footer{display:flex;gap:10px;justify-content:flex-end;margin-top:20px;flex-wrap:wrap}button{cursor:pointer;background:#fff;color:inherit}
button{overflow-wrap:anywhere}button:last-child{background:#5949d8;color:white;border-color:transparent}button:hover{filter:brightness(.94)}
:focus-visible{outline:3px solid #9587ff;outline-offset:2px}
main.directory,main.savefolder{width:min(690px,100%);padding:18px 22px}
main.save{width:min(600px,100%)}
.directory h2,.savefolder h2{font-size:14px;margin:8px 0 14px}
.pathbar{display:flex;gap:8px;margin-bottom:12px}.pathbar input{min-width:0;flex:1}.pathbar button{white-space:nowrap}
.directory footer,.savefolder footer{gap:4px;grid-template-columns:minmax(0,1fr);margin-top:8px}
.directory footer button,.savefolder footer button{text-align:left;padding:7px 12px;background:#f5f6fd;color:#272749;border:0}
.directory footer button:hover,.savefolder footer button:hover{background:#e4e5ff}
.directory footer button:first-child,.savefolder footer button:first-child{background:#eceaff;color:#5646c6;font-weight:600}
.directory footer button:last-child,.savefolder footer button:last-child{position:sticky;bottom:0;text-align:center;color:#fff;background:#5949d8}
@media(prefers-color-scheme:dark){body{background:#181928;color:#f0efff}main{background:#25263a;border-color:#40425e}
header,small{color:#b3aeff}input,button,.directory footer button,.savefolder footer button{color:#e3e3fb;background:#34364c;border-color:#484a63}
.directory footer button:hover,.savefolder footer button:hover{background:#494973}}
</style><main role="dialog" aria-modal="true" aria-labelledby="msg"><header>CourseNeedMe</header><small dir="ltr"></small><h2 id="msg"></h2></main></html>`

function render(q: Question) {
  const box = document.querySelector('main')!
  box.className=q.kind
  const types:Record<string,string>={directory:'选择文件',upload:'确认上传',save:'保存文件',savefolder:'选择文件夹',permission:'网站权限',file:'文件上传',alert:'网页提示',prompt:'网页输入',confirm:'网页确认',menu:'右键菜单',external:'外部应用',leave:'离开页面'}
  document.querySelector('header')!.textContent='CourseNeedMe  ·  '+(types[q.kind]||'浏览器')
  document.querySelector('small')!.textContent = q.origin
  document.querySelector('h2')!.textContent = q.message
  const input = document.createElement('input')
  if (q.initial !== undefined) {
    input.value = q.initial
    input.maxLength = 8192
    input.placeholder = '请输入内容'
    box.append(input)
  }
  if (q.human) box.append(q.permission?'AI 操作遵循右侧的 AI权限管理设置。':'此项仅限用户本人允许。')
  const footer = document.createElement('footer')
  box.append(footer)
  return new Promise<string | null>(resolve => {
    const button = (text: string, value: () => Answer) => {
      const b = document.createElement('button')
      b.textContent = text
      b.onclick = () => resolve(value())
      footer.append(b)
      return b
    }
    let open: HTMLButtonElement | undefined
    if (q.kind==='directory'||q.kind==='savefolder') {
      const bar=document.createElement('div')
      bar.className='pathbar'
      input.placeholder='输入文件名、文件路径或文件夹路径'
      input.autocomplete='off'
      input.spellcheck=false
      open=button('打开',()=> 'path:'+input.value)
      bar.append(input,open)
      box.insertBefore(bar,footer)
    } else if (q.kind==='save') {
      const bar=document.createElement('div')
      bar.className='pathbar'
      input.placeholder='输入完整保存路径，或点击浏览…选择文件夹'
      input.autocomplete='off'
      input.spellcheck=false
      const browse=button('浏览…',()=> 'browse:'+input.value)
      bar.append(input,browse)
      box.insertBefore(bar,footer)
    }
    if (q.choices) {
      footer.style.display='grid'
      footer.style.justifyContent='stretch'
      footer.style.maxHeight='58vh'
      footer.style.overflow='auto'
      q.choices.forEach((label,index)=>button(label,()=>String(index)))
    }
    const cancel = q.cancel && button(q.cancel, () => null)
    const ok = q.choices && cancel ? cancel : button(q.accept || '确定', () => input.value)
    const focus = input.isConnected ? input : q.choices ? footer.querySelector('button')! : cancel || ok
    focus.focus()
    if (input.isConnected) input.select()
    document.addEventListener('keydown', e => {
      if (e.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); resolve(null) }
      if (e.key === 'Enter') {
        e.preventDefault()
        ;(document.activeElement instanceof HTMLButtonElement ? document.activeElement : open ?? ok).click()
      }
    })
  })
}

export class DialogLayer extends EventEmitter {
  private queue: Request[] = []
  private current?: Request
  private layer?: WebContentsView
  private last: number[] = []
  ready = Promise.resolve()
  get wc() { return this.layer?.webContents }
  get question() { return this.current?.question }
  constructor(private owner: WebContents, private win: BrowserWindow,
    private active: () => boolean, private setup: (wc:WebContents) => void,
    private refresh: () => void, private controlled: () => boolean, private approve:(key:Permission,detail:string)=>Promise<boolean>) {
    super()
    owner.once('destroyed', () => this.clear())
    owner.on('render-process-gone', () => this.clear())
    owner.on('did-navigate', () => this.clear())
  }
  ask(question: Question): Promise<Answer> {
    const now = Date.now()
    this.last = this.last.filter(t => t > now - 10000)
    // Rate-limit page scripts, never cut off a user-initiated file selection halfway.
    const scripted=['alert','confirm','prompt','print','external'].includes(question.kind)
    if (this.owner.isDestroyed() || this.win.isDestroyed() || this.queue.length >= 5 ||
      (scripted && this.last.length >= 12)) return Promise.resolve(null)
    if (scripted) this.last.push(now)
    return new Promise(resolve => {
      this.queue.push({question,reply:resolve})
      this.next()
    })
  }
  layout(bounds: Electron.Rectangle, fit:number) {
    const layer = this.layer
    if (!layer || this.win.isDestroyed() || layer.webContents.isDestroyed()) return
    if (!this.active()) { if(this.win.contentView.children.includes(layer))this.win.contentView.removeChildView(layer); return }
    this.win.contentView.addChildView(layer)
    layer.setBounds(bounds)
    const wc = layer.webContents
    if (fit !== 1 && bounds.width && bounds.height) {
      const size={width:Math.round(bounds.width/fit),height:Math.round(bounds.height/fit)}
      wc.enableDeviceEmulation({screenPosition:'desktop',screenSize:size,viewPosition:{x:0,y:0},deviceScaleFactor:0,viewSize:size,scale:fit})
    } else wc.disableDeviceEmulation()
  }
  cancelFiles() {
    const file=(r:Request)=>['directory','savefolder','file','upload'].includes(r.question.kind)
    this.queue=this.queue.filter(r=>{if(!file(r))return true;r.reply(null);return false})
    if(this.current && file(this.current))this.finish(this.current,null)
  }
  clear() {
    for (const req of this.queue.splice(0)) req.reply(null)
    if (this.current) this.finish(this.current,null)
  }
  private finish(req: Request, value: Answer) {
    if (this.current !== req) return
    this.current = undefined
    const layer = this.layer!
    this.layer = undefined
    if (!this.win.isDestroyed() && this.win.contentView.children.includes(layer)) this.win.contentView.removeChildView(layer)
    if (!layer.webContents.isDestroyed()) layer.webContents.close()
    req.reply(value)
    this.emit('change')
    if (this.active() && !this.owner.isDestroyed() && !this.win.isDestroyed()) this.owner.focus()
    this.next()
  }
  private next() {
    if (this.current || !this.queue.length) return
    const req = this.current = this.queue.shift()!
    const layer = this.layer = new WebContentsView({webPreferences:{
      partition:'cnm-dialog',sandbox:true,contextIsolation:true,nodeIntegration:false,disableDialogs:true
    }})
    const wc = layer.webContents
    wc.setWindowOpenHandler(()=>({action:'deny'}))
    wc.on('will-navigate',e=>e.preventDefault())
    wc.once('destroyed',()=>this.finish(req,null))
    wc.once('render-process-gone',()=>this.finish(req,null))
    this.setup(wc)
    this.ready = wc.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).then(async()=>{
      if (this.current!==req) return
      this.refresh()
      if (this.active()) wc.focus()
      const script = '('+render.toString()+')('+JSON.stringify(req.question)+')'
      void wc.executeJavaScript(script).then(async(value:Answer)=>{
        if(value!==null && req.question.human){
          const q=req.question
          if(!this.active() || (this.controlled() && (!q.permission || !await this.approve(q.permission,q.origin+' · '+q.message))))value=null
        }
        this.finish(req,value)
      }).catch(()=>this.finish(req,null))
      await wc.executeJavaScript('document.fonts.ready.then(()=>true)')
    }).catch(()=>this.finish(req,null))
    this.emit('change')
    if (this.active()) { this.refresh(); wc.focus() }
  }
}
