const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path')
const wait = require('node:timers/promises').setTimeout
const dir = (process.env.VD_SMOKE_USERDATA ||= fs.mkdtempSync(path.join(app.getPath('temp'), 'cnm-workflow-')))
require('../out/main/index.js')
let ui,
  server,
  calls = 0
module.exports = (test, fixture = false, firstReview = false) => {
  async function main() {
    await app.whenReady()
    let shell
    for (let i = 0; i < 120; i++) {
      shell = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('index.html'))?.webContents
      if (shell && (await shell.executeJavaScript('!!window.api'))) break
      await wait(120)
    }
    const view = (code) => shell.executeJavaScript(code)
    ui = (...args) => view('window.api.invoke(...' + JSON.stringify(args) + ')')
    if (!firstReview) await require('./skip-initial-review.cjs')(ui)
    const ai = await ui('ai.change', 'start', 0)
    const token = fs.readFileSync(
      path.join(
        dir,
        fs.readdirSync(dir).find((n) => /^ai-.*\.token$/.test(n)),
      ),
      'utf8',
    )
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
    const base = ai.url + '/api/v1/tools'
    const raw = async (name, data = {}) => {
      const res = await fetch(base + '/' + name, { method: 'POST', headers, body: JSON.stringify(data) })
      const v = await res.json()
      calls++
      if (!res.ok) throw Error(name + ' ' + JSON.stringify(v).slice(0, 250))
      return v
    }
    if (!firstReview) await raw('browser_tabs')

    async function waitForPage(url) {
      const origin = new URL(url).origin
      for (let i = 0; i < 200; i++) {
        const page = require('electron').webContents.getAllWebContents().find((w) => w.getURL() === url)
        if (page && !page.isLoadingMainFrame() && page.mainFrame.origin === origin &&
            await page.executeJavaScript("document.readyState === 'complete'")) {
          // A committed document may still have no compositor surface under Xvfb.
          try {
            const first = await page.capturePage()
            if (!first.isEmpty()) return page
          } catch (e) {
            if (e.message !== 'UnknownVizError') throw e
          }
        }
        await wait(50)
      }
      throw Error('Local fixture did not finish loading')
    }
    const ctx = {
      waitForPage,
      assert,
      fs,
      path,
      wait,
      dir,
      shell,
      ui,
      view,
      ai,
      raw,
      base,
      headers,
      serve: (cb) => (server = require('node:http').createServer(cb)),
    }
    if (!fixture) return test(ctx)
    server = require('node:http').createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html;charset=utf-8')
      res.end(`<style>body{margin:0}button{width:120px;height:50px}#flash{position:absolute;top:110px;width:240px;height:120px;background:#003366}</style>
    <button id="start">Start</button><div id="notice"></div><div id="flash"></div>
    <div id="box"></div>
    <script>
    let count=0
    box.attachShadow({mode:'open'}).innerHTML='<span id="inner"></span>'
    start.onclick=()=>{count++;notice.textContent='已完成 '+count;setTimeout(()=>notice.textContent='',50)}
    </script>`)
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    const tab = (await raw('browser_open', { url })).id
    const page = await waitForPage(url)
    const js = (code) => page.executeJavaScript(code, true)
    const start = (definition, extra = {}) =>
      raw('workflow_run', { tab, definition: { schemaVersion: 1, ...definition }, ...extra })
    const result = (runId, opts = {}) => raw('workflow_result', { runId, ...opts })
    const status = (runId, afterSeq = 0) => raw('workflow_status', { runId, afterSeq, waitMs: 250 })
    async function until(runId, armed = false) {
      let n = 0
      for (let i = 0; i < 100; i++) {
        const r = await status(runId, n)
        if (r.done) {
          if (armed) throw Error(JSON.stringify(r))
          return result(runId)
        }
        if (armed && r.armed) return r
        n = r.seq
      }
      throw Error('timeout')
    }
    const run = async (d, e) => until((await start(d, e)).runId)

    return test({ ...ctx, url, tab, page, js, start, result, status, until, run })
  }
  setTimeout(() => app.exit(2), process.env.CNM_LIVE_PLUGINS ? 900000 : 120000)
  main()
    .then(() => console.log('PASS', process.argv[1], calls))
    .catch((e) => {
      console.error(e)
      process.exitCode = 1
    })
    .finally(async () => {
      if (ui) await ui('ai.change', 'stop').catch(() => {})
      server?.close()
      app.exit(process.exitCode || 0)
    })
}
