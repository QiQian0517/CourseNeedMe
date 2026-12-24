import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { permissionModes, risks, type PermissionInfo } from '../../shared/permissions'

// A modal child of the shell, never a tab or an AI input target.
export class Approvals {
  private modal?: BrowserWindow
  private pending?: { id:string; key:string; action:string; state:string; result?:unknown }
  autoApprove: (key: string) => boolean = () => false
  describe: (key:string) => PermissionInfo | undefined = () => undefined
  get waiting(){return this.pending?.state==='waiting'||this.pending?.state==='running'}
  status(id?:string) {
    const p=this.pending
    if(!p || (id && id!==p.id))return null
    const {result,...info}=p
    return {...info,...(id===p.id?{result}:{}),pollAfterMs:2000}
  }
  interrupt() {
    if(this.pending?.state==='waiting')this.cancel(this.pending.id)
  }
  cancel(id:string) {
    const p=this.pending
    if(!p || p.id!==id || p.state!=='waiting')return false
    p.state='cancelled'
    this.modal?.destroy()
    return true
  }
  clear() {
    this.pending=undefined
    this.modal?.destroy()
  }
  async show(parent:BrowserWindow,key:string,detail:string,once:boolean) {
    if(this.modal || parent.isDestroyed())return false
    const info=key==='developer'?{label:'开发者选项',risk:'security' as const,
      description:'实验性功能可能不稳定，导致操作异常。启用「自动同意询问」后，AI 的权限请求可能在未经你逐次确认的情况下获准，存在隐私泄露和误操作风险。'}:key==='all'?{label:'全部允许',risk:'security' as const,
      description:'覆盖内置权限和插件注册的权限。所有连接的 AI 都可使用密码、文件、历史、剪贴板、拓展和打印，并可同意网站访问位置、摄像头、麦克风、外设、局域网和外部应用，可能导致隐私泄露或数据损失。'}:this.describe(key)
    if(!info)return false
    const permission=key!=='developer'&&key!=='all'
    const allowAlways=!permission||permissionModes(info).includes('allow')
    if(!once && permission && !allowAlways)return false
    const risk=risks[info.risk]
    const w=this.modal=new BrowserWindow({parent,modal:true,show:false,frame:false,width:once?540:456,height:348,
      resizable:false,minimizable:false,maximizable:false,skipTaskbar:true,backgroundColor:'#ffffff',
      webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,disableDialogs:true,devTools:false}})
    w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    w.webContents.on('will-navigate',e=>e.preventDefault())
    const html=`<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
    <style>*{box-sizing:border-box}body{--tone:${risk.color};margin:0;border-top:5px solid var(--tone);padding:22px 24px;color:#212538;font:14px/1.55 system-ui;display:flex;flex-direction:column;height:100vh}
    b{color:var(--tone)}h2{font-size:19px;margin:8px 0}p{margin:0 0 10px;color:#50586a}article{overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap;background:#f4f5fa;padding:10px;border-radius:8px}
    footer{display:flex;gap:8px;justify-content:flex-end;margin-top:auto;padding-top:15px}button{font:600 13px system-ui;border:0;border-radius:8px;padding:11px 12px;cursor:pointer;color:#43475a;background:#eef0f6}
    #yes{background:var(--tone);color:white}button:focus-visible{outline:2px solid var(--tone);outline-offset:2px}button:hover{filter:brightness(.94)}
    @media(prefers-color-scheme:dark){body{background:#212331;color:white}p{color:#cfd3de}article{background:#313548}b{color:color-mix(in srgb,var(--tone),white 40%)}}</style>
    <b>CourseNeedMe · ${risk.label}</b><h2>${key==='developer'?'确认开启':once?'本次请求':'持续授权'} · ${info.label}</h2><p>${info.description}</p><article dir=auto></article>
    <footer>${once?'<button id=never>改为始终不允许</button>':''}<button id=no>${once?'不允许':'取消'}</button><button id=yes>${once?'允许一次':'本人已经了解并自行承担风险，确认开启'}</button>${once&&allowAlways?'<button id=always>改为始终允许</button>':''}</footer>`
    return new Promise<boolean|'always'|'never'>(resolve=>{
      const finish=(yes:boolean|'always'|'never'=false)=>{
        if(this.modal===w)this.modal=undefined
        resolve(yes)
        if(!w.isDestroyed())w.destroy()
      }
      w.once('closed',()=>finish())
      w.webContents.once('render-process-gone',()=>finish())
      void w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).then(async()=>{
        if(w.isDestroyed())return
        const answer=w.webContents.executeJavaScript(`new Promise(resolve=>{
          document.querySelector('article').textContent=${JSON.stringify(detail)}
          document.querySelector('#no').focus()
          document.querySelector('#no').onclick=()=>resolve(false)
          document.querySelector('#yes').onclick=()=>resolve(true)
          for(const id of ['never','always']){
            const button=document.getElementById(id)
            if(button)button.onclick=()=>resolve(id)
          }
          document.onkeydown=e=>{if(e.key==='Escape')resolve(false)}
        })`)
        w.show()
        const choice=await answer
        finish(once&&(choice==='never'||(allowAlways&&choice==='always'))?choice:choice===true)
      }).catch(()=>finish())
    })
  }
  start(parent:BrowserWindow,key:string,action:string,detail:string,valid:()=>boolean,
        run:()=>Promise<unknown>,remember:(mode:'off'|'allow')=>void,decline?:()=>void) {
    if(this.waiting || this.modal){decline?.();return this.waiting?this.notice():{ok:false,code:'APPROVAL_BUSY'}}
    const p:NonNullable<Approvals['pending']>=this.pending={id:randomUUID(),key,action,state:'waiting'}
    if(this.autoApprove(key)){
      let allowed=true
      try{allowed=!parent.isDestroyed()&&valid()}catch{allowed=false}
      if(!allowed){p.state='cancelled';decline?.();return this.notice()}
      p.state='running'
      void run().then(result=>{p.result=result;p.state='completed'},()=>{p.state='failed';decline?.()})
      return this.notice()
    }
    void this.show(parent,key,detail,true).then(async yes=>{
      if(this.pending!==p || p.state!=='waiting'){decline?.();return}
      if(!yes || !valid()){p.state=yes?'cancelled':'denied';decline?.();return}
      if(yes==='never'){
        remember('off')
        p.state='denied'
        decline?.()
        return
      }
      if(yes==='always'){
        const confirmed=await this.show(parent,key,'将持续允许所有已连接的 AI 使用这项权限，重启后仍有效。确认后也会执行本次请求。',false)
        if(this.pending!==p || p.state!=='waiting'){decline?.();return}
        if(confirmed!==true || !valid()){p.state=confirmed?'cancelled':'denied';decline?.();return}
        remember('allow')
      }
      p.state='running'
      p.result=await run()
      p.state='completed'
    }).catch(()=>{p.state='failed';decline?.()})
    return this.notice()
  }
  notice(){
    return {ok:false,code:'APPROVAL_PENDING',approval:this.status(),suggestion:'每 2 秒调用 app_status({approvalId:id}) 取原操作结果，不要重复执行。放弃用 app_status({abandon:id})。'}
  }
}
