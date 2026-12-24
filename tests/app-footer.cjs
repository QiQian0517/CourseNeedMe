const assert = require('node:assert/strict')
const { webContents } = require('electron')
const { version } = require('../package.json')

require('./learning-harness.cjs')(async ({ shell, wait }) => {
  const home = webContents.getAllWebContents().find(w => w.getURL().includes('newtab.html'))
  const repo = 'https://github.com/QiQian0517/CourseNeedMe'
  const requests = []
  home.session.webRequest.onBeforeRequest({ urls: ['https://github.com/*'] }, (d, done) => {
    if (d.resourceType === 'mainFrame') requests.push(d.url)
    done({ cancel: true })
  })
  for (const wc of [home, shell]) {
    if (wc === shell) shell.send('vd:event', { type: 'show-view', payload: 'settings' })
    await wait(450)
    const info = await wc.executeJavaScript(`(() => {
      const f = document.querySelector('.app-footer')
      const icon = f.querySelector('i')
      return [f.textContent, f.querySelector('a').href, icon.getBoundingClientRect().width]
    })()`)
    assert.equal(info[0], 'CourseNeedMev' + version)
    assert.equal(info[1], repo)
    assert.ok(info[2] > 0)
    requests.length = 0
    await wc.executeJavaScript("document.querySelector('.app-footer a').click()")
    for (let n = 0; n < 40 && !requests.length; n++) await wait(50)
    assert.equal(requests[0], repo)
    console.log(wc === shell ? 'settings OK' : 'home OK')
  }
})
