const { app, BrowserWindow, webContents } = require('electron')
const http = require('node:http'),
  fs = require('node:fs'),
  assert = require('node:assert/strict')
require('electron').dialog.showErrorBox = (title, msg) => {
  console.error(title, msg)
  app.exit(1)
}
const wait = require('node:timers/promises').setTimeout
process.env.VD_SMOKE_USERDATA = fs.mkdtempSync(require('node:path').join(app.getPath('temp'), 'cnm-popup-'))
require('../out/main/index.js')
async function until(fn, label) {
  for (let i = 0; i < 120; i++) {
    const v = await fn()
    if (v) return v
    await wait(80)
  }
  throw Error(label)
}
async function serve() {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/start') {
      res.writeHead(302, { Location: '/done' })
      return res.end()
    }
    res.end('<title>demo</title><body>demo</body>')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return 'http://127.0.0.1:' + server.address().port
}
async function main() {
  await app.whenReady()
  const a = await serve(),
    b = await serve()
  const shell = await until(
    () => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('index.html')),
    'shell',
  )
  const ui = (s) => shell.webContents.executeJavaScript(s)
  await until(() => ui('!!window.api'), 'ui')
  await wait(600)
  const tabs = () => ui("window.api.invoke('app.snapshot').then(x=>x.tabs.tabs)")
  for (const priv of [false, true]) {
    if (priv) await ui("window.api.send('tabs.private')")
    await wait(300)
    const url = a + '/' + (priv ? 'private' : 'normal')
    await ui("window.api.send('nav.go','" + url + "')")
    const parent = await until(
      () => webContents.getAllWebContents().find((w) => w.getURL() === url && !w.isLoading()),
      'parent',
    )
    const count = (await tabs()).length
    const previousIds = (await tabs()).map((t) => t.id)
    const detached = b + '/detached'
    await parent.executeJavaScript(`open('${detached}','_blank','noopener');true`, true)
    const isolated = await until(
      () => webContents.getAllWebContents().find((w) => w.getURL() === detached && !w.isLoading()),
      'noopener',
    )
    assert(await isolated.executeJavaScript('opener===null'))
    const detachedTab = (await tabs()).find((t) => !previousIds.includes(t.id))
    assert.equal(detachedTab.incognito, priv)
    await ui("window.api.send('tabs.close'," + detachedTab.id + ')')
    await until(() => isolated.isDestroyed(), 'manual close')
    console.log('PASS noopener and manual close', priv)
    for (const blank of [false, true]) {
      const opened = await parent.executeJavaScript(
        `window.received=false;window.onmessage=e=>{if(e.source===window.child&&e.origin==='${b}'&&e.data==='success')window.received=true}
 window.child=open('${blank ? 'about:blank' : b + '/start'}','login','width=480,height=500');if(child&&${blank})child.location='${b}/start';!!child`,
        true,
      )
      assert(opened, 'window.open must return a handle')
      const child = await until(
        () => webContents.getAllWebContents().find((w) => w.getURL() === b + '/done' && !w.isLoading()),
        'redirect',
      )
      assert.equal(child.session, parent.session)
      assert.equal((await tabs()).find((t) => !previousIds.includes(t.id)).incognito, priv)
      assert.equal(BrowserWindow.getAllWindows().length, 1)
      assert(
        await child.executeJavaScript(`!!opener&&typeof require==='undefined'&&typeof process==='undefined'`),
        'opener and isolation',
      )
      await child.executeJavaScript(`opener.postMessage('success','${a}');setTimeout(()=>window.close(),100);true`)
      await until(() => parent.executeJavaScript('received'), 'postMessage')
      await until(async () => child.isDestroyed() && (await tabs()).length === count, 'close tab')
      assert(await parent.executeJavaScript('child.closed'))
      console.log('PASS popup', { priv, blank })
    }
  }
}
setTimeout(() => app.exit(2), 65000)
main().then(
  () => app.exit(0),
  (err) => {
    console.error(err)
    app.exit(1)
  },
)
