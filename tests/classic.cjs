require('./learning-harness.cjs')(async ({ assert, ui, view, wait, serve, shell }) => {
  await assert.rejects(ui('extensions.set','classic',true))
  await ui('plugins.install','official','classic')
  const { BrowserWindow, webContents } = require('electron')
  // Minimal 100x100 SWF with a single green frame.
  const bits = '01100' + [0, 2000, 0, 2000].map(n => n.toString(2).padStart(12,'0')).join('')
  const rect = bits.padEnd(56,'0').match(/.{8}/g).map(s=>parseInt(s,2))
  const swf = Buffer.from([70,87,83,8,0,0,0,0,...rect,0,12,1,0,67,2,0,200,50,64,0,0,0])
  swf.writeUInt32LE(swf.length,4)
  let visits=0
  const server = serve((req,res)=>{
    if(req.url==='/')visits++
    if(req.url==='/a.swf') {
      res.setHeader('Content-Type','application/x-shockwave-flash')
      return res.end(swf)
    }
    res.setHeader('Content-Type','text/html')
    res.end('<script>window.early=typeof window.attachEvent</script><embed src="/a.swf" type="application/x-shockwave-flash" width="100" height="100">')
  })
  await new Promise(r => server.listen(0,'127.0.0.1',r))
  const origin = 'http://127.0.0.1:'+server.address().port
  await ui('extensions.set','classic',true)
  await wait(200)
  assert(await view("!!document.querySelector('[data-toolbar=classic]:disabled + .open-history')"))
  await ui('extensions.set','classic',false)
  await wait(150)
  assert(await view("!!document.querySelector('.toolbar .omnibox + .open-history')"))
  await webContents.getAllWebContents().find(w=>w.getURL().includes('newtab.html')).loadURL(origin+'/')
  await wait(500)
  const wc=webContents.getAllWebContents().find(w=>w.getURL()===origin+'/')
  assert(wc)
  assert.equal(await wc.executeJavaScript('typeof window.RufflePlayer'),'undefined')
  await assert.rejects(()=>ui('classic.open'))
  const hidden=()=>view("!document.querySelector('[data-toolbar=classic]') && !!document.querySelector('.toolbar .omnibox + .open-history')")
  assert(await hidden())
  await ui('extensions.set','classic',true)
  await wait(200)
  assert(await view("!!document.querySelector('[data-toolbar=classic] + .open-history')"))
  assert(await view("getComputedStyle(document.querySelector('[data-toolbar=classic] i')).color === getComputedStyle(document.querySelector('.open-history i')).color"))
  const before=visits
  const loaded=new Promise(resolve=>wc.once('did-finish-load',resolve))
  await view("document.querySelector('[data-toolbar=classic]').click()")
  await loaded
  assert.equal(await wc.executeJavaScript('window.early'),'function')
  await wait(400)
  assert.equal(visits,before+1)
  assert(await view("!!document.querySelector('[data-toolbar=classic] .fa-brands.fa-internet-explorer')"))
  assert.equal(await view("document.querySelector('[data-toolbar=classic]').getAttribute('aria-pressed')"), 'true')
  assert(await view("getComputedStyle(document.querySelector('[data-toolbar=classic] i')).color === getComputedStyle(document.querySelector('.open-history i')).color"))
  if (process.env.CLASSIC_TOOLBAR) {
    const rect = await view(`(() => {
      const r = document.querySelector('[data-toolbar=classic]').getBoundingClientRect()
      return { x: Math.floor(r.x)-8, y: Math.floor(r.y)-4, width: 112, height: Math.floor(r.height)+8 }
    })()`)
    require('node:fs').writeFileSync(process.env.CLASSIC_TOOLBAR, (await shell.capturePage(rect)).toPNG())
  }
  await view("if(!document.querySelector('.extensions-view'))document.querySelector('.activity-bar [title=拓展]').click()")
  await wait(250)
  await view("document.querySelector('[data-extension=classic] .extension-settings').click()")
  await wait(200)
  assert(await view("document.querySelector('.classic').innerText.includes('本地播放器')"))
  await ui('classic.open')
  const local=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('cnm-classic:'))
  assert(local)
  const check=async (target,selector)=>{
    for(let n=0;n<80;n++){
      if(await target.executeJavaScript(`document.querySelector('${selector}')?.readyState===2`))return
      await wait(150)
    }
    throw Error(await target.executeJavaScript(`JSON.stringify([location.href,document.body.innerText,document.querySelector('${selector}')?.readyState,typeof window.RufflePlayer])`))
  }
  await local.webContents.executeJavaScript(`{
    const dt=new DataTransfer()
    dt.items.add(new File([new Uint8Array([${[...swf]}])],'sample.swf'))
    document.querySelector('input').files=dt.files
    document.querySelector('input').dispatchEvent(new Event('change'))
  }`)
  await check(local.webContents,'ruffle-player')
  await local.webContents.executeJavaScript("document.querySelector('ruffle-player').play()")
  await wait(700)
  const img = await local.webContents.capturePage()
  const pixels = img.toBitmap()
  const mid = Math.floor(pixels.length/8)*4
  assert(pixels[mid+1] > 145 && pixels[mid+2] < 135, 'Expected the green SWF frame')
  console.log('Local SWF rendered')

  await check(wc,'ruffle-embed')
  console.log('Embedded SWF loaded')
  await wc.executeJavaScript("document.querySelector('ruffle-embed').play()")
  await wait(500)
  const frame = (await wc.capturePage({x:40,y:40,width:10,height:10})).toBitmap()
  assert(frame[1] > 145 && frame[2] < 135, 'Expected the embedded green SWF frame')
  await wc.loadURL(origin+'/reload')
  assert.equal(await wc.executeJavaScript('window.early'),'function')
  await check(wc,'ruffle-embed')
  await wc.loadURL(origin.replace('127.0.0.1','localhost')+'/')
  assert.equal(await wc.executeJavaScript('window.early'),'undefined')
  assert.equal(await wc.executeJavaScript('typeof window.RufflePlayer'),'undefined')
  await wc.loadURL(origin+'/')
  await check(wc,'ruffle-embed')
  await view("document.querySelector('[data-toolbar=classic]').click()")
  await wait(500)
  assert.equal(await wc.executeJavaScript('typeof window.RufflePlayer'),'undefined')
  await ui('classic.site',origin,true)
  await check(wc,'ruffle-embed')
  await ui('extensions.set','classic',false)
  await wait(500)
  assert(await hidden())
  assert(local.isDestroyed())
  assert.equal(await wc.executeJavaScript('typeof window.RufflePlayer'),'undefined')
})
