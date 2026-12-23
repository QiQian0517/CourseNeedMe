// node plugins/catalog.mjs <index.json> [https://.../plugin.json]
// No plugin code is evaluated. Commit the package first, then append its pinned URL.
import { readFile, writeFile, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const [, , file='plugins/index.json', url] = process.argv
const index=JSON.parse(await readFile(file,'utf8'))
const semver=/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex')
function newer(version,last){
  assert.match(version,semver)
  if(!last)return
  const a=version.split('.').map(BigInt),b=last.split('.').map(BigInt)
  const i=a.findIndex((n,i)=>n!==b[i])
  assert(i!==-1&&a[i]>b[i],version+' 必须高于 '+last)
}
function pin(release){
  const u=new URL(release.url)
  assert(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.pathname.endsWith('/plugin.json'))
  if(u.hostname==='raw.githubusercontent.com')assert.match(u.pathname,/^\/[^/]+\/[^/]+\/[a-f0-9]{40}\//,'GitHub 地址应固定到完整提交')
  assert.match(release.sha256,/^[a-f0-9]{64}$/)
  assert.match(release.version,semver)
}
function validate(){
  assert.equal(index.schemaVersion,1)
  assert(index.name?.trim()&&Array.isArray(index.plugins))
  const ids=new Set()
  for(const p of index.plugins){
    assert.match(p.id,/^[a-z][a-z0-9_-]{1,63}$/)
    assert(!ids.has(p.id),'重复 ID '+p.id)
    ids.add(p.id)
    for(const key of ['name','description','author'])assert(p[key]?.trim(),p.id+' 缺少 '+key)
    assert(Array.isArray(p.keywords)&&p.keywords.length&&p.keywords.every(k=>k.trim()))
    assert(Array.isArray(p.versions)&&p.versions.length>0)
    p.versions.forEach((v,i)=>{pin(v);newer(v.version,p.versions[i-1]?.version)})
  }
}
validate()
if(url){
  assert(url.startsWith('https://')&&url.endsWith('/plugin.json'))
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)})
  assert(response.ok,'HTTP '+response.status)
  const bytes=Buffer.from(await response.arrayBuffer())
  assert(bytes.length<=131072)
  const m=JSON.parse(bytes)
  assert.equal(m.apiVersion,1)
  for(const dep of m.dependencies??[]){pin(dep);assert(dep.id&&dep.id!==m.id)}
  for(const item of [...m.scripts??[],...m.styles??[]])assert.match(m.files?.[item],/^[a-f0-9]{64}$/)
  const old=index.plugins.find(p=>p.id===m.id)
  const entry=old??{versions:[]}
  for(const k of ['id','name','description','keywords','author'])entry[k]=m[k]
  entry.versions.push({version:m.version,url,sha256:sha256(bytes)})
  if(!old)index.plugins.push(entry)
  validate()
  await writeFile(file+'.tmp',JSON.stringify(index,null,2)+'\n',{flag:'wx'})
  await rename(file+'.tmp',file)
}
console.log(index.name,index.plugins.map(p=>p.id+'@'+p.versions.at(-1).version))
