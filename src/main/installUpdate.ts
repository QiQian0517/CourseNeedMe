import {app, BrowserWindow, net, dialog} from 'electron'
import {existsSync} from 'node:fs'
import {access, readdir, chmod, copyFile, mkdtemp, rm, stat} from 'node:fs/promises'
import {basename,dirname,join,resolve} from 'node:path'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {once} from 'node:events'
import {latest,newer} from './update'
import {packageFor,portableSwap,verifiedDownload} from './updateFiles'

const run=promisify(execFile)
const system=join(process.env.SystemRoot||'C:\\Windows','System32')
const portable=process.platform==='win32'&&existsSync(join(process.resourcesPath,'portable.flag'))
let busy=false

async function launch(program:string,args:string[],env=process.env){
  const child=spawn(program,args,{cwd:app.getPath('temp'),env,windowsHide:true,detached:true,stdio:'ignore'})
  await once(child,'spawn')
  child.unref()
}

async function prepare(file:string,tmp:string) {
  if(process.platform==='win32'&&!portable){
    return ()=>launch(file,['/S','--updated','--force-run'])
  }
  const mac=process.platform==='darwin'
  const old=mac?resolve(process.execPath,'../../..'):portable?dirname(process.execPath):process.env.APPIMAGE
  if(!old||!existsSync(old)||dirname(old)===old||!app.isPackaged)throw Error('请从正式安装目录运行应用')
  if(mac&&!old.endsWith('.app'))throw Error('请先将应用移到应用程序目录')
  if(portable && (!existsSync(join(old,'resources','portable.flag'))||basename(process.execPath)!=='CourseNeedMe.exe'))
    throw Error('无法识别免安装目录')
  const stage=await mkdtemp(join(dirname(old),'.cnm-update-'))
  try {
    const next=join(stage,basename(old))
    if(portable){
      const entries=await readdir(old,{withFileTypes:true})
      if(entries.some(e=>e.isSymbolicLink() || (e.isDirectory() && !['locales','resources'].includes(e.name))))
        throw Error('请将免安装版单独放在一个目录中，避免移动其他文件夹')
      await run(join(system,'tar.exe'),['-xf',file,'-C',stage,'--strip-components','1'],{windowsHide:true})
      for(const path of ['CourseNeedMe.exe','resources/app.asar','resources/portable.flag','resources/decoder/ffmpeg.exe'])
        if(!(await stat(join(stage,path))).size)throw Error('免安装包不完整')
      return ()=>launch(join(system,'WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(portableSwap,'utf16le').toString('base64')],
        {...process.env,CNM_PID:String(process.pid),CNM_NEXT:stage,CNM_OLD:old})
    }
    if(mac){
      const mount=join(tmp,'mount')
      await run('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,file])
      try {
        await run('/usr/bin/ditto',[join(mount,'CourseNeedMe.app'),next])
        await run('/usr/bin/codesign',['--verify','--deep','--strict',next])
      } finally {await run('/usr/bin/hdiutil',['detach',mount])}
    }else{
      await copyFile(file,next)
      await chmod(next,0o755)
    }
    await access(next)
    return ()=>launch('/bin/sh',['-c',`
      while kill -0 "$1" 2>/dev/null; do sleep 1; done
      mv "$2" "$3/previous" || exit 1
      mv "$4" "$2" || { mv "$3/previous" "$2"; exit 1; }
      if [ "$5" = darwin ]; then /usr/bin/open "$2"; else exec "$2"; fi
    `,'cnm',String(process.pid),old,stage,next,process.platform])
  }catch(e){await rm(stage,{recursive:true,force:true});throw e}
}

export async function installUpdate(parent:BrowserWindow){
  if(busy||!parent||parent.isDestroyed())return
  busy=true
  const controller=new AbortController()
  const win=new BrowserWindow({parent,modal:true,width:470,height:234,resizable:false,autoHideMenuBar:true,
    title:'CourseNeedMe · 应用更新',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}})
  let tmp='',handoff=false,locked=false
  win.on('close',e=>{if(locked)e.preventDefault()})
  win.on('closed',()=>controller.abort())
  const progress=(text:string,n:number)=>{
    if(win.isDestroyed())return
    win.setProgressBar(n)
    void win.webContents.executeJavaScript('document.querySelector("b").textContent='+JSON.stringify(text)+';document.querySelector("progress").value='+n).catch(()=>{})
  }
  try{
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(`<!doctype html><meta charset=utf-8>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
    <style>body{font:14px system-ui;color-scheme:light dark;color:CanvasText;background:Canvas;padding:20px}progress{width:100%;accent-color:#6749ed;margin:18px 0}small{display:block;line-height:1.7}</style>
    <b>正在检查 GitHub 正式版本…</b><progress max="1"></progress><small>仅下载本机需要的安装包，校验后自动退出并重启。请保存工作。下载期间关闭窗口可取消。</small>`))
    const request=(url:string,ms:number)=>net.fetch(url,{credentials:'omit',cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(ms)])})
    const res=await request(latest,15000)
    if(!res.ok)throw Error('无法连接 GitHub，请稍后重试')
    const release=await res.json()
    const tag=newer(app.getVersion(),release)
    if(!tag){
      if(!/^v\d+\.\d+\.\d+$/.test(release?.tag_name))throw Error('版本信息异常')
      progress('当前已是最新版本',1)
      await new Promise(r=>setTimeout(r,1600))
      return
    }
    if(!app.isPackaged)throw Error('请在正式安装版或免安装版中更新')
    const name=packageFor(tag,process.platform,process.arch,portable)
    const url='https://github.com/QiQian0517/CourseNeedMe/releases/download/'+tag+'/'+name
    const asset=release.assets.find((a:any)=>a.name===name&&a.browser_download_url===url&&a.state==='uploaded')
    if(!asset)throw Error('未找到匹配的安装包，请在 GitHub 查看')
    tmp=await mkdtemp(join(app.getPath('temp'),'cnm-upgrade-'))
    const file=join(tmp,name)
    progress('正在连接 '+tag+' · '+name.split('-').slice(2).join('-'),0)
    let last=0
    await verifiedDownload(await request(url,900000),file,asset.size,asset.digest,n=>{
      if(Date.now()-last<180&&n!==asset.size)return
      last=Date.now()
      progress(tag+' · '+(n/1048576).toFixed(1)+' / '+(asset.size/1048576).toFixed(1)+' MiB · '+Math.floor(n*100/asset.size)+'%',n/asset.size)
    })
    controller.signal.throwIfAborted()
    locked=true
    progress('SHA-256 校验通过，正在准备安装…',1)
    const apply=await prepare(file,tmp)
    if(parent.isDestroyed())return
    await apply()
    handoff=true
  }catch(e){
    if(!controller.signal.aborted&&!parent.isDestroyed()){
      if(!win.isDestroyed())win.hide()
      await dialog.showMessageBox(parent,{type:'error',message:'更新未完成，当前版本仍可使用',detail:(e as Error).message+'\n也可以在 GitHub 查看并下载。'})
    }
  }finally{
    if(!win.isDestroyed())win.destroy()
    if(tmp&&(!handoff||portable||process.platform!=='win32'))await rm(tmp,{recursive:true,force:true}).catch(()=>{})
    busy=false
    if(handoff)app.quit()
  }
}
