const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const profile=process.env.VD_SMOKE_USERDATA=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cnm-asr-remove-'))
const root=path.join(profile,'asr-runtime')
const id=process.platform==='darwin'?'coreml':'cuda'
const dir=path.join(root,id+'-1.22.0')
const sibling=path.join(root,'directml-1.22.0')
for(const [folder,name] of [[dir,id],[sibling,'directml'],[path.join(profile,'asr-models'),'model']]){
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'ready'),name)
}
fs.writeFileSync(path.join(profile,'transcripts.json'),JSON.stringify({acceleration:id,jobs:[]}))
require('./learning-harness.cjs')(async({ui,view,shell,wait})=>{
  const state=async()=> (await ui('app.snapshot')).transcribe.acceleration
  assert.equal((await state()).mode,id)
  for(const invalid of ['cpu','../outside']) await assert.rejects(ui('settings.removeAcceleration',invalid))
  shell.send('vd:event',{type:'show-view',payload:'extensions'})
  const click=async selector=>{await wait(300);await view("document.querySelector('"+selector+"').click()")}
  await click('[data-extension=video] .extension-settings')
  const row='[data-runtime='+id+'] '
  await click(row+'button')
  await click(row+'.row:last-child button')
  assert.ok(fs.existsSync(dir))
  await click(row+'button')
  await click(row+'.btn-danger')
  await wait(800)
  assert.ok(!fs.existsSync(dir))
  assert.equal((await state()).mode,'auto')
  assert.ok(!(await state()).installed.includes(id))
  assert.ok(fs.existsSync(path.join(sibling,'ready')))
  assert.ok(fs.existsSync(path.join(profile,'asr-models','ready')))
  fs.symlinkSync(sibling,dir,'junction')
  await assert.rejects(ui('settings.removeAcceleration',id))
  assert.ok(fs.lstatSync(dir).isSymbolicLink())
  console.log('runtime removal passed')
})
