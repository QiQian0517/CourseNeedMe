const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cnm-viewport-'))
  for (const step of ['configure','restart']) {
    const result = require('node:child_process').spawnSync(require('electron'),[__filename,step],{
      env:{...process.env,VD_SMOKE_USERDATA:profile},stdio:'inherit',timeout:60000
    })
    assert.equal(result.status,0)
  }
} else require('./learning-harness.cjs')(async ({shell,view,ui,js,raw,tab,url,wait,waitForPage})=>{
  const viewport = id=>raw('browser_viewport',{tab:id})
  const open = async suffix=>{
    const {id}=await raw('browser_open',{url:url+suffix})
    const page=await waitForPage(url+suffix)
    await wait(200)
    return {id,page,...await viewport(id)}
  }
  const dimensions = page=>page.executeJavaScript('[innerWidth,innerHeight]')
  const select=async(label,value)=>{
    await view("(()=>{const el=document.querySelector('select[aria-label=\""+label+"\"]');el.value='"+value+"';el.dispatchEvent(new Event('change',{bubbles:true}))})()")
    await wait(220)
  }
  const start=await viewport(tab)
  if(process.argv[2]==='restart'){
    assert.equal(start.mode,'fixed')
    assert.deepEqual(await js('[innerWidth,innerHeight]'),[1440,900])
    assert.equal((await ui('app.snapshot')).settings.aiAspectRatio,'4:3')
    return
  }
  assert.equal(start.mode,'fixed')
  assert.deepEqual(await js('[innerWidth,innerHeight]'),[1920,1080])
  shell.send('vd:event',{type:'show-view',payload:'settings'})
  await wait(400)
  await select('AI 默认显示方式','ratio')
  await select('AI 默认宽高比','4:3')
  assert.equal((await viewport(tab)).mode,'fixed')
  await js("document.body.innerHTML='<a href=/ratio>ratio</a>';void 0")
  const ratio=await open('ratio')
  assert.equal(ratio.mode,'ratio')
  const [w,h]=await dimensions(ratio.page)
  assert(Math.abs(w/h-4/3)<0.01)
  await select('AI 默认显示方式','window')
  assert.equal((await open('window')).mode,'window')
  await select('AI 默认显示方式','fixed')
  await select('AI 默认分辨率','1440×900')
  const fixed=await open('fixed')
  assert.deepEqual(await dimensions(fixed.page),[1440,900])
  await view("window.api.send('tabs.create',"+JSON.stringify(url+'manual')+")")
  await waitForPage(url+'manual')
  const manual=(await raw('browser_tabs')).find(t=>t.active)
  assert.equal((await viewport(manual.id)).mode,'window')
  console.log('AI modes, real viewport, matched link and manual isolation passed')
},true)
