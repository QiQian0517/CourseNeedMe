if (!process.versions.electron) {
  const profile=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'cnm-vault-toggle-'))
  for(const mode of ['grant','revoke','legacy']){
    const child=require('node:child_process').spawnSync(require('electron'),[__filename,mode],{
      env:{...process.env,VD_SMOKE_USERDATA:profile},stdio:'inherit',timeout:35000
    })
    require('node:assert/strict').equal(child.status,0)
  }
} else {
  require('./learning-harness.cjs')(async ({ui,view,shell,raw,wait,assert,dir,path})=>{
    const mode=process.argv[2]
    assert.equal((await raw('app_status')).vault, mode==='revoke'?'full':'off')
    await ui('ai.change','stop')
    shell.send('vd:event',{type:'show-view',payload:'ai'})
    const click=async selector=>{await view("document.querySelector('"+selector+"').click()");await wait(150)}
    await wait(400)
    const answer=require('./answer-approval.cjs')
    const button=m=>'[data-permission=vault] [data-mode='+m+']'
    assert.equal(await view("document.querySelectorAll('[data-permission=vault] button').length"),3)
    if(mode==='grant'){
      await click(button('allow'))
      assert(!(await ui('ai.state')).fullVault)
      await answer(false)
      await click(button('allow'))
      await answer()
      assert((await ui('ai.state')).fullVault)
    }else if(mode==='revoke'){
      await click(button('off'))
      assert(!(await ui('ai.state')).fullVault)
      const db=new (require('node:sqlite').DatabaseSync)(path.join(dir,'passwords.sqlite'))
      db.exec("INSERT INTO ai_grant VALUES(1,'site','https://example.org',123)")
      db.close()
    }else {
      assert(!(await ui('ai.state')).fullVault)
      assert(!(await ui('ai.change','siteVault',1,123)).fullVault)
    }
    console.log(mode,'passed')
  })
}
