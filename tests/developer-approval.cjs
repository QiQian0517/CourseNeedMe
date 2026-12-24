require('electron').app.commandLine.appendSwitch('use-fake-device-for-media-stream')
const { BrowserWindow } = require('electron')
require('./learning-harness.cjs')(async ({ ui, raw, view, shell, wait, assert, page, tab, dir }) => {
  const answer = require('./answer-approval.cjs')
  const { installPermissionPlugin } = require('./permission-plugin.cjs')
  const modals = () => BrowserWindow.getAllWindows().filter(w => w.isModal() && w.isVisible())
  const finish = async id => {
    for (let i = 0; i < 100; i++) {
      const { approval } = await raw('app_status', { approvalId: id })
      if (!approval || approval.state === 'running' || approval.state === 'waiting') {
        await wait(30)
        continue
      }
      return approval
    }
    throw Error('approval timeout')
  }
  const show = async page => {
    shell.send('vd:event', { type: 'show-view', payload: page })
    await wait(250)
  }

  await show('settings')
  await view("document.querySelector('input[aria-label=开发者选项]').click()")
  await require('./developer-warning.cjs')()
  await wait(250)
  const entry = "document.querySelector('button.entry[title=开发者选项]')"
  await view(entry + '.click()')
  await wait(250)
  const toggle = "document.querySelector('input[aria-label=自动同意询问]')"
  assert(await view('!!' + toggle))
  assert.equal(await view(toggle + '.checked'), false)
  await view(toggle + '.click()')
  await wait(250)
  assert.equal(await view(toggle + '.checked'), true)
  const settings = await ui('settings.update', {})
  assert.equal(settings.developerMode, true)
  assert.equal(settings.autoApproveAsk, true)
  console.log('developer toggle and persistence passed')

  await ui('ai.permission', 'history', 'ask')
  let res = await raw('history_list', { query: 'hello' })
  assert.equal(res.code, 'APPROVAL_PENDING')
  let done = await finish(res.approval.id)
  assert.equal(done.key, 'history')
  assert.equal(done.action, 'history_list')
  assert.equal(done.state, 'completed')
  assert(Array.isArray(done.result.items))
  assert.equal((await raw('app_status')).permissions.history, 'ask')
  assert.equal(modals().length, 0)
  const again = await raw('history_list', {})
  assert.equal(again.code, 'APPROVAL_PENDING')
  const doneAgain = await finish(again.approval.id)
  assert.equal(doneAgain.state, 'completed')
  assert(Array.isArray(doneAgain.result.items))
  assert.notEqual(doneAgain.id, done.id)
  assert.equal((await raw('app_status')).permissions.history, 'ask')
  assert.equal(modals().length, 0)
  console.log('each history ask auto-approved once without changing mode passed')

  await raw('browser_switch', { tab })
  await installPermissionPlugin({ ui, dir, assert })
  await ui('ai.permission', 'verification', 'ask')
  for (let i = 0; i < 2; i++) {
    const pending = await raw('app_status', { requestVerification: true })
    assert.equal(pending.approval.key, 'verification')
    const verified = await finish(pending.approval.id)
    assert.equal(verified.state, 'completed')
    assert.equal(verified.result.authorized, true)
    assert.equal(verified.result.scope, 'once')
  }
  assert.equal((await raw('app_status')).permissions.verification, 'ask')
  const login = await raw('app_status', { requestLogin: true })
  assert.equal(login.approval.key, 'login')
  const logged = await finish(login.approval.id)
  assert.equal(logged.state, 'completed')
  assert.equal(logged.result.authorized, true)
  assert.equal((await raw('app_status')).permissions.login, 'ask')
  assert.equal(modals().length, 0)
  console.log('verification and login asks auto-approved once passed')

  await ui('ai.permission', 'camera', 'ask')
  const media = page.executeJavaScript(
    "navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return true},()=>false)"
  )
  let accepted = false
  for (let i = 0; i < 75; i++) {
    const snap = await raw('page_snapshot', { tab })
    const button = snap.elements.find(e => e.label === '允许')
    if (button) {
      accepted = true
      await raw('browser_click', { tab, snapshot: snap.snapshot, element: button.id })
      break
    }
    await wait(40)
  }
  assert(accepted)
  assert.equal(await media, true)
  assert.equal((await raw('app_status')).permissions.camera, 'ask')
  assert.equal(modals().length, 0)
  console.log('AI site permission dialog auto-approved once passed')

  const change = ui('ai.permission', 'history', 'allow')
  for (let i = 0; i < 60 && modals().length === 0; i++) await wait(30)
  assert.equal(modals().length, 1)
  await answer(true)
  await change
  assert.equal((await raw('app_status')).permissions.history, 'allow')
  await ui('ai.permission', 'history', 'ask')
  console.log('manual persistent permission confirmation still requires user passed')

  await ui('settings.update', { developerMode: false })
  res = await raw('history_list', {})
  assert.equal(res.code, 'APPROVAL_PENDING')
  for (let i = 0; i < 60 && modals().length === 0; i++) await wait(30)
  assert.equal(modals().length, 1)
  assert.equal((await raw('app_status', { approvalId: res.approval.id })).approval.state, 'waiting')
  await answer(true, true)
  done = await finish(res.approval.id)
  assert.equal(done.state, 'completed')
  assert(Array.isArray(done.result.items))
  console.log('developer mode disables auto approval passed')
}, true)
