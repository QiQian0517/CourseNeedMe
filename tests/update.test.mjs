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
