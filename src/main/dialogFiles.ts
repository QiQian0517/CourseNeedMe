import { app, type WebContents } from 'electron'
import { basename, dirname, join, relative, isAbsolute, resolve, sep } from 'node:path'
import { lstat, readdir, realpath } from 'node:fs/promises'
import type { DialogLayer } from './dialogLayer'

// Directory contents and the final review stay private without the upload grant.
function reserved(path:string) {
  const inside=(root:string)=>{
    const part=relative(root,path)
    return !part||(!part.startsWith('..')&&!isAbsolute(part))
  }
  return inside(app.getPath('userData')) || inside(app.getPath('appData')) ||
    /^(?:ai-.*\.token|.*\.(?:pem|key|pfx|p12)|id_(?:rsa|ed25519)|NTUSER\..*)$/i.test(basename(path))
}
// Typed paths go through the same visibility checks as directory entries.
function restricted(path:string) {
  return reserved(path) || path.split(sep).some(part=>part.startsWith('.'))
}
async function typedPath(folder:string, raw:string, shared:boolean) {
  const name=raw.trim().replace(/^"(.*)"$/,'$1')
  if(!name || /[\0\r\n]/.test(name) || /^[\\/]{2}/.test(name))return
  if(process.platform==='win32' && (name.replace(/^[a-z]:[\\/]/i,'').includes(':') ||
    name.split(/[\\/]/).some(part=>/^(con|nul|aux|prn|com\d|lpt\d)(\.|$)/i.test(part))))return
  const path=resolve(folder,name)
  if(shared && restricted(path))return
  const real=await realpath(path).catch(()=>null)
  if(!real || (shared && restricted(real)))return
  const stat=await lstat(real).catch(()=>null)
  if(stat?.isFile() || stat?.isDirectory())return {path:real,folder:stat.isDirectory()}
}

export async function chooseFiles(layer:DialogLayer, origin:string, multiple:boolean, valid:()=>boolean,
  shared:boolean, home=app.getPath('downloads')):Promise<string[]> {
  let folder=home, offset=0
  let error=''
  const selected=new Set<string>()
  const shortcuts=[home,app.getPath('desktop'),app.getPath('documents'),app.getPath('home')]
  while(valid()) {
    const canonical=await realpath(folder).catch(()=>null)
    if(!canonical || (shared && restricted(canonical)))return []
    folder=canonical
    const entries=await readdir(folder,{withFileTypes:true}).catch(()=>[])
    if(!valid())return []
    const files=entries.filter(e=>!e.name.startsWith('.') && (e.isFile()||e.isDirectory()) && (!shared||!reserved(join(folder,e.name))))
      .sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name))
    const actions:{label:string;run:()=>void}[]=[]
    const go=(path:string)=>{folder=path;offset=0}
    const add=(label:string,run:()=>void)=>actions.push({label,run})
    if(selected.size)add('确认选择（'+selected.size+'）',()=>{})
    add('↑ 上级目录',()=>go(dirname(folder)))
    shortcuts.forEach((dir,i)=>add(['下载','桌面','文档','主目录'][i],()=>go(dir)))
    if(offset>0)add('上一页',()=>{offset-=60})
    for(const f of files.slice(offset,offset+60)){
      const path=join(folder,f.name)
      if(f.isDirectory())add('📁 '+f.name,()=>go(path))
      else add((selected.has(path)?'☑ ':'☐ ')+f.name,()=>{
        if(selected.has(path))selected.delete(path)
        else {if(!multiple)selected.clear();selected.add(path)}
      })
    }
    if(offset+60<files.length)add('下一页',()=>{offset+=60})
    const answer=await layer.ask({kind:'directory',private:!shared,origin,
      message:(shared?'已授权 AI 上传 · ':'仅你可见 · ')+folder+'\n'+(error||'输入文件路径后按 Enter 确认，输入文件夹路径可跳转。也可在下方点选。'),
      cancel:'取消',choices:actions.map(a=>a.label)})
    if(!valid() || answer===null)return []
    error=''
    if(answer.startsWith('path:')){
      const target=await typedPath(folder,answer.slice(5),shared)
      if(!valid())return []
      if(!target){error='路径不存在或无法访问，请检查路径。';continue}
      if(target.folder){go(target.path);continue}
      if(!multiple)selected.clear()
      selected.add(target.path)
      break
    }
    if(selected.size && answer==='0')break
    actions[Number(answer)]?.run()
  }
  if(!valid() || !selected.size)return []
  const paths=[...selected]
  const answer=await layer.ask({kind:'upload',private:!shared,origin,cancel:'取消',accept:'交给网页',
    message:'下列文件将交给此网站，网站可能立即上传。\n'+paths.join('\n')})
  if(answer===null||!valid())return []
  const checks=await Promise.all(paths.map(async p=>{
    const real=await realpath(p).catch(()=>null)
    return real===p && (!shared || !restricted(real)) && await lstat(p).then(s=>s.isFile(),()=>false)
  }))
  return checks.every(Boolean)&&valid()?paths:[]
}

/** 内置文件夹选择器：逐级浏览目录，返回所选文件夹路径；取消返回 null。 */
export async function chooseFolder(layer:DialogLayer, origin:string, valid:()=>boolean, start:string, home=app.getPath('downloads')):Promise<string|null> {
  let folder=start||home, offset=0, error=''
  const shortcuts=[home,app.getPath('desktop'),app.getPath('documents'),app.getPath('home')]
  while(valid()) {
    const canonical=await realpath(folder).catch(()=>null)
    if(!canonical)return null
    const stat=await lstat(canonical).catch(()=>null)
    if(stat?.isFile()){folder=dirname(canonical);continue}
    if(!stat?.isDirectory())return null
    folder=canonical
    const entries=await readdir(folder,{withFileTypes:true}).catch(()=>[])
    if(!valid())return null
    const dirs=entries.filter(e=>!e.name.startsWith('.') && e.isDirectory())
      .sort((a,b)=>a.name.localeCompare(b.name))
    const actions:{label:string;run:()=>void}[]=[]
    const go=(path:string)=>{folder=path;offset=0}
    const add=(label:string,run:()=>void)=>actions.push({label,run})
    add('✓ 选择此文件夹',()=>{})
    add('↑ 上级目录',()=>go(dirname(folder)))
    shortcuts.forEach((dir,i)=>add(['下载','桌面','文档','主目录'][i],()=>go(dir)))
    if(offset>0)add('上一页',()=>{offset-=60})
    for(const f of dirs.slice(offset,offset+60)){
      add('📁 '+f.name,()=>go(join(folder,f.name)))
    }
    if(offset+60<dirs.length)add('下一页',()=>{offset+=60})
    const answer=await layer.ask({kind:'savefolder',private:false,origin,
      message:'选择保存文件夹 · '+folder+'\n'+(error||'输入文件夹路径后按 Enter 跳转；也可点击下方文件夹或快捷入口。'),
      cancel:'返回',choices:actions.map(a=>a.label)})
    if(!valid()||answer===null)return null
    error=''
    if(answer.startsWith('path:')){
      const target=await typedPath(folder,answer.slice(5),false)
      if(!valid())return null
      if(!target){error='路径不存在或无法访问，请检查路径。';continue}
      if(target.folder){go(target.path);continue}
      error='请输入文件夹路径，而不是文件。';continue
    }
    if(answer==='0')return folder
    actions[Number(answer)]?.run()
  }
  return null
}

export function interceptFiles(wc:WebContents, layer:DialogLayer, controlled:()=>boolean, allowed:()=>boolean, ask:(origin:string,valid:()=>boolean)=>Promise<boolean>|undefined) {
  let generation=0, pending=false, enabled=false
  const client=wc.debugger
  wc.on('did-start-navigation',d=>{if(d.isMainFrame&&!d.isSameDocument){generation++;layer.cancelFiles()}})
  client.on('detach',()=>{enabled=false;generation++;layer.cancelFiles()})
  client.on('message',async (_,event,info)=>{
    if(event!=='Page.fileChooserOpened'||pending||!enabled||!info.backendNodeId)return
    const epoch=generation
    let shared=allowed(), once=false
    const valid=()=>!wc.isDestroyed() && epoch===generation && enabled && (!shared || once || allowed())
    pending=true
    try{
      const {frameTree}=await client.sendCommand('Page.getFrameTree')
      const find=(node:any):any=>node.frame.id===info.frameId ? node.frame :
        node.childFrames?.map(find).find(Boolean)
      const origin=find(frameTree)?.securityOrigin
      if(!valid()||!origin||!/^https?:/.test(origin))return
      if(!shared && controlled()){
        const request=ask(origin,valid)
        if(request){
          if(!await request || !valid())return
          once=shared=true
        }
      }
      if(!shared && controlled()){
        const action=await layer.ask({kind:'file',origin,cancel:'取消',accept:'选择本机文件',
          human:true,message:'AI 上传本地文件尚未授权。可在右侧 AI 控制的「AI权限管理」开启，或由用户手动选择。'})
        if(action===null||!valid())return
      }
      const files=await chooseFiles(layer,origin,info.mode==='selectMultiple',valid,shared)
      if(valid() && files.length){
        await client.sendCommand('DOM.setFileInputFiles',{backendNodeId:info.backendNodeId,files})
      } else if(valid()) {
        const {object}=await client.sendCommand('DOM.resolveNode',{backendNodeId:info.backendNodeId})
        if(object.objectId){
          try {
            await client.sendCommand('Runtime.callFunctionOn',{objectId:object.objectId,
              functionDeclaration:"function(){this.dispatchEvent(new Event('cancel',{bubbles:true}))}"})
          } finally {await client.sendCommand('Runtime.releaseObject',{objectId:object.objectId})}
        }
      }
    } catch { /* Document or node disappeared. No fallback to a different target. */ }
    finally { pending=false }
  })
  try {
    client.attach()
    void client.sendCommand('Page.enable').then(()=>client.sendCommand('Page.setInterceptFileChooserDialog',{enabled:true}))
      .then(()=>{enabled=true}).catch(()=>{enabled=false})
  } catch { /* Another debugger owns this target. Keep file controls manual. */ }
  return {ready:()=>enabled,reset:()=>{generation++;layer.cancelFiles()}}
}
