require('./learning-harness.cjs')(async ({assert,raw,js,tab,run,wait,page})=>{
  await assert.rejects(raw('memory_save',{scope:'cnm / 短暂场景',body:'invalid'}),/scope/)
  await raw('memory_save',{scope:'http://127.0.0.1:1234/',when:'短暂场景',body:'限时采集'})
  assert.equal((await raw('memory_find',{tab,query:'限时采集'})).total,1)
  assert.equal((await raw('memory_find',{scope:'example.org',query:'限时采集'})).total,0)
  const previous=page.getBackgroundThrottling()
  const region={x:20,y:120,width:101,height:91}
  const args={region,color:'#003366'}
  await js('window.clicks=0;flash.onclick=()=>window.clicks++;void 0')
  for (const action of ['observe','click']) {
    const {definition}=await raw('workflow_fast_response',{...args,action})
    assert(definition)
    await raw('workflow_validate',{tab,definition})
    const result=await run(definition)
    assert.match(result.learningHint,/memory_save/)
    assert.equal(await js('window.clicks'),action==='click'?1:0,JSON.stringify(result).slice(0,450))
  }
  const percent={x:0,y:0,width:100,height:100,unit:'percent'}
  const generated=await raw('workflow_fast_response',{...args,region:percent,action:'click',threshold:0.001})
  assert.deepEqual(generated.definition.watch[0].region,percent)
  await assert.rejects(raw('workflow_fast_response',{...args,region:{...percent,x:1}}))
  await assert.rejects(raw('workflow_fast_response',{...args,region:{...percent,unit:'fraction'}}))
  const locate=async definition=>(await raw('workflow_validate',{tab,definition,mode:'locate'})).visual[0]
  const full=await locate(generated.definition)
  assert(full.matched && full.viewportCenter.y>100)
  const px=await raw('workflow_fast_response',{...args,region:{...percent,unit:'px'}})
  assert.equal((await locate(px.definition)).matched,false)
  assert.equal((await run(generated.definition)).state,'completed')
  assert.equal(await js('window.clicks'),2)
  const watch=Array.from({length:64},(_,i)=>({id:'c'+i,region,source:'color',
    color:i%2?'#eeffff':'#003366',threshold:0.5,once:true}))
  const definition={schemaVersion:1,watch:[...watch,{id:'diff',region,source:'change'}],
    steps:[{op:'wait',watch:'c62',timeoutMs:2500},{op:'return',value:1}]}
  const probe=await raw('workflow_validate',{tab,definition,mode:'locate'})
  assert.equal(probe.visual.length,65)
  assert.equal(probe.visual.filter(v=>v.matched).length,32)
  assert.equal(probe.visual[64].baseline,true)
  assert.equal(probe.visual[64].matched,null)
  assert.equal(probe.visual[1].pixels,0)
  assert(Math.abs(probe.visual[0].viewportCenter.x-70)<2)
  assert.equal(await js('window.clicks'),2)
  const multi=await run(definition)
  assert.equal(multi.state,'completed',JSON.stringify(multi).slice(0,450))
  assert.equal(Object.keys(multi.stats.regions).length,1)
  assert.equal(multi.hits,32)
  assert.equal(page.getBackgroundThrottling(),previous)
  console.log('65 visual conditions',multi.hits,multi.ms)
  const job=await raw('workflow_run',{tab,definition:{schemaVersion:1,steps:[{op:'sleep',ms:1200}]}})
  let polls=0
  while(!(await raw('workflow_status',{runId:job.runId})).done)assert(++polls<12)
  console.log('polls during 1200ms',polls)
  await raw('browser_screenshot',{tab})
  await wait(1550)
  const s=await raw('browser_screenshot',{tab})
  assert(s.timingHint.sinceScreenshotMs>=1500)
  assert.match(s.timingHint.next,/workflow_fast_response/)
  assert(!(await raw('browser_screenshot',{tab})).timingHint)
},true)
