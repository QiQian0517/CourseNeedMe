const {BrowserWindow}=require('electron')
const wait=require('node:timers/promises').setTimeout
module.exports=async (yes=true, once=false,verification=false)=>{
  for(let i=0;i<100;i++){
    const modal=BrowserWindow.getAllWindows().find(w=>w.isModal() && w.isVisible() && w.webContents.getURL().startsWith('data:text/html'))
    if(modal){
      if(verification && await modal.webContents.executeJavaScript("!!document.querySelector('#always')"))throw Error('unexpected permanent grant')
      const text=await modal.webContents.executeJavaScript("document.querySelector('#yes')?.textContent")
      if(text!==(once?'允许一次':'本人已经了解并自行承担风险，确认开启'))throw Error('Unexpected approval')
      await modal.webContents.executeJavaScript("document.querySelector('#"+(typeof yes==='string'?yes:yes?'yes':'no')+"').click()").catch(()=>{})
      await wait(120)
      return
    }
    await wait(30)
  }
  throw Error('Modal not found')
}