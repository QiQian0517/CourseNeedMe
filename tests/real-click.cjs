require('./learning-harness.cjs')(async ({raw,js,assert,tab,url,wait})=>{
  await js(`
    document.body.innerHTML='<button style="position:absolute;left:40px;top:80px;width:120px;height:44px">Press</button><a style="position:absolute;right:60px;top:300px" href="/exact?q=1">Follow</a>'
    window.events=[]
    for(const type of ['mousemove','pointerdown','mousedown','mouseup','click'])
      document.addEventListener(type,e=>{events.push([type,e.clientX,e.clientY]);if(type==='click'&&window.prevent)e.preventDefault()})
    window.prevent=true
    void 0
  `)
  const click=async options=>{
    const s=await raw('page_snapshot',{tab})
    return raw('browser_click',{tab,snapshot:s.snapshot,element:s.elements.find(e=>e.label==='Press').id,...options})
  }
  const take=async()=>{await wait(70);return js('events.splice(0)')}
  const check=events=>{
    const moves=events.filter(e=>e[0]==='mousemove')
    assert(moves.length>=3,JSON.stringify(events))
    assert.deepEqual(events.filter(e=>e[0]!=='mousemove').map(e=>e[0]),['pointerdown','mousedown','mouseup','click'])
    assert.deepEqual(moves.at(-1).slice(1),events.at(-1).slice(1))
    console.log('moves',moves.length,moves[0],moves.at(-1))
  }
  await click({})
  assert(!(await take()).some(e=>e[0]==='mousedown'))
  await raw('mouse_move',{tab,x:400,y:350,unit:'px'})
  await take()
  await click({realClick:true})
  const buttonEvents=await take()
  check(buttonEvents)
  await assert.rejects(raw('browser_open',{tab,path:'/exact',realClick:true}),/精确匹配/)
  assert.equal((await raw('browser_open',{url:new URL('/exact?q=1',url).href,realClick:true})).id,tab)
  const linkEvents=await take()
  check(linkEvents)
  assert.deepEqual(linkEvents[0].slice(1),buttonEvents.at(-1).slice(1))
  assert.equal(await js('location.href'),url)
  await js("document.querySelector('a').addEventListener('mouseenter',e=>e.target.href='/changed',{once:true});void 0")
  await raw('mouse_move',{tab,x:400,y:350,unit:'px'})
  await assert.rejects(raw('browser_open',{tab,path:'/exact?q=1',realClick:true}))
  assert(!(await take()).some(e=>e[0]==='mousedown'))
  await js("document.querySelector('a').href='/exact?q=1';window.prevent=false;document.querySelector('a').target='_blank';void 0")
  const result=await raw('browser_open',{tab,path:'/exact?q=1',realClick:true})
  assert.equal(result.new_tabs.length,1)
  assert.equal(result.id,result.new_tabs[0])
},true)
