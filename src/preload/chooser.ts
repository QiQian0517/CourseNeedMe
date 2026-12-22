import { ipcRenderer } from 'electron'
import { observeUserInput } from './userInput'
observeUserInput(false)
import type { Account, Choice } from '../main/loginChooser'

function choose(choice: Choice | null): void {
  ipcRenderer.send('picker:select', choice)
}
ipcRenderer.once('picker:show', (_, data: { origin: string; accounts: Account[] | null }) => {
  const style = document.createElement('style')
  style.textContent = `
    *{box-sizing:border-box}body{margin:0;color:#1c293b;background:#fff;font:13px "Segoe UI","Microsoft YaHei UI",sans-serif}
    main{padding:10px;border:1px solid #9caec5;border-radius:10px;max-height:350px;overflow:auto}
    header,button{display:flex;align-items:center;gap:8px}
    header{padding:0 4px 8px;color:#486285;font-size:12px}
    header span{flex:1;overflow-wrap:anywhere}
    button,input{width:100%;padding:9px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit}
    button{cursor:pointer;text-align:left}button:hover,button:focus-visible{background:#eaf1ff;color:#1c54ab}
    header button{width:auto;padding:3px 7px;font-size:16px}
    .account span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
    small{color:#63748d}.add{color:#235bcc;border-top:1px solid #e0e6ee}
    .consent{color:white;background:#2463c8;justify-content:center;font-weight:600}
    .consent:hover,.consent:focus-visible{background:#18499a;color:white}
    .consent:disabled{opacity:.6}
    input{border:1px solid #bcc8d8;margin-bottom:8px}
    .submit,.submit:hover{background:#245fc8;color:white;justify-content:center}
    p{font-size:12px;line-height:1.5;margin:4px 0 10px}
    @media(prefers-color-scheme:dark){body{background:#202633;color:#f1f5fa}small,header,.add{color:#abc9ff}button:hover{background:#334569;color:#fff}}
  `
  document.head.append(style)
  const root = document.createElement('main')
  document.body.append(root)
  const header = document.createElement('header')
  const site = document.createElement('span')
  site.textContent = 'CourseNeedMe · ' + data.origin
  const close = document.createElement('button')
  close.textContent = '×'
  close.title = '关闭'
  close.onclick = () => choose(null)
  header.append(site, close)
  const body = document.createElement('section')
  root.append(header, body)
  const resize = () => ipcRenderer.send('picker:resize', root.getBoundingClientRect().height)
  function renderAccounts(accounts: Account[], justEnabled: boolean): void {
    body.replaceChildren()
    for (const row of accounts) {
      const button = document.createElement('button')
      button.className = 'account'
      const name = document.createElement('span')
      name.textContent = row.username
      name.dir = 'auto'
      const mask = document.createElement('small')
      mask.textContent = '••••••••'
      button.append(name, mask)
      button.onclick = () => choose({ id: row.id })
      body.append(button)
    }
    const add = document.createElement('button')
    add.className = 'add'
    add.textContent = '＋ 使用其他账号'
    function showEntry(focus: boolean): void {
      const form = document.createElement('form')
      const hint = document.createElement('p')
      hint.textContent = '在这里输入一次，填入网页并登录后即可直接确认保存。'
      const user = document.createElement('input')
      user.required = true
      user.maxLength = 512
      user.placeholder = '账号或邮箱'
      user.autocomplete = 'off'
      const pass = document.createElement('input')
      pass.type = 'password'
      pass.placeholder = '密码'
      pass.autocomplete = 'new-password'
      pass.required = true
      pass.maxLength = 4096
      const ok = document.createElement('button')
      ok.className = 'submit'
      ok.textContent = '填入登录页'
      form.append(hint, user, pass, ok)
      form.onsubmit = event => {
        event.preventDefault()
        if (user.value.trim() && pass.value) choose({ username: user.value.trim(), password: pass.value })
        pass.value = ''
      }
      body.replaceChildren(form)
      resize()
      if (focus) user.focus()
    }
    add.onclick = () => showEntry(true)
    // 首次使用直接展示应用输入框，不抢占网页输入焦点。
    if (accounts.length) body.append(add)
    else showEntry(justEnabled)
    resize()
  }

  if (data.accounts === null) {
    const note = document.createElement('p')
    note.textContent = '在此面板输入一次，登录后确认保存。下次可选择账号填充。适用于普通 HTTPS 标签页，可在设置中关闭。'
    const enable = document.createElement('button')
    enable.className = 'consent'
    enable.textContent = '开启密码管理'
    enable.onclick = async event => {
      if (!event.isTrusted || enable.disabled) return
      enable.disabled = true
      try {
        const accounts: Account[] = await ipcRenderer.invoke('picker:enable')
        renderAccounts(accounts, true)
      } catch {
        note.textContent = '无法启用，请检查系统安全存储后重新点击登录框。'
      }
    }
    body.append(note, enable)
  } else renderAccounts(data.accounts, false)
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') choose(null)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = [...body.querySelectorAll('button')]
      const index = buttons.findIndex(b => b === document.activeElement)
      buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      event.preventDefault()
    }
  })
  resize()
})
