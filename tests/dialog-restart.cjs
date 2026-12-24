if (!process.versions.electron) {
  const profile=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'cnm-dialog-grant-'))
  for(const mode of ['grant','revoke','verify']){
    const child=require('node:child_process').spawnSync(require('electron'),[__filename,mode],{
      env:{...process.env,VD_SMOKE_USERDATA:profile},stdio:'inherit',timeout:40000
    })
    require('node:assert/strict').equal(child.status,0)
  }
} else {
  require('./learning-harness.cjs')(async ({ui,raw,assert})=>{
    const mode=process.argv[2]
    assert.equal((await raw('app_status')).uploads,mode==='revoke')
    await ui('ai.change','stop')
    if(mode!=='verify'){
      const enabled=mode==='grant'
      if(enabled) {
        await ui('ai.permission','uploads','off')
        const start=ui('ai.permission','all','allow')
        await require('./answer-approval.cjs')()
        const allowed=await start
        assert(allowed.allAllowed && Object.values(allowed.permissions).every(m=>m==='allow'))
      }else{
        assert((await ui('ai.state')).allAllowed)
        const off=await ui('ai.permission','all','off')
        assert.equal(off.allAllowed,false)
        assert.equal(off.bulkMode,'off')
        assert(Object.values(off.permissions).every(m=>m==='off'))
      }
    }else if(mode==='revoke'){
      const state=await raw('app_status')
      assert.equal(state.bulkMode,'off')
      assert(Object.values(state.permissions).every(m=>m==='off'))
    }
  })
}
