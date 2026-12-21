import { ipcRenderer } from 'electron'
import { PAGE_CHANNEL } from '../shared/page'

interface Login { origin: string; username: string; password: string }

function visible(input: HTMLInputElement): boolean {
  if (input.disabled || input.readOnly || input.closest('[inert], [hidden]') ||
      !input.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
  const rect = input.getBoundingClientRect()
  return rect.width >= 24 && rect.height >= 12 &&
    document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === input
}

function fields(form: HTMLFormElement | null) {
  // 不向 GET、跨站提交、注册、改密或验证码表单填入密码。
  try {
    if (form && (!form.isConnected || form.getAttribute('method')?.toLowerCase() !== 'post' ||
        new URL(form.getAttribute('action') || location.href, document.baseURI).origin !== location.origin ||
        Array.from(form.elements).some(el => el.hasAttribute('formaction') || el.hasAttribute('formmethod') ||
          el.matches('[autocomplete~="new-password" i]')))) return
  } catch { return }
  const inputs = Array.from((form ?? document).querySelectorAll('input')).filter(el => el.form === form)
  // 部分统一认证页只有独立输入框和脚本登录按钮。只允许明确、唯一的可见登录区域。
  if (!form && (!Array.from(document.querySelectorAll('button, [role=button], input[type=button], a[onclick]'))
    .some(button => !button.closest('form') && button.checkVisibility() &&
      /^(登录|登陆|登錄|signin|login)$/i.test(((button instanceof HTMLInputElement ? button.value : button.textContent) || '').replace(/\s+/g, ''))) ||
    inputs.some(el => el.autocomplete.includes('new-password')))) return
  const secrets = inputs.filter(el => el.type === 'password')
  if (secrets.length !== 1 || !visible(secrets[0])) return
  const candidates = inputs.filter(el => ['text', 'email', 'tel'].includes(el.type) &&
    !/captcha|verify|验证码|动态码|otp/i.test([el.id, el.name, el.placeholder].join(' ')) &&
    !el.autocomplete.includes('one-time-code') && visible(el))
  const user = candidates.find(el => el.autocomplete.includes('username')) ??
    (candidates.length === 1 ? candidates[0] : undefined)
  if (user && (form || user.parentElement?.closest('section, main, [role=dialog], body') ===
      secrets[0].parentElement?.closest('section, main, [role=dialog], body'))) return { user, pass: secrets[0] }
}

function fill(form: HTMLFormElement | null, login: Login, replace = false): boolean {
  if (login.origin !== location.origin || document.visibilityState !== 'visible') return false
  const pair = fields(form)
  if (!pair || (!replace && (pair.pass.value || (pair.user.value && pair.user.value !== login.username)))) return false
  if (replace) pair.pass.value = ''
  if (pair.user.value !== login.username) {
    pair.user.value = login.username
    pair.user.dispatchEvent(new Event('input', { bubbles: true }))
    pair.user.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const check = fields(form)
  if (check?.pass !== pair.pass || check.user !== pair.user || pair.user.value !== login.username || pair.pass.value) return false
  pair.pass.value = login.password
  pair.pass.dispatchEvent(new Event('input', { bubbles: true }))
  pair.pass.dispatchEvent(new Event('change', { bubbles: true }))
  return true
}

// 只报告交互和结果，不把网页表单内容发给主进程。
function watchLogin(): (prepared: boolean) => void {
  let edited = false
  let attempted = false
  let probe = 0
  const visiblePassword = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type=password]'))
    .find(el => visible(el) && !el.autocomplete.includes('new-password'))
  const blocked = () => !!visiblePassword() ||
    !!document.querySelector('[aria-invalid=true], input[autocomplete="one-time-code" i]') ||
    /登录失败|认证失败|密码错误|验证码|二次验证|authentication failed|invalid password|verification code/i.test(document.body?.innerText.slice(0, 1600) ?? '')

  function checkLanding(): void {
    if (document.visibilityState !== 'visible') return
    const status = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStatus
    ipcRenderer.send(PAGE_CHANNEL.loginResult, !blocked() && (!status || status < 400))
  }

  function attempt(): void {
    if (!edited || attempted || !visiblePassword()) return
    attempted = true
    ipcRenderer.send(PAGE_CHANNEL.loginAttempt)
    const initial = location.href
    let count = 0
    // 单页应用没有整页跳转，只有登录框消失并出现路由变化或已登录标识时才提示。
    window.clearInterval(probe)
    probe = window.setInterval(() => {
      if (++count > 60 || !attempted) {
        window.clearInterval(probe)
        attempted = false
        return
      }
      if (blocked()) return
      if (location.href !== initial || document.querySelector('a[href*="logout" i]') ||
          /退出登录|安全退出|注销登录|sign out|log out/i.test(document.body?.innerText.slice(0, 1600) ?? '')) {
        window.clearInterval(probe)
        checkLanding()
      }
    }, 500)
  }

  window.addEventListener('input', event => {
    if (!event.isTrusted || !(event.target instanceof HTMLInputElement)) return
    const target = event.target
    const pair = fields(target.form)
    if (pair && (pair.user === target || pair.pass === target)) ipcRenderer.send(PAGE_CHANNEL.loginEdited)
    if (target.type === 'password' || pair?.user === target) {
      edited = false
      attempted = false
      clearInterval(probe)
    }
  }, true)
  window.addEventListener('submit', event => {
    if (event.isTrusted && event.target === visiblePassword()?.form) attempt()
  }, true)
  window.addEventListener('click', event => {
    if (!edited || !event.isTrusted || !(event.target instanceof Element)) return
    const button = event.target.closest('button, input[type=submit], input[type=button], [role=button], a, [onclick]')
    if (!button) return
    const label = button instanceof HTMLInputElement ? button.value : button.textContent
    if (/^(登录|登陆|登錄|统一身份认证|signin|login)$/i.test((label || '').trim().replace(/\s+/g, '')) ||
        (button.matches('button[type=submit],input[type=submit]') && button.closest('form') === visiblePassword()?.form)) attempt()
  }, true)
  window.addEventListener('keydown', event => {
    if (event.isTrusted && event.key === 'Enter' && !event.isComposing && event.target === visiblePassword()) attempt()
  }, true)
  window.addEventListener('load', () => window.setTimeout(() => { if (!attempted) checkLanding() }, 1100), { once: true })
  return (prepared: boolean) => { edited = prepared; attempted = false; clearInterval(probe) }
}

export function installLoginFill(): void {
  const markPrepared = watchLogin()
  let generation = 0
  let open = false
  function dismiss(): void {
    generation++
    if (open) ipcRenderer.send(PAGE_CHANNEL.loginClose)
    open = false
  }
  window.addEventListener('pointerdown', dismiss, true)
  window.addEventListener('input', dismiss, true)
  window.addEventListener('scroll', dismiss, true)
  window.addEventListener('keydown', dismiss, true)
  window.addEventListener('pagehide', dismiss)
  // 只有真实点击可打开应用自己的选择器。网页无法获得账号清单。
  window.addEventListener('click', async event => {
    const target = event.target
    if (!event.isTrusted || !(target instanceof HTMLInputElement) || !document.hasFocus()) return
    const form = target.form
    const pair = fields(form)
    if (!pair || (target !== pair.user && target !== pair.pass)) return
    const { left, top, bottom } = target.getBoundingClientRect()
    const current = ++generation
    open = true
    const login: (Login & { prepared: boolean }) | null = await ipcRenderer.invoke(
      PAGE_CHANNEL.loginFocus, { left, top, bottom }
    ).catch(() => null)
    if (current !== generation) return
    open = false
    const check = fields(form)
    if (login && check?.user === pair.user && check.pass === pair.pass && target.form === form &&
        fill(form, login, true)) markPrepared(login.prepared)
  }, true)

  ipcRenderer.on(PAGE_CHANNEL.loginFill, (_event, login: Login & { prepared: boolean }) => {
    const forms = [...Array.from(document.forms), null].filter(form => fields(form))
    if (forms.length === 1 && fill(forms[0], login)) markPrepared(login.prepared)
  })
}
