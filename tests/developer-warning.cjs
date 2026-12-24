const {BrowserWindow}=require('electron')
module.exports=async function answerDeveloperWarning(accept=true) {
  for(let i=0;i<80;i++){
    const modal=BrowserWindow.getAllWindows().find(w=>w.isModal()&&w.isVisible()&&!w.webContents.isLoading())
    if(modal){
      const text=await modal.webContents.executeJavaScript('document.body.innerText')
      if(!text.includes('开发者选项')||!text.includes('风险'))throw Error('unexpected dialog')
      await modal.webContents.executeJavaScript("document.querySelector('#"+(accept?'yes':'no')+"').click()").catch(()=>{})
      return
    }
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  throw Error('developer warning missing')
}
