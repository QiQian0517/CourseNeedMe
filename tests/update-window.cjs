const {net,BrowserWindow,dialog}=require('electron')
const original=net.fetch
let count=0, slow=false,openUrl=''
net.fetch=(url,opts)=>{
  if (!String(url).endsWith('/CourseNeedMe/releases/latest')) return original.call(net,url,opts)
  count++
  if(slow)return new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('cancel'))))
  return Promise.resolve(Response.json({draft:false,prerelease:false,tag_name:'v99.1.2'}))
}
require('electron').shell.openExternal=async url=>{openUrl=url}
require('./learning-harness.cjs')(async({assert,shell,view,wait})=>{
  const until=async fn=>{for(let i=0;i<80;i++){if(await fn())return;await wait(80)}throw Error('timeout')}
  await until(()=>view("!!document.querySelector('.update button')"))
  const click=async (selector,label)=>view("Array.from(document.querySelectorAll('"+selector+" button')).find(b=>b.textContent.trim()==='"+label+"').click()")
  await click('.update','在 GitHub 查看')
  await until(()=>openUrl.endsWith('/tag/v99.1.2'))
  slow=true
  for(const selector of ['.update','.settings-view']){
    if(selector==='.settings-view'){
      shell.send('vd:event',{type:'show-view',payload:'settings'})
      await until(()=>view("!!document.querySelector('.settings-view')"))
    }
    const before=count
    await click(selector,'一键更新')
    await until(()=>count>before)
    const win=BrowserWindow.getAllWindows().find(w=>w.isModal()&&w.isVisible())
    assert(win)
    assert(await win.webContents.executeJavaScript("!!document.querySelector('progress')"))
    win.close()
    await wait(350)
    assert(win.isDestroyed())
  }
  console.log('Update notice, GitHub link, settings and download cancellation passed')
})
