require('./learning-harness.cjs')(async ({ ui, raw, wait, assert, view, shell, serve, waitForPage, page: ignored }) => {
  const answer = require('./answer-approval.cjs')
  const { BrowserWindow } = require('electron')
  const modalCount = () => BrowserWindow.getAllWindows().filter(w => w.isModal() && w.isVisible()).length
  const server = serve((req, res) => {
    res.setHeader('Content-Type', 'text/html;charset=utf-8')
    if (req.url.startsWith('/child')) {
      res.end(`<style>body{margin:0;background:#244a8f;color:white;font:bold 24px sans-serif}</style>
        <div style="padding:20px">Child login<input type=password></div>`)
      return
    }
    if (req.url.startsWith('/parent')) {
      res.end(`<style>body{margin:0;background:#f3f5fb}iframe{position:absolute;inset:40px;width:420px;height:220px;border:0}</style>
        <div style="padding:12px;font:bold 20px sans-serif">Parent page</div>
        <iframe src="/child"></iframe>`)
      return
    }
    res.end(`<style>body{margin:0;font-family:sans-serif}#box{position:absolute;left:20px;top:20px;width:240px;height:60px;background:#ddeeff}
      form{margin-top:100px}input,button{display:block;margin:8px}</style>
      <div id="box">Login page</div>
      <form method="post" action="/submit">
        <label>Email <input id="email" name="email" autocomplete="username"></label>
        <label>Password <input id="pass" name="password" type="password"></label>
        <button id="go" type="submit">Sign in</button>
      </form>
      <table><tr><th>Item</th><th>Value</th></tr><tr><td>SecretCell</td><td>VisibleRow</td></tr></table>
      <button id="plain" type="button">Plain action</button>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const url = base + '/login'
  const opened = await raw('browser_open', { url })
  const tab = opened.id
  const page = await waitForPage(url)
  const pageFor = async match => {
    for (let i = 0; i < 150; i++) {
      const found = require('electron').webContents.getAllWebContents().find(w => w.getURL().includes(match))
      if (found && !found.isLoadingMainFrame()) {
        try {
          if (await found.executeJavaScript("document.readyState==='complete' && !!document.body")) return found
        } catch {}
      }
      await wait(40)
    }
    throw Error('fixture did not load ' + match)
  }
  const ready = async () => {
    const wc = await pageFor(url)
    for (let i = 0; i < 100; i++) {
      try {
        if (!wc.isLoadingMainFrame() && await wc.executeJavaScript("!!document.querySelector('#pass')")) {
          await wait(150)
          return wc
        }
      } catch {}
      await wait(40)
    }
    throw Error('page not ready')
  }
  const run = (name, data = {}) => raw(name, { tab, ...data })
  const quick = (name, data = {}) =>
    Promise.race([
      raw(name, { tab, ...data }),
      wait(4000).then(() => { throw Error('unexpected approval or timeout: ' + name) })
    ])
  const reload = async () => {
    await page.executeJavaScript('window.__cnmReloadMarker=1')
    await run('browser_refresh', {})
    for (let i = 0; i < 150; i++) {
      try {
        if (!page.isLoadingMainFrame() && await page.executeJavaScript(
          "document.readyState==='complete' && !window.__cnmReloadMarker && !!document.querySelector('#pass')"
        )) {
          await wait(150)
          return
        }
      } catch {}
      await wait(40)
    }
    throw Error('reload timeout')
  }

  const initial = await raw('app_status')
  assert.equal(initial.permissions.loginPages, 'off')
  shell.send('vd:event', { type: 'show-view', payload: 'ai' })
  await wait(300)
  assert.equal(
    await view("document.querySelector('.permission-group [data-permission]').dataset.permission"),
    'loginPages'
  )
  assert.equal(
    await view("document.querySelector('.permission-group [data-permission]').closest('.permission-row').querySelector('.explain').textContent.trim()"),
    '允许 AI 操作登录和密码相关页面'
  )
  assert(await view("!!document.querySelector('.ai-view .add-password')"), 'password vault stays in the login group')
  console.log('default off, first row and ordering passed')

  assert.equal(await view("document.querySelectorAll('[data-permission=loginPages] button').length"), 3)
  await assert.rejects(() => run('browser_screenshot', {}))
  const compact = await run('page_snapshot', {})
  assert(!compact.viewport && !compact.groups, 'off keeps compact login snapshot')
  await assert.rejects(() => run('page_tables', {}))
  await assert.rejects(() => run('keyboard_press', { keys: ['Tab'] }))
  await assert.rejects(() => run('mouse_click', { x: 30, y: 30 }))
  assert((await run('page_text', { limit: 300 })).text.includes('Sign in'), 'off still allows ordinary text')
  console.log('off keeps existing login page interception passed')

  await ui('ai.permission', 'loginPages', 'ask')
  assert.equal((await raw('app_status')).permissions.loginPages, 'ask')
  const firstShot = run('browser_screenshot', {})
  await answer(true, true)
  const shot = await firstShot
  assert(shot.imageId || shot.jpeg, 'approved page screenshot')
  assert.equal(modalCount(), 0)
  const full = await quick('page_snapshot', {})
  assert(full.viewport && full.groups, 'full detailed DOM after one approval')
  assert(full.elements.some(el => el.type === 'password'), 'password field is visible in full DOM')
  const tables = await quick('page_tables', {})
  assert(JSON.stringify(tables.rows).includes('SecretCell'))
  assert(Array.isArray((await quick('keyboard_press', { keys: ['Tab'] })).held), 'keyboard allowed on approved page')
  assert((await quick('mouse_click', { x: 30, y: 30 })).ok, 'mouse allowed on approved page')
  const again = await quick('browser_screenshot', {})
  assert(again.imageId || again.jpeg)
  console.log('ask approves once and unlocks the current page passed')

  const second = await raw('browser_open', { url: url + '?second' })
  await pageFor('?second')
  await wait(200)
  const secondShot = raw('page_snapshot', { tab: second.id })
  await answer(true, true)
  const secondResult = await secondShot
  assert(secondResult.viewport && secondResult.groups, 'DOM request asks once then returns full snapshot')
  const secondAgain = await quick('browser_screenshot', { tab: second.id })
  assert(secondAgain.imageId || secondAgain.jpeg, 'same page stays unlocked')
  await raw('browser_close', { tab: second.id })
  await raw('browser_switch', { tab })
  await ready()
  const firstAgain = await quick('browser_screenshot', {})
  assert(firstAgain.imageId || firstAgain.jpeg, 'first tab keeps its own grant')
  console.log('ask grant is per page and page lifetime passed')

  await reload()
  const afterReload = assert.rejects(run('browser_screenshot', {}))
  await answer(false, true)
  await afterReload
  assert.equal((await raw('app_status')).permissions.loginPages, 'ask')
  const retried = run('browser_screenshot', {})
  await answer(true, true)
  const retriedResult = await retried
  assert(retriedResult.imageId || retriedResult.jpeg)
  console.log('reload requires asking again and denial does not unlock passed')

  await reload()
  const never = assert.rejects(run('browser_screenshot', {}))
  await answer('never', true)
  await never
  assert.equal((await raw('app_status')).permissions.loginPages, 'off')
  await assert.rejects(() => run('browser_screenshot', {}))
  console.log('never switches login page permission off passed')

  await ui('ai.permission', 'loginPages', 'ask')
  const always = run('browser_screenshot', {})
  await answer('always', true)
  await answer(true)
  const alwaysResult = await always
  assert(alwaysResult.imageId || alwaysResult.jpeg)
  assert.equal((await raw('app_status')).permissions.loginPages, 'allow')
  await reload()
  const allowedShot = await quick('browser_screenshot', {})
  assert(allowedShot.imageId || allowedShot.jpeg)
  const allowedSnap = await quick('page_snapshot', {})
  assert(allowedSnap.viewport && allowedSnap.groups)
  assert(JSON.stringify((await quick('page_tables', {})).rows).includes('SecretCell'))
  console.log('always grants allow and full page access across reload passed')

  await ui('ai.permission', 'loginPages', 'ask')
  assert.equal((await raw('app_status')).permissions.loginPages, 'ask')
  await raw('browser_open', { url: base + '/parent' })
  const parentPage = await pageFor('/parent')
  for (let i = 0; i < 100; i++) {
    try {
      if (await parentPage.executeJavaScript("document.querySelector('iframe')?.contentDocument?.readyState==='complete'")) break
    } catch {}
    await wait(40)
  }
  await wait(250)
  const parentTab = (await raw('browser_tabs')).find(t => t.active).id
  const childShot = raw('browser_screenshot', { tab: parentTab })
  await answer(true, true)
  const childResult = await childShot
  assert(childResult.imageId || childResult.jpeg)
  console.log('embedded login frame uses the same page approval passed')
}, false)
