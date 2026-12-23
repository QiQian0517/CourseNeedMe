const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cnm-versions-'))
  for (const phase of ['install', 'restore', 'verify']) {
    const child = require('node:child_process').spawnSync(require('electron'), [__filename, phase], {
      env: { ...process.env, VD_SMOKE_USERDATA: profile },
      stdio: 'inherit',
      timeout: 90000,
    })
    assert.equal(child.status, 0)
  }
} else {
  const { net } = require('electron')
  const sha = (b) => require('node:crypto').createHash('sha256').update(b).digest('hex')
  const base = 'https://example.org/'
  const index = base + 'index.json'
  const files = new Map()
  let downloads = 0
  net.fetch = async (url) => {
    const data = files.get(url)
    if (url.endsWith('shared/1.0.0/main.js')) downloads++
    return new Response(data ?? '', { status: data ? 200 : 404 })
  }
  const info = (id) => ({ id, name: id, description: 'demo', keywords: ['阅读'], author: 'third party' })
  function pkg(id, version, dependencies = []) {
    const url = base + id + '/' + version + '/plugin.json'
    const js = 'document.body.dataset.plugin="yes"'
    const manifest = JSON.stringify({
      ...info(id),
      version,
      apiVersion: 1,
      matches: ['https://example.org'],
      scripts: ['main.js'],
      files: { 'main.js': sha(js) },
      dependencies,
    })
    files.set(url, manifest)
    files.set(new URL('main.js', url).href, js)
    return { id, url, version, sha256: sha(manifest) }
  }
  function library(...pins) {
    const versions = pins.map(({ id, ...pin }) => pin)
    files.set(
      index,
      JSON.stringify({ name: 'demo', schemaVersion: 1, plugins: [{ ...info('base-app'), versions }] }),
    )
  }
  const shared = pkg('shared', '1.0.0')
  const left = pkg('left', '1.0.0', [shared]),
    right = pkg('right', '1.0.0', [shared])
  const previous = pkg('base-app', '1.9.0', [left])
  const latest = pkg('base-app', '1.10.0', [left, right])
  require('./learning-harness.cjs')(async ({ ui, dir }) => {
    const list = () => ui('plugins.catalog', index)
    const install = (opts = {}) => ui('plugins.install', 'official', 'base-app', { registry: index, ...opts })
    const items = async () => Object.fromEntries((await ui('plugins.state')).items.map((p) => [p.id, p]))
    const toggle = (p) => ui('plugins.toggle', p.id, true, p.revision)
    const remove = (p) => ui('plugins.remove', p.id, p.revision)
    const phase = process.argv[2]
    if (phase === 'install') {
      for (const pin of ['1.2', '1.02.0', 'v1.0.0', '1.0.0-alpha', '-1.0.0']) {
        library({ ...previous, version: pin })
        await assert.rejects(list())
      }
      library(latest, previous)
      await assert.rejects(list())
      library(previous, previous)
      await assert.rejects(list())
      library(previous, latest)
      await list()
      library(previous)
      await assert.rejects(list())
      library({ ...previous, sha256: '0'.repeat(64) }, latest)
      await assert.rejects(list())
      library(previous, latest)
      const key = new URL('main.js', right.url).href
      const orig = files.get(key)
      files.set(key, 'corrupt')
      await assert.rejects(install())
      assert.deepEqual(await items(), {})
      files.set(key, orig)
      downloads = 0
      await install()
      const all = await items()
      assert.equal(downloads, 1)
      assert.equal(all['base-app'].version, '1.10.0')
      const clone = base + 'clone.json'
      files.set(clone, files.get(index))
      await assert.rejects(install({ registry: clone, version: '1.9.0', replace: all['base-app'].revision }))
      await ui('plugins.forget', clone)
      assert.equal((await items())['base-app'].version, '1.10.0')
      assert.equal(Object.keys(all).length, 4)
      assert(Object.values(all).every((p) => !p.enabled && !p.official))
      await assert.rejects(toggle(all.left))
      for (const id of ['shared', 'left', 'right', 'base-app']) await toggle(all[id])
      await assert.rejects(remove(all.shared))
      const mismatch = pkg('other', '1.0.0', [pkg('shared', '2.0.0')])
      await assert.rejects(ui('plugins.install', 'github', mismatch.url))
      const cycle = pkg('cycle', '1.0.0', [{ ...shared, id: 'cycle' }])
      await assert.rejects(ui('plugins.install', 'github', cycle.url))
      assert.equal(Object.keys(await items()).length, 4)
    } else if (phase === 'restore') {
      const all = await items()
      assert.equal(Object.keys(all).length, 4)
      assert(Object.values(all).every((p) => p.enabled))
      assert.equal((await ui('plugins.state')).libraries[0].url, index)
      library(previous, latest)
      await install({ version: '1.9.0', replace: all['base-app'].revision })
      const downgraded = (await items())['base-app']
      assert.equal(downgraded.version, '1.9.0')
      assert(!downgraded.enabled)
      await ui('plugins.toggle', 'shared', false, all.shared.revision)
      assert(Object.values(await items()).every((p) => !p.enabled))
      await ui('plugins.forget', index)
    } else {
      assert.equal((await ui('plugins.state')).libraries.length, 0)
      const all = await items()
      assert.equal(all['base-app'].version, '1.9.0')
      assert(Object.values(all).every((p) => !p.enabled))
      for (const id of ['base-app', 'left', 'right', 'shared']) await remove(all[id])
      assert.deepEqual(await items(), {})
    }
    console.log('version and dependency checks', phase)
  })
}
