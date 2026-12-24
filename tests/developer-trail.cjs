const { BrowserWindow } = require('electron')
require('./learning-harness.cjs')(async({raw,ui,view,shell,tab,assert,wait})=>{
  const show=async page=>{shell.send('vd:event',{type:'show-view',payload:page});await wait(300)}
  const entry="document.querySelector('button.entry[title=开发者选项]')"
  const toggle=async()=>{await view("document.querySelector('input[aria-label=开发者选项]').click()");await wait(250)}
  await show('settings')
  assert(!await view('!!'+entry))
  await toggle()
  await require('./developer-warning.cjs')(false)
  await wait(180)
  assert(!await view('!!'+entry))
  assert(!(await ui('settings.update',{})).developerMode)
  await toggle()
  await require('./developer-warning.cjs')()
  await wait(250)
  assert(await view("document.querySelector('button.entry[title=开发者选项]').nextElementSibling?.title==='设置'"))
  await view(entry+'.click()')
  await wait(250)
  assert.deepEqual(await view("Array.from(document.querySelector('.sidebar select').options,o=>o.value)"),['0','5','10','20'])
  const select=async n=>{
    await view("(()=>{const s=document.querySelector('.sidebar select');s.value='"+n+"';s.dispatchEvent(new Event('change'))})()")
    await wait(200)
  }
  const move=async x=>{await raw('mouse_move',{tab,x,y:200,unit:'px',durationMs:300});await wait(80)}
  await move(100)
  const overlay=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('data:text/html')&&w.webContents.getURL().includes('pointer'))
  const state=()=>overlay.webContents.executeJavaScript("Array.from(document.querySelectorAll('#trail path'),p=>p.getAnimations()[0]?.effect.getTiming().duration)")
  assert.deepEqual(await state(),[])
  for(const n of [5,10,20]){
    await select(n)
    await move(n===10?120:540)
    const times=await state()
    assert(times.length>0&&times.every(t=>t===n*1000),JSON.stringify(times))
    if(n===5){await wait(5200);assert.deepEqual(await state(),[])}
    if(n===10){await select(0);assert.deepEqual(await state(),[])}
  }
  await ui('ai.change','pause')
  await wait(150)
  assert.deepEqual(await state(),[])
  await ui('ai.change','resume')
  await wait(300)
  await move(100)
  assert((await state()).length>0)
  await show('settings')
  await toggle()
  assert(!await view('!!'+entry))
  assert.deepEqual(await state(),[])
},true)
