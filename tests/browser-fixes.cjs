const answer = require('./answer-approval.cjs')

require('./learning-harness.cjs')(async ({ raw, ui, wait, assert, js, tab }) => {
  const call = (name, args = {}) => raw(name, { tab, ...args })
  const settle = async (fn, message) => {
    for (let i = 0; i < 120; i++) {
      if (await fn()) return
      await wait(50)
    }
    throw Error(message)
  }
  await js(`
    document.body.innerHTML = \`
      <style>
        body{margin:0}
        #jsbtn{position:absolute;left:40px;top:20px;width:180px;height:40px;background:#e8ecf8}
        #bad{position:absolute;left:260px;top:20px}
        #frame{position:absolute;left:60px;top:120px;width:260px;height:140px;border:0}
        #result{position:absolute;left:40px;top:80px}
        #alertBtn{position:absolute;left:360px;top:120px;width:160px;height:40px}
      </style>
      <a id="jsbtn" href="javascript:void(0)">JS 控件</a>
      <a id="bad" href="data:text/html,hi">坏链接</a>
      <div id="result">init</div>
      <iframe id="frame" srcdoc="<style>body{margin:0}#inner{position:absolute;left:10px;top:10px;width:180px;height:70px}</style><button id=inner>嵌入按钮</button><script>window.clicks=0;inner.onclick=()=>{clicks++;inner.textContent='已点击'+clicks}</script>"></iframe>
      <button id="alertBtn">弹窗测试</button>
    \`
    document.getElementById('jsbtn').onclick = () => { window.jsClicks = (window.jsClicks || 0) + 1; result.textContent = 'js:' + jsClicks }
    document.getElementById('alertBtn').onclick = () => alert('测试弹窗')
    true
  `)
  await settle(() => js("document.querySelector('#frame').contentDocument?.getElementById('inner')?.textContent === '嵌入按钮'"), 'iframe not ready')
  const hit = await call('page_hit_test', { x: 60 + 10 + 90, y: 120 + 10 + 35 })
  assert.equal(hit.target.tag, 'iframe')
  assert.equal(hit.recommendedAction, 'browser_click_point')
  const first = await call('browser_click_point', { x: 60 + 10 + 90, y: 120 + 10 + 35 })
  assert.equal(first.ok, true)
  await settle(() => js("document.querySelector('#frame').contentDocument.getElementById('inner').textContent === '已点击1'"), 'iframe coordinate click failed')
  console.log('iframe coordinate click passed')

  const snap = await call('page_snapshot', {})
  const jsButton = snap.elements.find(el => el.label === 'JS 控件')
  assert(jsButton, 'JS anchor missing from snapshot')
  assert.equal((await call('browser_click_point', { x: 40 + 90, y: 20 + 20 })).ok, true)
  assert.equal(await js('window.jsClicks'), 1)
  assert.equal((await call('browser_click', { snapshot: snap.snapshot, element: jsButton.id })).ok, true)
  assert.equal(await js('window.jsClicks'), 2)
  console.log('non-http button anchors passed via snapshot and coordinate click')

  const bad = snap.elements.find(el => el.label === '坏链接')
  assert(bad, 'data link missing from snapshot')
  const rejected = await call('browser_click', { snapshot: snap.snapshot, element: bad.id }).catch(error => error)
  assert(String(rejected).includes('不支持此链接') || String(rejected).includes('http'), String(rejected))
  console.log('unsupported data link remains blocked')

  await js("document.body.insertAdjacentHTML('beforeend','<input id=\"pw\" aria-label=\"密码\" type=\"password\" autocomplete=\"off\" style=\"position:absolute;left:40px;top:260px;width:180px\">'); true")
  await wait(120)
  for (const key of ['loginPages', 'passwordInput']) {
    const pending = ui('ai.permission', key, 'allow')
    await answer(true)
    await pending
  }
  const withPassword = await call('page_snapshot', {})
  const pw = withPassword.elements.find(el => el.type === 'password')
  assert(pw, 'password input missing after loginPages allow')
  const typed = await call('browser_type', { snapshot: withPassword.snapshot, element: pw.id, text: 'dummy', password: true }).catch(error => error)
  assert(String(typed).includes('安全连接') || String(typed).includes('HTTPS'), String(typed))
  console.log('password typing policy returns explicit secure-connection guidance')

  const beforeAlert = await call('page_snapshot', {})
  const alertButton = beforeAlert.elements.find(el => el.label === '弹窗测试')
  assert(alertButton, 'alert button missing')
  const clicked = await call('browser_click', { snapshot: beforeAlert.snapshot, element: alertButton.id })
  assert.equal(clicked.code, 'DIALOG_PENDING')
  const immediate = await call('browser_screenshot', {})
  assert(immediate.jpeg && immediate.jpeg.length > 1000, 'immediate modal screenshot missing')
  const dialog = await call('page_snapshot', {})
  assert.equal(dialog.kind, 'alert')
  const ok = dialog.elements.find(el => el.label === '确定')
  const closed = await call('browser_click', { snapshot: dialog.snapshot, element: ok.id })
  assert.equal(closed.dialogClosed, true)
  console.log('immediate alert screenshot and dismissal passed')
}, true)
