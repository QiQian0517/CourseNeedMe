const { net } = require('electron')
require('./learning-harness.cjs')(async ({ ui, shell, view, assert, fs, path, dir, wait, js, url, raw }) => {
  const root = path.join(dir, 'plugins')
  const state = () => ui('plugins.state')
  const entry = async (id) => (await state()).items.find((p) => p.id === id)
  const until = async (fn, msg) => {
    for (let i = 0; i < 120; i++) {
      if (await fn()) return
      await wait(100)
    }
    throw Error(msg)
  }
  const click = async (selector) => {
    await until(() => view('!!document.querySelector(' + JSON.stringify(selector) + ')'), selector)
    await view('document.querySelector(' + JSON.stringify(selector) + ').click()')
  }
  const exists = (s) => view('!!document.querySelector(' + JSON.stringify(s) + ')')
  shell.send('vd:event', { type: 'show-view', payload: 'extensions' })
  await until(() => exists('[data-extension=video]'), 'native list')
  assert.equal(await view("document.querySelectorAll('[data-extension]').length"), 5)
  await assert.rejects(ui('plugins.remove', 'video', 'x'))
  await click('.plugin-tabs button:nth-child(2)')
  await click('.result button')
  await until(() => exists('[data-extension=classic]'), 'catalog download')
  const classic = await entry('classic')
  assert(classic.official && !classic.enabled)
  await ui('extensions.set', 'classic', true)
  await click('[data-extension=classic] .extension-settings')
  await click('[data-settings=classic] .danger')
  await click('[data-settings=classic] .btn-danger')
  await until(async () => !(await entry('classic')), 'official removal')
  assert(!fs.existsSync(path.join(root, 'classic')))
  assert.equal((await raw('extension_classic', {})).code, 'PLUGIN_REQUIRED')
  assert(!(await exists('[data-toolbar=classic]')))
  const meta = {
    apiVersion: 1,
    id: 'local-test',
    version: '1.0.0',
    name: '测试插件',
    author: 'tester',
    description: 'DOM test',
    matches: [new URL(url).origin],
    scripts: ['src/main.js'],
    styles: ['style.css'],
  }
  const code = 'document.body.dataset.demo=typeof require;globalThis.privateValue=1'
  const folder = path.join(root, 'demo-main')
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(meta))
  fs.writeFileSync(path.join(folder, 'src/main.js'), code)
  fs.writeFileSync(path.join(folder, 'style.css'), 'body{--demo:ok}')
  await until(() => exists('[data-extension=local-test]'), 'automatic discovery')
  assert.equal(await js('document.body.dataset.demo'), undefined)
  await click('[data-extension=local-test] [role=switch]')
  await click('.extension-detail .btn-danger')
  await until(
    () =>
      js(
        "document.body?.dataset.demo==='undefined' && getComputedStyle(document.body).getPropertyValue('--demo')==='ok'",
      ),
    'page injection',
  )
  assert.equal(await js('typeof privateValue'), 'undefined')
  const copy = path.join(root, 'aaaa-duplicate')
  fs.cpSync(folder, copy, { recursive: true })
  await ui('plugins.refresh')
  assert((await state()).errors.some((e) => e.includes('ID 冲突')))
  assert.equal((await entry(meta.id)).folder, 'demo-main')
  fs.writeFileSync(
    path.join(copy, 'plugin.json'),
    JSON.stringify({ ...meta, id: 'author-two', author: 'second' }),
  )
  await ui('plugins.refresh')
  assert.equal((await state()).items.length, 2)
  assert(!(await entry('author-two')).enabled)
  fs.renameSync(copy, path.join(dir, 'duplicate'))
  await ui('plugins.refresh')
  const old = await entry(meta.id)
  assert(old.enabled)
  fs.writeFileSync(path.join(folder, 'src/main.js'), "document.body.dataset.demo='new'")
  await until(async () => !(await entry(meta.id))?.enabled, 'changed code disabled')
  await until(() => js('!!document.body && !document.body.dataset.demo'), 'cleanup')
  await assert.rejects(ui('plugins.toggle', meta.id, true, old.revision))
  const updated = await entry(meta.id)
  await ui('plugins.toggle', meta.id, true, updated.revision)
  await until(() => js("document.body?.dataset.demo==='new'"), 'updated code')
  fs.renameSync(folder, path.join(dir, 'detached'))
  await until(async () => !(await entry(meta.id)), 'folder removal')
  await until(() => js('!!document.body && !document.body.dataset.demo'), 'detached')
  const original = net.fetch
  const base = 'https://raw.githubusercontent.com/example/addon/main/nested/'
  const data = { 'plugin.json': JSON.stringify(meta), 'src/main.js': code, 'style.css': 'body{--demo:ok}' }
  net.fetch = async (u) => {
    assert(u.startsWith(base))
    return new Response(data[u.slice(base.length)] ?? '', {
      status: u.slice(base.length) in data ? 200 : 404,
    })
  }
  try {
    const install = () => ui('plugins.install', 'github', 'https://github.com/example/addon/tree/main/nested')
    await assert.rejects(ui('plugins.install', 'github', 'https://example.com/demo'))
    await install()
    await assert.rejects(install())
    const imported = await entry(meta.id)
    assert(!imported.enabled && !imported.official)
    await ui('plugins.remove', meta.id, imported.revision)
    for (const patch of [
      { id: 'video' },
      { id: 'classic' },
      { scripts: ['../outside.js'] },
      { scripts: ['missing.js'] },
    ]) {
      data['plugin.json'] = JSON.stringify({ ...meta, ...patch })
      await assert.rejects(install())
    }
    assert.equal((await state()).items.length, 0)
  } finally {
    net.fetch = original
  }
  shell.send('vd:event', { type: 'show-view', payload: 'extensions' })
  await wait(250)
  let resume
  const hold = new Promise((r) => {
    resume = r
  })
  const library = 'https://example.org/slow.json'
  const registry = { name: 'slow', schemaVersion: 1, plugins: [] }
  let delayed = false
  net.fetch = async (u) => {
    assert.equal(u, library)
    if (delayed) await hold
    return new Response(JSON.stringify(registry))
  }
  try {
    await ui('plugins.catalog', library)
    delayed = true
    await click('.plugin-tabs button:nth-child(2)')
    await until(() => exists('select[aria-label=插件库] option:nth-child(2)'), 'library options')
    await view(
      "(()=>{const el=document.querySelector('select[aria-label=插件库]');el.selectedIndex=1;el.dispatchEvent(new Event('change'))})()",
    )
    await until(() => exists('.extensions-view .list [role=status]'), 'slow catalog pending')
    assert(await view("Array.from(document.querySelectorAll('.plugin-tabs button')).every(b=>!b.disabled)"))
    await click('.plugin-tabs button:first-child')
    await until(() => exists('[data-extension=memory] [role=switch]:enabled'), 'native controls usable')
    await click('.plugin-tabs button:last-child')
    await until(() => exists('input[type=url]'), 'switch to import')
    resume()
    await wait(300)
    assert(await exists('input[type=url]'))
  } finally {
    resume()
    net.fetch = original
  }
  console.log(
    'catalog, uninstall, live import, isolated JS, CSS, changed code, detach and GitHub fixtures passed',
  )
}, true)
