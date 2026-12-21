// 在隔离世界内执行固定操作，不接收调用方脚本或选择器。
export async function pageCommand(origin: string, name: string, a: Record<string, any>): Promise<any> {
  if (location.origin !== origin) throw Error('页面已切换')
  const text = (el: HTMLElement) =>
    (
      el.getAttribute('aria-label') ||
      el.title ||
      (el instanceof HTMLInputElement ? el.placeholder || el.name : el.innerText) ||
      ''
    )
      .trim()
      .slice(0, 100)
  const visible = (el: HTMLElement) => el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
  const controls = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        'a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[contenteditable=true],video'
      )
    ]
      .filter(visible)
      .slice(0, 500)
  const clean = (url: string) => {
    try {
      const u = new URL(url)
      return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : ''
    } catch {
      return ''
    }
  }
  const state = globalThis as any
  const secretPage = () =>
    state.vaultProtected || !!document.querySelector('input[type=password],input[autocomplete=one-time-code]')
  // 填入后屏蔽表单所在文档的可读内容；登录跳转会创建新的隔离世界。
  if (
    state.vaultProtected &&
    !document.querySelector('input[type=password]') &&
    state.vaultField &&
    !state.vaultField.isConnected &&
    location.pathname !== state.vaultPath
  ) {
    state.vaultProtected = false
  }
  if (state.vaultProtected && !['page_snapshot', 'browser_click', 'vault_ready'].includes(name))
    throw Error('登录表单已保护')
  if (name === 'safe_view') return !secretPage()
  if (name === 'tabs_find') {
    if (secretPage()) return null
    const value = document.body.innerText.slice(0, 500000)
    const lower = value.toLowerCase()
    return a.queries.flatMap((q: string) => {
      const at = lower.indexOf(q.toLowerCase())
      return at < 0 ? [] : [{ query: q, at, text: value.slice(Math.max(0, at - 80), at + q.length + 100) }]
    })
  }
  if (name === 'frame_rect') {
    if (secretPage()) throw Error('登录页禁止截屏')
    const item = [...document.querySelectorAll('iframe,frame')].find(
      (el) => (el as HTMLIFrameElement).contentWindow === window.frames[a.child]
    ) as HTMLIFrameElement | undefined
    if (!item || !visible(item)) throw Error('内嵌播放器不可见')
    item.scrollIntoView({ block: 'center', inline: 'center' })
    await new Promise((r) => setTimeout(r, 60))
    const box = item.getBoundingClientRect()
    const sx = box.width / item.offsetWidth,
      sy = box.height / item.offsetHeight
    const x = box.x + item.clientLeft * sx,
      y = box.y + item.clientTop * sy
    const left = Math.max(0, x, x + a.rect.x * sx),
      top = Math.max(0, y, y + a.rect.y * sy)
    const right = Math.min(innerWidth, x + item.clientWidth * sx, x + (a.rect.x + a.rect.width) * sx)
    const bottom = Math.min(innerHeight, y + item.clientHeight * sy, y + (a.rect.y + a.rect.height) * sy)
    if (
      right - left < 16 ||
      bottom - top < 16 ||
      !item.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    )
      throw Error('内嵌播放器被遮挡')
    return { x: left, y: top, width: right - left, height: bottom - top, time: a.rect.time }
  }
  const videos = [...document.querySelectorAll('video')]
  const v = videos[a.index ?? 0]
  const description = (m: HTMLVideoElement, index: number) => ({
    index,
    time: m.currentTime,
    duration: Number.isFinite(m.duration) ? m.duration : null,
    paused: m.paused,
    width: m.videoWidth,
    height: m.videoHeight,
    rate: m.playbackRate,
    protected: !!m.mediaKeys
  })
  if (name === 'video_list')
    return secretPage() ? [] : videos.map(description).filter((p) => visible(videos[p.index]))
  if (name === 'page_snapshot' || name === 'page_tables') {
    const nodes = controls().filter(
      (el) => !state.vaultProtected || el.matches('button[type=submit],form button:not([type]),input[type=submit]')
    )
    state.courses = nodes
    state.snapshot = crypto.getRandomValues(new Uint32Array(2)).join('-')
    if (name === 'page_tables') {
      if (secretPage()) throw Error('登录表单已保护')
      const rows = [...document.querySelectorAll('table')].flatMap((table, tableIndex) => {
        const headers = [...table.rows].find((r) => r.querySelector('th') && !r.querySelector('td'))
        const columns = headers ? [...headers.cells].slice(0, 20).map((c) => text(c)) : []
        return [...table.rows].flatMap((row, rowIndex) => {
          if (
            !visible(row) ||
            row === headers ||
            (a.query && !row.innerText.toLowerCase().includes(a.query.toLowerCase()))
          )
            return []
          const cells = [...row.cells].slice(0, 20).map((c) => c.innerText.trim().slice(0, 250))
          const actions = nodes.flatMap((el, id) => (el.closest('tr') === row ? [{ id, label: text(el) }] : []))
          return [{ table: tableIndex, row: rowIndex, columns, cells, actions }]
        })
      })
      return { snapshot: state.snapshot, total: rows.length, rows: rows.slice(a.offset, a.offset + a.limit) }
    }
    return {
      title: state.vaultProtected ? '登录' : document.title,
      page: state.vaultProtected ? origin : clean(location.href),
      snapshot: state.snapshot,
      elements: nodes.map((el, id) => ({
        id,
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        type: el instanceof HTMLInputElement ? el.type : undefined,
        label: state.vaultProtected ? '提交' : text(el)
      }))
    }
  }
  if (name === 'page_links' || name === 'page_images') {
    const nodes = name === 'page_links' ? [...document.links] : [...document.images]
    return nodes
      .slice(0, 400)
      .map((el) =>
        el instanceof HTMLImageElement
          ? { alt: el.alt.slice(0, 120), src: clean(el.currentSrc || el.src) }
          : { text: text(el), href: clean(el.href) }
      )
  }
  if (['page_text', 'page_markdown', 'page_find'].includes(name)) {
    const root = document.querySelector<HTMLElement>('article,main,[role=main]') ?? document.body
    const value =
      name === 'page_markdown'
        ? [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,tr')]
            .filter(visible)
            .map(
              (el) =>
                (/^H\d$/.test(el.tagName) ? '#'.repeat(+el.tagName[1]) + ' ' : el.tagName === 'LI' ? '- ' : '') +
                el.innerText.trim()
            )
            .join('\n\n') || root.innerText
        : (a.main ? root : document.body).innerText
    const at = name === 'page_find' ? value.toLowerCase().indexOf(a.query.toLowerCase(), a.offset) : a.offset
    const start = name === 'page_find' ? Math.max(0, at - 240) : at
    return { total: value.length, at, text: at < 0 ? '' : value.slice(start, start + a.limit) }
  }
  if (name === 'browser_scroll') {
    window.scrollBy(0, a.pixels)
    return { y: scrollY }
  }
  if (name === 'browser_screenshot') return !secretPage() && { width: innerWidth, height: innerHeight }
  if (name === 'browser_click_point') {
    const node = document.elementFromPoint(a.x, a.y)
    if (
      !(node instanceof HTMLElement) ||
      secretPage() ||
      node.closest('iframe,embed,object,form,input,textarea,select,label,a[download]')
    )
      throw Error('此处不允许坐标点击')
    const link = node.closest('a')
    if (link && !clean(link.href)) throw Error('不支持此链接')
    node.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, clientX: a.x, clientY: a.y, view: window })
    )
    return { ok: true }
  }
  if (name === 'page_select' || name === 'browser_click' || name === 'browser_type' || name === 'browser_key') {
    const el = state.snapshot === a.snapshot ? (state.courses?.[a.element] as HTMLElement) : null
    if (!el?.isConnected || !visible(el)) throw Error('请重新获取页面结构')
    if (name === 'page_select')
      return { text: (el.closest<HTMLElement>('p,li,section,article,main') ?? el).innerText.slice(0, 12000) }
    const field = el instanceof HTMLInputElement
    if (name === 'browser_click') {
      if (field && ['file', 'password'].includes(el.type)) throw Error('请手动操作')
      if (el instanceof HTMLAnchorElement && (!clean(el.href) || el.hasAttribute('download')))
        throw Error('不支持此链接')
      if (
        secretPage() &&
        !(
          !state.vaultProtected &&
          el instanceof HTMLAnchorElement &&
          el.protocol === 'https:' &&
          !el.username &&
          !el.password &&
          !el.closest('form') &&
          ![
            ...document.querySelectorAll<HTMLInputElement>(
              'input[type=password],input[autocomplete=one-time-code]'
            )
          ].some((input) => input.value)
        ) &&
        !(el instanceof HTMLButtonElement && el.type === 'submit' && el.form) &&
        !(field && el.type === 'submit')
      )
        throw Error('登录页仅支持提交按钮')
      el.scrollIntoView({ block: 'center' })
      el.click()
    } else if (name === 'browser_key') {
      if (secretPage()) throw Error('登录页不支持按键')
      el.focus()
      for (const type of ['keydown', 'keyup'])
        el.dispatchEvent(new KeyboardEvent(type, { key: a.key, bubbles: true }))
      if (a.key === 'Enter' && field && el.form) el.form.requestSubmit()
    } else {
      if (
        !(
          el instanceof HTMLTextAreaElement ||
          (field && ['text', 'search', 'url', 'tel', 'email', 'password'].includes(el.type))
        ) ||
        el.disabled ||
        el.readOnly ||
        el.autocomplete.includes('one-time-code')
      )
        throw Error('不支持的输入框')
      if (
        field &&
        el.type === 'password' &&
        (!a.confirmed ||
          location.protocol !== 'https:' ||
          !el.form ||
          el.form.method !== 'post' ||
          new URL(el.form.action).origin !== origin)
      )
        throw Error('密码仅允许在已确认的 HTTPS 同源表单中填写')
      if (a.confirmed && !(field && el.type === 'password')) throw Error('输入框已改变')
      el.value = a.text
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return { ok: true }
  }
  if (name === 'vault_ready') {
    const inputs = document.querySelectorAll<HTMLInputElement>('input[type=password]')
    const pass = inputs[0]
    if (
      inputs.length !== 1 ||
      !visible(pass) ||
      pass.disabled ||
      pass.readOnly ||
      pass.value ||
      pass.autocomplete.includes('new-password')
    )
      return false
    const form = pass.form
    if (
      form &&
      (form.method !== 'post' ||
        new URL(form.action).origin !== origin ||
        form.querySelector('[formaction],[formmethod]'))
    )
      return false
    state.vaultProtected = true
    state.vaultField = pass
    state.vaultPath = location.pathname
    state.snapshot = null
    return true
  }
  if (!v || v.mediaKeys) throw Error('没有可操作的普通视频')
  if (name === 'video_subtitles') {
    const track = v.textTracks[a.track]
    if (!track) return { tracks: [...v.textTracks].map((t) => ({ label: t.label, language: t.language })) }
    const old = track.mode
    try {
      if (old === 'disabled') track.mode = 'hidden'
      for (let i = 0; i < 25 && !track.cues?.length; i++) await new Promise((r) => setTimeout(r, 100))
      return [...(track.cues || [])].slice(a.offset, a.offset + 500).map((c) => ({
        start: c.startTime,
        end: c.endTime,
        text: (c as VTTCue).text?.slice(0, 2000)
      }))
    } finally {
      track.mode = old
    }
  }
  if (name === 'video_play') await v.play()
  if (name === 'video_pause') v.pause()
  if (name === 'video_speed') v.playbackRate = a.rate
  if (name === 'video_seek' || name === 'video_frame') {
    if (!Number.isFinite(v.duration) || a.time > v.duration + 0.001) throw Error('时间超出范围')
    if (name === 'video_frame') {
      v.pause()
      v.scrollIntoView({ block: 'center' })
    }
    v.currentTime = Math.min(Math.max(0, v.duration - 0.01), a.time)
    for (let i = 0; i < 150 && (v.seeking || v.readyState < 2); i++) await new Promise((r) => setTimeout(r, 60))
    if (v.seeking || v.readyState < 2 || !v.isConnected || v.mediaKeys) throw Error('无法定位视频')
    if (name === 'video_frame') {
      if (secretPage()) throw Error('登录页禁止截屏')
      await new Promise((r) => setTimeout(r, 100))
      if (a.embedded) {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, a.width / Math.max(1, v.videoWidth), 1600 / Math.max(1, v.videoHeight))
        canvas.width = Math.round(v.videoWidth * scale)
        canvas.height = Math.round(v.videoHeight * scale)
        if (canvas.width && canvas.height) {
          try {
            canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height)
            return { time: v.currentTime, jpeg: canvas.toDataURL('image/jpeg', 0.9) }
          } catch {
            /* 跨源画布不可读时只截取可见区域 */
          }
        }
      }
      const rect = v.getBoundingClientRect()
      if (a.embedded) return { time: v.currentTime, x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      if (
        rect.width < 16 ||
        rect.height < 16 ||
        rect.x < -1 ||
        rect.y < -1 ||
        rect.right > innerWidth + 1 ||
        rect.bottom > innerHeight + 1
      )
        throw Error('请让完整播放器显示在页面中')
      return { time: v.currentTime, x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    }
  }
  return description(v, a.index)
}
