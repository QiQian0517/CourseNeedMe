const { BrowserWindow } = require('electron')
require('./learning-harness.cjs')(async ({ assert, ui, shell, view, wait }) => {
  const win = BrowserWindow.fromWebContents(shell)
  if (win.isMaximized()) win.unmaximize()
  win.setSize(940, 720)
  await wait(600)
  const original = (await ui('app.snapshot')).tabs
  const tabs = Array.from({ length: 24 }, (_, i) => ({
    ...original.tabs[0], id: 100 + i, title: 'Test tab ' + i
  }))
  const select = async (i) => {
    shell.send('vd:event', {type:'tabs',payload:{...original,tabs,activeTabId:tabs[i].id}})
    await wait(420)
  }
  const layout = () => view(`(() => {
    const strip=document.querySelector('.tab-strip')
    const rect=el=>el.getBoundingClientRect()
    const box=rect(strip)
    const active=strip.querySelector('.tab.active')
    const add=[...strip.querySelectorAll('.new-tab')]
    const inside=el=>{
      const b=rect(el)
      return b.left>=box.left && b.right<=box.right+0.5 &&
        el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))
    }
    return {buttons:add.map(inside), positions:add.map(el=>rect(el).left),
      visible:inside(active),x:Math.round(rect(active).left+12),y:Math.round(rect(active).top+12),
      width:rect(active).width,overflow:strip.scrollWidth-strip.clientWidth}
  })()`)
  await select(0)
  const initial=await layout()
  console.log('crowded strip',initial)
  assert.deepEqual(initial.buttons,[true,true])
  await select(tabs.length-1)
  const last=await layout()
  assert(last.visible)
  shell.sendInputEvent({type:'mouseMove',x:last.x,y:last.y})
  await wait(740)
  const expanded=await layout()
  console.log('last hovered',expanded)
  assert(expanded.visible && expanded.width >= 239)
  assert.deepEqual(expanded.buttons,[true,true])
  assert.deepEqual(expanded.positions,initial.positions)
  assert.equal(expanded.overflow,0)
  shell.sendInputEvent({type:'mouseMove',x:3,y:60})
  await wait(350)
  win.setSize(780,680)
  await wait(400)
  const narrow=await layout()
  assert(narrow.visible)
  assert.deepEqual(narrow.buttons,[true,true])
  for (const selector of ['.new-tab:not(.private-tab)', '.private-tab']) {
    await select(tabs.length-1)
    await view("document.querySelector('"+selector+"').click()")
    await wait(280)
    const state=(await ui('app.snapshot')).tabs
    assert.equal(state.tabs.find(t=>t.id===state.activeTabId).incognito,selector==='.private-tab')
    assert.equal(state.tabs.length,original.tabs.length+(selector==='.private-tab'?2:1))
  }
})
