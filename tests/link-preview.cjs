const { BrowserWindow } = require('electron')
require('./learning-harness.cjs')(async ({ raw, view, js, url, tab, assert, wait, waitForPage }) => {
  await js(`document.body.innerHTML = '<div id="sc" style="height:100px;overflow:auto"><div style="height:650px"></div><a href="/same">hidden copy</a><br><a href="/deep">deep</a></div><a href="/same">visible</a><div id="host"></div><a href="/many?a">A</a><a href="/many?b">B</a><a href="/only?secret=1">only</a>'
    document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<a href="/shadow">shadow</a>'
    window.clicks=0
    document.addEventListener('click',e=>{e.preventDefault();window.clicks++},true)
    void 0`)
  await view("window.addressCount=0; window.api.on('ai-address',e=>{if(e)window.addressCount++});void 0")
  const overlay = BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('data:text/html') &&
    w.webContents.getURL().includes('pointer'))
  assert(overlay,'pointer overlay is present')
  await overlay.webContents.executeJavaScript(`
    window.flashes=0
    window.watch=setInterval(()=>{
      const ring=document.getElementById('ring')
      const anim=ring.getAnimations()[0]
      if(anim&&anim!==window.lastFlash&&anim.currentTime>=190){
        window.lastFlash=anim
        window.flashes++
      }
    },16)
    void 0`)
  async function check(path,match,absolute=false){
    const href=new URL(path,url).href
    const before=await view('window.addressCount')
    const flashes=await overlay.webContents.executeJavaScript('window.flashes')
    const count=(await raw('browser_tabs')).length
    const next=await raw('browser_open',absolute?{url:href}:{tab,path})
    await waitForPage(href)
    assert.equal((await raw('browser_tabs')).length,count+1)
    assert.equal(await view('window.addressCount'),before+(match?0:1),path)
    if(match)assert((await overlay.webContents.executeJavaScript('window.flashes'))>flashes,'click ring '+path)
    assert.equal(await js('window.clicks'),0)
    assert.equal(await js('location.href'),url)
    await raw('browser_close',{tab:next.id})
    await wait(250)
    if(!(await raw('browser_tabs')).find(t=>t.id===tab)?.active)await raw('browser_switch',{tab})
  }
  await check('/same',true,true)
  assert.equal(await js("document.getElementById('sc').scrollTop"),0)
  await check('/deep',true)
  assert((await js("document.getElementById('sc').scrollTop"))>0)
  await check('/shadow',true)
  await check('/only',true)
  await check('/many',false)
  await check('/many?b',true)
  await check('/unknown',false)
  console.log('Matched link animation, nested scroll, shadow link, ambiguity, fallback and no real clicks passed')
},true)
