require('./learning-harness.cjs')(async({ui,assert,raw,wait,view,shell,dir})=>{
  assert.equal((await raw('extension_video',{})).code,'MODEL_REQUIRED')
  assert.equal((await raw('extension_video',{action:'enable'})).canEnable,false)
  await assert.rejects(ui('extensions.set','video',true))
  await ui('plugins.install','official','classic')
  shell.send('vd:event',{type:'show-view',payload:'extensions'})
  await wait(300)
  const click=async s=>{await view('document.querySelector('+JSON.stringify(s)+').click()');await wait(180)}
  const rows=await view("[...document.querySelectorAll('[data-extension]')].map(r=>[r.dataset.extension,r.offsetHeight,r.querySelectorAll('button').length,r.scrollWidth<=r.clientWidth])")
  assert.equal(rows.length,6)
  const yellow=()=>view("Array.from(document.querySelectorAll('.extension-settings.needsSetup'),b=>b.closest('article').dataset.extension)")
  const blocked=()=>view("Array.from(document.querySelectorAll('[role=switch][aria-label=视频理解]'),b=>b.disabled&&getComputedStyle(b).cursor==='not-allowed')")
  assert.deepEqual(await blocked(),[true])
  await click('[data-extension=video] [role=switch]')
  assert.deepEqual(await yellow(),['video'])
  for(const [id,h,n,fit] of rows){
    assert(h<=44&&n===2&&fit,id)
    await ui('extensions.set',id,false)
    await wait(100)
    await click('[data-extension='+id+'] .extension-settings')
    const detail='[data-settings='+id+']'
    const state=()=>view("document.querySelector('"+detail+" [role=switch]').getAttribute('aria-checked')")
    assert.equal(await state(),'false')
    assert.equal((await raw('extension_'+id,{})).enabled,false)
    if(id==='memory'||id==='skill'){
      await click('.preference button')
      if(id==='memory')assert.deepEqual(await ui('extensions.memoryPolicy'),{first:false,required:false,interval:200})
      else assert.equal(await ui('extensions.writing',id),false)
      assert.equal((await raw('extension_'+id,{})).enabled,false)
    }
    if(id==='video'){
      assert.deepEqual(await blocked(),[true])
      assert(await view("document.querySelector('[data-model=sensevoice] .recommended i')&&document.querySelector('[data-model=sensevoice] button').matches(':enabled')"))
      assert(await view("document.querySelector('.extension-detail .warning').innerText.includes('缺少必要组件')"))
      await ui('settings.update',{maxConcurrent:2})
      assert.equal((await ui('app.snapshot')).settings.maxConcurrent,2)
      await assert.rejects(ui('videos.list'))
      if(!process.env.CNM_TEST_MODEL_ROOT){
        await click(detail+' .view-header button')
        continue
      }
      const fs=require('node:fs'),path=require('node:path')
      const folder=path.join(dir,'asr-models','sensevoice')
      assert(!process.env.VD_SMOKE_MODELS)
      fs.mkdirSync(folder,{recursive:true})
      for(const file of ['model.int8.onnx','tokens.txt'])
        fs.copyFileSync(path.join(process.env.CNM_TEST_MODEL_ROOT,'sensevoice',file),path.join(folder,file+'.part'))
      await click('[data-model=sensevoice] button')
      for(let n=0;n<80&&await view("!!document.querySelector('.extension-detail .warning')");n++)await wait(100)
      assert(await view("!!document.querySelector('[data-model=sensevoice] .current')"))
      assert.deepEqual(await blocked(),[false])
      assert.equal(await state(),'false')
    }
    if(id==='classic')assert(await view("document.querySelector('.classic article button').disabled"))
    await click(detail+' [role=switch]')
    assert.equal(await state(),'true')
    await click(detail+' [role=switch]')
    assert.equal(await state(),'false')
    await click(detail+' .view-header button')
    if(id==='video')assert.deepEqual(await yellow(),[])
    await click('[data-extension='+id+'] [role=switch]')
    assert.equal((await raw('extension_'+id,{})).enabled,true)
    if(id==='video'){
      await ui('settings.deleteModel','sensevoice')
      await wait(250)
      assert.equal((await raw('extension_video',{})).code,'MODEL_REQUIRED')
      assert.equal((await ui('app.snapshot')).settings.disabledExtensions.includes('video'),true)
      assert.deepEqual(await yellow(),['video'])
      assert(await view("!!document.querySelector('[data-extension=video] .warning')"))
    }
    console.log(id,h)
  }
})
