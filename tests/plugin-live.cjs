process.env.CNM_LIVE_PLUGINS = '1'
require('./learning-harness.cjs')(async ({ assert, fs, path, dir, ui, wait, shell }) => {
  shell.on('console-message', (event) => {
    if (event.message.startsWith('received')) console.log(event.message)
  })
  await shell.executeJavaScript(
    "window.api.on('plugins.progress',p=>{if(p.loaded===p.total) console.log('received',p.file)});void 0",
  )
  const list = (await ui('plugins.catalog')).plugins
  console.log(
    'live catalog',
    list.map((p) => p.id),
  )
  assert(list.some((p) => p.id === 'classic'))
  const base = 'https://github.com/QiQian0517/CourseNeedMe/tree/main/plugins/'
  const demo = (await ui('plugins.install', 'github', base + 'examples/reading-guide')).items[0]
  assert.equal(demo.id, 'reading-guide')
  assert(!demo.official && !demo.enabled)
  console.log('live GitHub example imported')
  await ui('plugins.remove', demo.id, demo.revision)
  const registry =
    'https://raw.githubusercontent.com/QiQian0517/CourseNeedMe/main/plugins/examples/index.json'
  assert.equal((await ui('plugins.catalog', registry)).plugins.length, 2)
  const installed = (await ui('plugins.install', 'official', 'reading-focus', { registry })).items
  assert.deepEqual(installed.map((p) => p.id).sort(), ['reading-focus', 'reading-guide'])
  assert(installed.every((p) => !p.official && !p.enabled))
  console.log('live external catalog and exact dependency installed')
  const old = (await ui('plugins.install', 'official', 'classic', { version: '1.0.0' })).items.find(
    (p) => p.id === 'classic',
  )
  assert.equal(old.version, '1.0.0')
  console.log('historical plugin downloaded')
  const official = (await ui('plugins.install', 'official', 'classic', { replace: old.revision })).items.find(
    (p) => p.id === 'classic',
  )
  assert.equal(official.version, '1.0.1')
  assert(official.official && !official.enabled)
  await ui('extensions.set', 'classic', true)
  const folder = path.join(dir, 'plugins', 'classic')
  const files = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'))).files
  for (const [file, hash] of Object.entries(files))
    assert.equal(
      require('node:crypto')
        .createHash('sha256')
        .update(fs.readFileSync(path.join(folder, file)))
        .digest('hex'),
      hash,
    )
  console.log('live official files verified')
  await ui('classic.open')
  await wait(1400)
  const player = require('electron')
    .BrowserWindow.getAllWindows()
    .find((w) => w.webContents.getURL().startsWith('cnm-classic:'))
  assert(await player.webContents.executeJavaScript('!!window.RufflePlayer'))
  await ui('plugins.remove', 'classic', official.revision)
  assert(!fs.existsSync(folder) && player.isDestroyed())
  console.log('player closed and package removed')
})
