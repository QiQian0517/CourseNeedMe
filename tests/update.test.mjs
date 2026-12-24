import assert from 'node:assert/strict'
import { checkUpdate } from '../src/main/update.ts'

const base = { draft: false, prerelease: false, tag_name: 'v1.0.10' }
const check = (overrides) => checkUpdate('1.0.2', async () => Response.json({ ...base, ...overrides }))
assert.equal(await check({}), 'v1.0.10')
for (const tag_name of ['v1.0.2', 'v1.0.1', 'v0.9.9', 'v2.0.0-rc', 'bad', null]) {
  assert.equal(await check({ tag_name }), null)
}
for (const flags of [{ draft: true }, { prerelease: true }]) assert.equal(await check(flags), null)
assert.equal(await checkUpdate('1.0.1', async () => new Response('', { status: 403 })), null)
assert.equal(await checkUpdate('1.0.1', async () => { throw Error('offline') }), null)
assert.equal(await checkUpdate('1.0.1', async () => new Response('<html>')), null)
const slow = (_, { signal }) => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => resolve(Response.json(base)), 1000)
  signal.addEventListener('abort', () => { clearTimeout(timeout); reject(signal.reason) })
})
assert.equal(await checkUpdate('1.0.1', slow, 20), null)
console.log('Update checks passed')

import {packageFor,verifiedDownload} from '../src/main/updateFiles.ts'
import {createHash} from 'node:crypto'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
for(const [os,cpu,zip,suffix] of [
  ['win32','x64',false,'win-x64.exe'],['win32','x64',true,'win-x64.zip'],
  ['darwin','arm64',false,'mac-arm64.dmg'],['darwin','x64',false,'mac-x64.dmg'],
  ['linux','x64',false,'linux-x86_64.AppImage']
]) assert.equal(packageFor('v2.10.0',os,cpu,zip),'CourseNeedMe-2.10.0-'+suffix)
assert.throws(()=>packageFor('v2.10.0','linux','arm64',false))
assert.throws(()=>packageFor('../x','win32','x64',false))
const dir=await mkdtemp(join(tmpdir(),'cnm-check-'))
try {
  const bytes=Buffer.alloc(200000,37)
  const digest='sha256:'+createHash('sha256').update(bytes).digest('hex')
  const out=join(dir,'package')
  let progress=0
  const body=new ReadableStream({start(c){c.enqueue(bytes.subarray(0,500));c.enqueue(bytes.subarray(500));c.close()}})
  await verifiedDownload(new Response(body),out,bytes.length,digest,n=>progress=n)
  assert.equal(progress,bytes.length)
  assert.deepEqual(await readFile(out),bytes)
  for(const n of [-1,0,1])await assert.rejects(verifiedDownload(new Response(bytes),out+n,bytes.length+n,'sha256:'+'0'.repeat(64),()=>{}))
  console.log('Package selection, streamed download, truncation and integrity checks passed')
} finally {await rm(dir,{recursive:true,force:true})}
