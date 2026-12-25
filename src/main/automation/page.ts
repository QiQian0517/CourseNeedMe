// 在隔离世界内执行固定操作，不接收调用方脚本或选择器。
export async function pageCommand(origin: string, name: string, a: Record<string, any>): Promise<any> {
  if (location.origin !== origin) throw Error('页面已切换')
  const text = (el: HTMLElement) =>
    (
      el.getAttribute('aria-label') ||
      el.title ||
      (el instanceof HTMLInputElement
        ? el.placeholder || (['button', 'submit', 'reset'].includes(el.type) ? el.value : '') || el.name
        : el.innerText) ||
      ''
    )
      .trim()
      .slice(0, 100)
  const visible = (el: HTMLElement) => el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
  // Walk through shadow hosts as well as ordinary scrolling containers.
  const parentOf = (el: HTMLElement): HTMLElement | null => {
    const root = el.getRootNode()
    return el.parentElement ?? (root instanceof ShadowRoot ? root.host as HTMLElement : null)
  }
  const clipped = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    let left = Math.max(0, r.left), right = Math.min(innerWidth, r.right)
    let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom)
    for (let p = parentOf(el); p && p !== document.documentElement; p = parentOf(p)) {
      const css = getComputedStyle(p)
      if (css.display === 'contents' || css.display === 'inline') continue
      const b = p.getBoundingClientRect()
      if (css.overflowX !== 'visible') {
        left = Math.max(left, b.left)
        right = Math.min(right, b.right)
      }
      if (css.overflowY !== 'visible') {
        top = Math.max(top, b.top)
        bottom = Math.min(bottom, b.bottom)
      }
    }
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  }
  const hit = (el: HTMLElement, x: number, y: number) => {
    let node: Element = el
    for (;;) {
      const root = node.getRootNode() as Document | ShadowRoot
      if (!node.contains(root.elementFromPoint(x, y))) return false
      if (!(root instanceof ShadowRoot)) return true
      node = root.host
    }
  }
  const settle = async (el: HTMLElement) => {
    let last = '', stable = 0
    for (let i = 0; i < 48; i++) {
      await new Promise(resolve => setTimeout(resolve, 32))
      if (!el.isConnected) throw Error('滚动后元素已更新，请重新获取快照')
      const r = el.getBoundingClientRect()
      const key = [r.x, r.y, r.width, r.height, el.scrollTop, el.scrollLeft].join(',')
      stable = key === last ? stable + 1 : 0
      if (stable >= 3) return
      last = key
    }
    throw Error('滚动尚未稳定，请重新获取快照')
  }
  const reveal = async (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const c = clipped(el)
    if (c.width + 1 < r.width || c.height + 1 < r.height ||
        !hit(el, r.x + r.width / 2, r.y + r.height / 2)) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
      await settle(el)
    }
  }
  const roots: (Document | ShadowRoot)[] = [document]
  if (name==='link_preview'||name==='classic_hit'||name==='spatial_surface'||['page_snapshot', 'page_tables', 'page_hit_test', 'inspect', 'stamp', 'keyboard_target', 'safe_view', 'browser_screenshot', 'browser_click', 'browser_click_point', 'browser_scroll', 'frame_rect'].includes(name)) {
    for (const root of roots) {
      for (const host of root.querySelectorAll('*')) if (host.shadowRoot) roots.push(host.shadowRoot)
    }
  }
  const pointerControls = new WeakSet<HTMLElement>()
  const controls = () => {
    const result: HTMLElement[] = []
    const seen = new Set<HTMLElement>()
    for (const root of roots) {
      for (const el of root.querySelectorAll<HTMLElement>(
        'a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[contenteditable=true],video,div[onclick],span[onclick],canvas,summary,[role=option],[role=menuitem],[role=combobox],[role=tab],[aria-expanded],[tabindex]:not([tabindex="-1"])'
      )) {
        if (visible(el) && !seen.has(el)) {
          seen.add(el)
          result.push(el)
        }
        if (result.length >= 500) return result
      }
    }
    if (name === 'page_snapshot') {
      for (const root of roots) {
        for (const el of root.querySelectorAll<HTMLElement>('div,span,li')) {
          if (result.length >= 500) break
          if (seen.has(el) || !visible(el) ||
              el.closest('a,button,input,textarea,select,label,summary,[contenteditable=true],[role=button],[role=link],[onclick],[aria-expanded]'))
            continue
          if (getComputedStyle(el).cursor !== 'pointer') continue
          const label = (el.innerText || '').trim()
          if (!label || label.length > 120) continue
          if (result.some(other => other !== el && other.contains(el))) continue
          if (Array.from(el.children).some(child => child instanceof HTMLElement && visible(child) &&
              child.innerText.trim() === label && getComputedStyle(child).cursor === 'pointer')) continue
          seen.add(el)
          pointerControls.add(el)
          result.push(el)
        }
      }
    }
    return result
  }
  const clean = (url: string) => {
    try {
      const u = new URL(url)
      return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : ''
    } catch {
      return ''
    }
  }
  // Anchors whose href is only a JS handler, fragment, or empty are page buttons, not navigations.
  const supportedAnchor = (el: HTMLAnchorElement) => {
    if (el.hasAttribute('download')) return false
    const raw = el.getAttribute('href')
    if (raw === null) return true
    const href = raw.trim().toLowerCase()
    return !href || href.startsWith('#') || href.startsWith('javascript:') || !!clean(el.href)
  }
  const state = globalThis as any
  const secretPage = () =>
    state.vaultProtected || roots.some(root => root.querySelector('input[type=password],input[autocomplete=one-time-code]'))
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
  const loginAccess = a.loginAccess === true
  if (state.vaultProtected && !loginAccess) {
    if (a.loginGate) throw Error('LOGIN_PAGE_APPROVAL_REQUIRED')
    if (!['page_snapshot', 'browser_click', 'vault_ready'].includes(name))
      throw Error('登录表单已保护')
  }
  const secret = secretPage()
  const locked = () => {
    if (!secret || loginAccess) return false
    if (a.loginGate) throw Error('LOGIN_PAGE_APPROVAL_REQUIRED')
    return true
  }
  const vaultLocked = !loginAccess && !!state.vaultProtected
  if (window !== window.top && ['page_snapshot', 'browser_click'].includes(name) && locked())
    throw Error('不支持内嵌登录表单')
  if (name === 'link_preview') {
    if (locked()) return null
    // page_links omits query and fragment. A shortened URL is usable only
    // when all matching links agree. Never substitute the page's destination.
    const exact: HTMLAnchorElement[] = [], shortened: HTMLAnchorElement[] = []
    const allowShort = !a.realClick && clean(a.href) === a.href
    const eligible = (el: HTMLAnchorElement) =>
      el.isConnected && !el.closest('[inert],[aria-disabled=true],[aria-hidden=true],form') &&
      !el.hasAttribute('download') && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    for (const root of roots) {
      for (const el of root.querySelectorAll<HTMLAnchorElement>('a[href]:not([download])')) {
        if (!(el instanceof HTMLAnchorElement)) continue
        const href = el.href
        if (href === a.href) {
          if (eligible(el)) exact.push(el)
        } else if (allowShort && href.startsWith(a.href) && clean(href) === a.href && eligible(el)) {
          shortened.push(el)
        }
      }
    }
    const links = exact.length ? exact : shortened
    if (!links.length || (!exact.length && links.some(el => el.href !== links[0].href))) return null
    const point = (el: HTMLAnchorElement) => {
      const clip = clipped(el)
      if (!clip.width || !clip.height) return null
      // Wrapped links can have empty space in the center of their bounding box.
      for (const part of el.getClientRects()) {
        const x = Math.max(part.left, clip.x), y = Math.max(part.top, clip.y)
        const width = Math.min(part.right, clip.x + clip.width) - x
        const height = Math.min(part.bottom, clip.y + clip.height) - y
        if (width > 0 && height > 0 && hit(el, x + width / 2, y + height / 2))
          return { x, y, width, height }
      }
      return null
    }
    for (const link of links) {
      const rect = point(link)
      if (rect) return rect
    }
    const link = links.find(el => {
      const r = el.getBoundingClientRect()
      return r.width && r.height && (!clipped(el).width || !clipped(el).height)
    })
    if (!link) return null
    const href = link.href
    await reveal(link)
    return eligible(link) && link.href === href && !locked() ? point(link) : null
  }
  if (name === 'keyboard_target') {
    let el = document.activeElement
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
    if (locked() || el?.closest('iframe,object,embed,input[type=file],[autocomplete*=cc-]'))
      throw Error('此页面不允许键盘操作')
    if (!(el instanceof HTMLElement) || el === document.body || el === document.documentElement) return null
    const r = clipped(el)
    return r.width && r.height ? r : null
  }
  const hitTarget = (x:number,y:number) => {
    let el = document.elementFromPoint(x,y)
    for(let i=0;el?.shadowRoot && i<12;i++){
      const child = el.shadowRoot.elementFromPoint(x,y)
      if (!child || child===el) break
      el=child
    }
    return el
  }
  if(name==='spatial_surface'){
    if(locked())throw Error('登录页面已保护')
    const ids:WeakMap<Element,string>=state.surfaceIds??=new WeakMap()
    const surfaces=roots.flatMap(root=>Array.from(root.querySelectorAll<HTMLElement>('canvas,svg')))
    const describe=(el:HTMLElement,index:number)=>{
      if(!ids.has(el))ids.set(el,Array.from(crypto.getRandomValues(new Uint32Array(3)),n=>n.toString(36)).join(''))
      const r=el.getBoundingClientRect()
      return {canvasId:ids.get(el),index,epoch:performance.timeOrigin,kind:el.localName,label:text(el),
       rect:{x:r.x,y:r.y,width:r.width,height:r.height},clip:clipped(el),
       width:el instanceof HTMLCanvasElement?el.width:r.width,height:el instanceof HTMLCanvasElement?el.height:r.height}
    }
    if(!a.canvasId)return surfaces.map(describe).filter(s=>s.kind==='canvas'||s.rect.width>=64&&s.rect.height>=64)
      .sort((x,y)=>Number(y.kind==='canvas')-Number(x.kind==='canvas')||y.rect.width*y.rect.height-x.rect.width*x.rect.height).slice(0,100)
    const index=surfaces.findIndex(el=>ids.get(el)===a.canvasId)
    if(index<0)return null
    const el=surfaces[index]
    if(a.reveal)await reveal(el)
    if(a.point&&!hit(el,a.point.x,a.point.y))return {blocked:true}
    if(a.point&&window!==window.top){
      const node=hitTarget(a.point.x,a.point.y)
      const link=node?.closest('a')
      if(!node||node.closest('iframe,embed,object,form,input,textarea,select,label,a[download]')||(link&&!clean((link as HTMLAnchorElement).href)))return {blocked:true}
    }
    if(a.hoverText){
      return {...describe(el,index),hoverText:document.body.innerText.slice(0,180000),
        cursor:a.point?getComputedStyle(hitTarget(a.point.x,a.point.y)??el).cursor:undefined}
    }
    return describe(el,index)
  }
  if (name === 'classic_hit') {
    const host = document.elementFromPoint(a.x, a.y)
    if (locked() || !host?.matches('ruffle-embed,ruffle-object,ruffle-player') ||
        host.closest('form,a,label,[contenteditable]')) return false
    const target = hitTarget(a.x, a.y)
    return !!target && !target.closest('input,textarea,select,form,a,label,[contenteditable]')
  }
  if (name === 'safe_view') return !locked()
  if (name === 'tabs_find') {
    if (locked()) return null
    const value = document.body.innerText.slice(0, 500000)
    const lower = value.toLowerCase()
    return a.queries.flatMap((q: string) => {
      const at = lower.indexOf(q.toLowerCase())
      return at < 0 ? [] : [{ query: q, at, text: value.slice(Math.max(0, at - 80), at + q.length + 100) }]
    })
  }
  if (name === 'frame_rect') {
    if (locked()) throw Error('登录页禁止截屏')
    const item = roots.flatMap(root => [...root.querySelectorAll('iframe,frame')]).find(
      (el) => (el as HTMLIFrameElement).contentWindow === window.frames[a.child]
    ) as HTMLIFrameElement | undefined
    if (!item || !visible(item)) throw Error('内嵌播放器不可见')
    if(a.spatial){
      if(a.reveal)await reveal(item)
      for(let el:HTMLElement|null=item;el;el=parentOf(el)){
        const style=getComputedStyle(el)
        if(style.transform!=='none'||style.rotate!=='none'||style.scale!=='none'||style.perspective!=='none')throw Error('UNSUPPORTED')
      }
      const r=item.getBoundingClientRect()
      if(Math.abs(r.width-item.offsetWidth)>1||Math.abs(r.height-item.offsetHeight)>1)throw Error('UNSUPPORTED')
      if(a.point&&!hit(item,a.point.x,a.point.y))throw Error('OCCLUDED')
      const style=getComputedStyle(item)
      const x=r.left+item.clientLeft+parseFloat(style.paddingLeft)
      const y=r.top+item.clientTop+parseFloat(style.paddingTop)
      return {x,y,clip:clipped(item)}
    }
    if (a.control) await reveal(item)
    else {
      item.scrollIntoView({ block: 'center', inline: 'center' })
      await new Promise((r) => setTimeout(r, 60))
    }
    const box = item.getBoundingClientRect()
    const sx = box.width / item.offsetWidth,
      sy = box.height / item.offsetHeight
    const x = box.x + item.clientLeft * sx,
      y = box.y + item.clientTop * sy
    if (a.control) {
      const cx = a.rect.x + a.rect.width / 2
      const cy = a.rect.y + a.rect.height / 2
      const px = x + cx * sx, py = y + cy * sy
      if (cx < 0 || cy < 0 || cx >= item.clientWidth || cy >= item.clientHeight ||
          !hit(item, px, py)) throw Error('内嵌控件被遮挡')
      return { x: px, y: py, width: 0, height: 0 }
    }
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
    protected: !!m.mediaKeys,
    visible: visible(m),
    readyState: m.readyState,
    networkState: m.networkState,
    error: m.error ? m.error.code : null
  })
  if (name === 'video_list')
    return locked() ? [] : videos.map(description)
  if (name === 'inspect' || name === 'stamp') {
    if (locked()) throw Error('登录页已保护')
    const stamp = {width:innerWidth,height:innerHeight,x:scrollX,y:scrollY,dpr:devicePixelRatio,doc:performance.timeOrigin}
    if (name === 'stamp') return stamp
    const nodes = a.textOnly ? [] : controls()
    return {stamp, ready:document.readyState, text:document.body.innerText.slice(0,180000),
      controls:nodes.map((el,id)=>({id,label:text(el),role:el.getAttribute('role')||el.localName,
        disabled:el.matches(':disabled,[aria-disabled=true]'),checked:el.matches(':checked'),
        expanded:el.getAttribute('aria-expanded'),selected:el.getAttribute('aria-selected'),pressed:el.getAttribute('aria-pressed'),
        focused:el===document.activeElement})),
      cursor:a.x===undefined ? undefined : getComputedStyle(document.elementFromPoint(a.x,a.y) || document.body).cursor }
  }
  if(name==='record_rect'){
    if(!state.recordTarget || state.recordTarget.id!==a.id){
      const el=state.snapshot===a.snapshot&&state.courses?.[a.element]
      if(!el?.isConnected)throw Error('请重新获取快照')
      state.recordTarget={id:a.id,ref:new WeakRef(el)}
    }
    const el=state.recordTarget.ref.deref()
    if(!el?.isConnected)throw Error('录制目标已移除')
    const rect=clipped(el)
    if(!rect.width||!rect.height)throw Error('录制目标不在视口中')
    return rect
  }
  if (name === 'element_rect') {
    const el = state.snapshot === a.snapshot && state.courses?.[a.element]
    if (!el?.isConnected) throw Error('请重新获取快照')
    const rect = clipped(el)
    if (!rect.width || !rect.height) throw Error('元素不在视口中')
    return rect
  }

  if (name === 'page_snapshot' || name === 'page_tables' || name === 'page_hit_test') {
    const privatePage = locked()
    const nodes = controls().filter(
      (el) => !(vaultLocked || a.submitsOnly) || el.matches('button[type=submit],form button:not([type]),input[type=submit]')
    )
    if (!a.inspectOnly) state.courses = nodes
    if (!a.inspectOnly) state.scrollers = []
    if (name === 'page_snapshot' && !a.inspectOnly && !a.compact && !privatePage) {
      for (const root of roots) {
        for (const el of root.querySelectorAll<HTMLElement>('div,ul,ol,main,section,aside,nav,[role=listbox],[role=grid]')) {
          if (el.clientHeight && el.scrollHeight > el.clientHeight + 1 &&
              /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) state.scrollers.push(el)
          if (state.scrollers.length >= 40) break
        }
        if (state.scrollers.length >= 40) break
      }
    }
    if (!a.inspectOnly) state.snapshot = crypto.getRandomValues(new Uint32Array(2)).join('-')
    if (name === 'page_tables') {
      if (privatePage) throw Error('登录表单已保护')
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
    // Share ancestor descriptions across controls. Never expand login form context.
    if (name==='page_hit_test') {
      if (privatePage) throw Error('登录页已保护')
      const axis=(v:number,max:number)=>a.unit==='percent'?Math.min(max-1,Math.floor(v*max/100)):v
      if (a.unit==='percent' && Math.max(a.x,a.y)>100) throw Error('坐标超出视口')
      const x=axis(a.x,innerWidth), y=axis(a.y,innerHeight)
      const node=hitTarget(x,y)
      if (!node) throw Error('坐标超出视口')
      const id=nodes.findIndex(el=>el===node)
      let parent:Element|null=node
      let index=id
      while(index<0 && parent) {
        parent=parent.parentElement ?? ((parent.getRootNode() as ShadowRoot).host || null)
        index=nodes.indexOf(parent as HTMLElement)
      }
      const control=nodes[index]
      const embedded=!!node.closest('iframe,frame,embed,object')
      return {snapshot:state.snapshot,x,y,target:{tag:node.localName,role:node.getAttribute('role')},
        clickableAncestor:control ? {element:index,tag:control.localName,label:text(control),
          disabled:control.matches(':disabled,[aria-disabled=true]')} : null,
        recommendedAction:control?'browser_click':embedded?'browser_click_point':null}
    }
    const detailed = !a.compact && !privatePage
    const groups: { id: number; parent: number | null; role: string; label?: string }[] = []
    const groupIds = new Map<HTMLElement, number>()
    const groupFor = (el: HTMLElement) => {
      const path: HTMLElement[] = []
      let parent: number | null = null
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const known = groupIds.get(p)
        if (known !== undefined) {
          parent = known
          break
        }
        if (p.matches('main,nav,section,article,aside,dialog,form,fieldset,ul,ol,li,table,tr,details,[aria-label],[aria-labelledby],[role]') ||
            p.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,[role=heading])')) path.push(p)
        if (path.length === 8) break
      }
      for (const item of path.reverse()) {
        const heading = item.querySelector<HTMLElement>(
          ':scope > :is(h1,h2,h3,h4,h5,h6,legend,caption,summary,[role=heading]), :scope > header > :is(h1,h2,h3,h4,h5,h6)'
        )
        const first = item instanceof HTMLTableRowElement ? item.cells[0] : null
        const ref = item.getAttribute('aria-labelledby')?.split(/\s+/)[0]
        const source = (ref && document.getElementById(ref)) || heading || first
        const label = (item.getAttribute('aria-label') || (source && visible(source) && text(source)) ||
          (item.matches('li,article,[role=listitem]') && item.innerText.trim().slice(0, 80)) || '').trim().slice(0, 80)
        const id = groups.length
        groups.push({ id, parent, role: item.getAttribute('role') || item.localName, label: label || undefined })
        groupIds.set(item, id)
        parent = id
      }
      return parent
    }
    const details = (el: HTMLElement) => {
      const r = el.getBoundingClientRect()
      const flags: Record<string, boolean | string> = {}
      if (el.matches(':disabled') || el.closest('[inert],[aria-disabled=true]')) flags.disabled = true
      if (el.matches('[readonly],[aria-readonly=true]')) flags.readonly = true
      if (el.matches('[required],[aria-required=true]')) flags.required = true
      if (document.activeElement === el) flags.focused = true
      if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type))
        flags.checked = el.indeterminate ? 'mixed' : el.checked
      if (el.matches('summary') && el.parentElement instanceof HTMLDetailsElement)
        flags.expanded = el.parentElement.open
      for (const key of ['checked', 'selected', 'expanded', 'pressed', 'current', 'busy']) {
        const value = el.getAttribute('aria-' + key)
        if (value === 'true' || value === 'false') flags[key] = value === 'true'
        else if (value && ['mixed', 'page', 'step', 'location', 'date', 'time'].includes(value)) flags[key] = value
      }
      const clip = clipped(el)
      const inViewport = clip.width > 0 && clip.height > 0
      const options = el instanceof HTMLSelectElement ? Array.from(el.options).slice(0, 100).map((o, index) =>
        ({ index, label: o.label.slice(0, 80), selected: o.selected, disabled: o.matches(':disabled') })) : undefined
      const row=el.closest<HTMLElement>('tr,li,[role=row],[role=listitem]') ?? el.parentElement
      const context = row && row!==document.body && !row.closest('form') ?
        row.innerText.trim().replace(/\s+/g,' ').slice(0,96) : ''
      return { group: groupFor(el), context:context && context!==text(el) ? context:undefined, options, shadow: el.getRootNode() instanceof ShadowRoot || undefined,
        canvas: el instanceof HTMLCanvasElement ? { width: el.width, height: el.height } : undefined, rect: { x: Math.round(r.x), y: Math.round(r.y),
        width: Math.round(r.width), height: Math.round(r.height) }, inViewport, state: flags }
    }
    const elements = nodes.map((el,id)=>{
      const role = el.getAttribute('role') || (pointerControls.has(el) || el.matches('div[onclick],span[onclick]') ? 'button' : el.tagName.toLowerCase())
      const label = vaultLocked ? '提交' : text(el)
      const matches=(source:string,q:string)=>source.toLowerCase().includes(q.toLowerCase())
      if ((a.role && role!==a.role) || (a.roles && !a.roles.includes(role)) || (a.label && !matches(label,a.label))) return null
      if (a.within) {
        if (privatePage) return null
        let found=false
        for(let p=el.parentElement;p && p!==document.body;p=p.parentElement) {
          if (matches(p.getAttribute('aria-label') || '',a.within) ||
            matches(p.querySelector<HTMLElement>(':scope > :is(h1,h2,h3,h4,legend,caption)')?.innerText||'',a.within) ||
            (p.innerText.length<360 && matches(p.innerText,a.within))) { found=true; break }
        }
        if (!found) return null
      }
      if (a.visibleOnly || a.region) {
        const r=clipped(el), x=r.x+r.width/2, y=r.y+r.height/2, area=a.region
        if (!r.width || !r.height || (area==='top' && y>=innerHeight/2) || (area==='bottom' && y<innerHeight/2) ||
          (area==='left' && x>=innerWidth/2) || (area==='right' && x<innerWidth/2) ||
          (area && typeof area==='object' && (x<area.x || y<area.y || x>=area.x+area.width || y>=area.y+area.height))) return null
      }
      return {id,role,label,type:el instanceof HTMLInputElement ? el.type : undefined,...(detailed ? details(el):{})}
    }).filter(Boolean)
    return {
      ...(detailed ? { viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY }, groups } : {}),
      ...(state.scrollers.length ? { scrollers: state.scrollers.map((el: HTMLElement, id: number) => ({
        id, label: el.getAttribute('aria-label')?.slice(0, 80) || el.innerText.trim().slice(0, 45),
        top: el.scrollTop, height: el.clientHeight, total: el.scrollHeight
      })) } : {}),
      title: vaultLocked ? '登录' : document.title,
      page: vaultLocked ? origin : clean(location.href),
      snapshot: state.snapshot,
      elements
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
    if (name==='page_find' && a.queries) {
      const lower=value.toLowerCase()
      const matches=a.queries.map((query:string)=>{
        const at=lower.indexOf(query.toLowerCase(),a.offset)
        return {query,at,text:at<0?'':value.slice(Math.max(0,at-a.context),at+query.length+a.context)}
      })
      return {total:value.length,matches}
    }
    const at = name === 'page_find' ? value.toLowerCase().indexOf(a.query.toLowerCase(), a.offset) : a.offset
    const start = name === 'page_find' ? Math.max(0, at - 240) : at
    return { total: value.length, at, text: at < 0 ? '' : value.slice(start, start + a.limit) }
  }
  if (name === 'browser_scroll') {
    if (a.scroller !== undefined) {
      const panel = a.snapshot === state.snapshot ? state.scrollers?.[a.scroller] as HTMLElement : undefined
      if (!panel?.isConnected || locked()) throw Error('请重新获取滚动区快照')
      await reveal(panel)
      panel.scrollBy({ top: a.pixels, behavior: 'smooth' })
      await settle(panel)
      return { y: panel.scrollTop, total: panel.scrollHeight, height: panel.clientHeight }
    }
    window.scrollBy({ top: a.pixels, behavior: 'smooth' })
    await settle(document.documentElement)
    return { y: scrollY }
  }
  if (name === 'browser_screenshot') return !locked() && { width: innerWidth, height: innerHeight }
  if (name === 'browser_click_point') {
    const coordinate = (value: number, size: number) => {
      if (a.unit !== 'percent') return value
      if (value < 0 || value > 100 || size < 1) throw Error('百分比坐标必须在 0 到 100 之间')
      return Math.min(size - 1, Math.floor(size * value / 100))
    }
    const x = coordinate(a.x, innerWidth)
    const y = coordinate(a.y, innerHeight)
    const raw = hitTarget(x,y)
    const graphic = a.mouse && raw instanceof SVGElement && !raw.closest('a,foreignObject,form,label')
    const node = raw instanceof SVGElement && !graphic ? raw.closest<HTMLElement>('button,[role=button],a,div[onclick],span[onclick]') : raw
    const embedded = node instanceof HTMLElement && node.matches('iframe,frame,embed,object')
    if (
      !(node instanceof HTMLElement || (graphic && node instanceof SVGElement)) ||
      locked() ||
      (a.mouse && node.shadowRoot) ||
      (!embedded && !(node instanceof HTMLInputElement && (origin==='null' || (node.type==='file' && a.internalFilePicker))) && !(a.mouse && !a.coordinateClick && node instanceof HTMLInputElement && node.type === 'range') &&
        (loginAccess
          ? node.closest('a[download]')
          : node.closest('form,input,textarea,select,label,a[download]')))
    )
      throw Error('此处不允许坐标点击')
    const link = embedded ? null : node.closest('a')
    if (link && !supportedAnchor(link)) throw Error('不支持此链接')
    if (a.preview) return { x, y, width: 0, height: 0,
      drawingSurface: !!a.mouse && !embedded && !node.closest('button,a,[role=button],input,select,textarea,[onclick],[contenteditable=true]'),
      nativeSurface: /^application\/(?:x-)?pdf\b/i.test(document.contentType || '') ||
        (embedded && !(raw instanceof HTMLIFrameElement || raw instanceof HTMLFrameElement)) }
    throw Error('坐标点击须通过原生鼠标执行')
  }
  if (name === 'page_select' || name === 'browser_click' || name === 'browser_type' || name === 'browser_key') {
    const el = state.snapshot === a.snapshot ? (state.courses?.[a.element] as HTMLElement) : null
    if (!el?.isConnected || !visible(el)) throw Error('请重新获取页面结构')
    if (name === 'page_select')
      return { text: (el.closest<HTMLElement>('p,li,section,article,main') ?? el).innerText.slice(0, 12000) }
    if (a.option !== undefined && (!(el instanceof HTMLSelectElement) || a.canvas)) throw Error('option 仅适用于原生下拉框')
    if (el.matches(':disabled') || el.closest('[inert],[aria-disabled=true]')) throw Error('控件已禁用')
    const position = async () => {
      if (a.preview) await reveal(el)
      if (!visible(el) || !el.isConnected) throw Error('目标已变化，请重新获取快照')
      const rect = clipped(el)
      if (!rect.width || !rect.height) throw Error('目标被裁切，请展开或滚动容器后重试')
      return rect
    }
    const aim = async () => {
      const rect = await position()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      if (!hit(el, x, y)) throw Error('目标被遮挡，请先关闭遮挡层或展开菜单')
      if (a.preview) state.aim = { el, x, y }
      else if (state.aim?.el !== el || Math.abs(x - state.aim.x) > 2 || Math.abs(y - state.aim.y) > 2)
        throw Error('目标位置已改变，请重新获取快照')
      return rect
    }
    const field = el instanceof HTMLInputElement
    if (name === 'browser_click') {
      if(field && el.type==='password' && !loginAccess){
        if(a.loginGate)throw Error('LOGIN_PAGE_APPROVAL_REQUIRED')
        throw Error('请手动操作')
      }
      if (field && el.type==='file'&&!a.internalFilePicker) throw Error('请手动操作')
      if (el instanceof HTMLAnchorElement && !supportedAnchor(el))
        throw Error('不支持此链接')
      if (
        locked() &&
        !(
          !vaultLocked &&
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
      if (a.canvas || el instanceof HTMLCanvasElement) {
        if (!(el instanceof HTMLCanvasElement) || locked() || el.closest('form,label,a[download]'))
          throw Error('请指定普通画布')
        const point = a.canvas ?? { unit: 'percent', x: 50, y: 50 }
        await position()
        const rect = el.getBoundingClientRect()
        const ratio = (v: number, size: number) => {
          if (point.unit === 'percent' ? v > 100 : v >= size) throw Error('画布坐标超出范围')
          return point.unit === 'percent' ? v / 100 : v / size
        }
        const x = rect.x + Math.min(rect.width - 1, ratio(point.x, el.width) * rect.width)
        const y = rect.y + Math.min(rect.height - 1, ratio(point.y, el.height) * rect.height)
        if (!hit(el, x, y)) throw Error('画布目标不可见')
        if (a.preview) return { x, y, width: 0, height: 0 }
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true,
            clientX: x, clientY: y, pointerType: 'mouse', pointerId: 1, isPrimary: true,
            buttons: type.endsWith('down') ? 1 : 0, view: window }))
        }
        return { ok: true }
      }
      const rect = await aim()
      if (a.option !== undefined) {
        if (!(el instanceof HTMLSelectElement) || el.multiple || locked()) throw Error('请选择普通单选下拉框')
        const option = el.options[a.option]
        if (!option || option.matches(':disabled') || option.hidden) throw Error('选项不可用')
        if (a.preview) {
          const first = Math.max(0, a.option - 1)
          state.aim.option = option
          return { ...rect, choice: { selected: a.option - first,
            labels: Array.from(el.options).slice(first, a.option + 2).map(o => o.label.slice(0, 80)) } }
        }
        if (option !== state.aim.option) throw Error('选项已变化，请重新获取快照')
        el.focus({ preventScroll: true })
        el.selectedIndex = a.option
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      } else {
        if (el instanceof HTMLSelectElement && (el.multiple || el.size>1)) throw Error('请选择普通单选下拉框')
        if (a.preview) return field && el.type==='file' ? {...rect, filePicker:true} : rect
        if (el instanceof HTMLInputElement && el.type==='number') el.focus({preventScroll:true})
        el.click()
      }
    } else if (name === 'browser_key') {
      if (locked()) throw Error('登录页不支持按键')
      const rect = await aim()
      if (a.preview) return rect
      el.focus({ preventScroll: true })
      for (const type of ['keydown', 'keyup'])
        el.dispatchEvent(new KeyboardEvent(type, { key: a.key, bubbles: true }))
      if (a.key === 'Enter' && field && el.form) el.form.requestSubmit()
    } else {
      if (
        !(
          el instanceof HTMLTextAreaElement ||
          (field && ['text', 'search', 'url', 'tel', 'email', 'number', 'password'].includes(el.type))
        ) ||
        el.disabled ||
        el.readOnly ||
        el.autocomplete.includes('one-time-code')
      )
        throw Error('不支持的输入框')
      let sameOriginForm = true
      if (field && el.type === 'password' && el.form) {
        try {
          sameOriginForm = new URL(el.form.action || location.href).origin === origin
        } catch {
          sameOriginForm = false
        }
      }
      if (
        field &&
        el.type === 'password' &&
        (!a.confirmed || location.protocol !== 'https:' || !sameOriginForm)
      )
        throw Error('密码仅允许在已确认的 HTTPS 同源页面中填写')
      if (a.confirmed && !(field && el.type === 'password')) throw Error('输入框已改变')
      const rect = await aim()
      if (a.preview) return { ...rect, privateInput: locked() || el.autocomplete.includes('cc-') }
      if(field && el.type==='number'){
        const probe=el.cloneNode(false) as HTMLInputElement
        probe.value=a.text
        if((a.text!==''&&!probe.value)||!probe.validity.valid)throw Error('数值格式、范围或步长不符合要求')
        el.focus({preventScroll:true})
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,a.text)
      }else el.value = a.text
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      if(field&&el.type==='number'){
        await new Promise(done=>setTimeout(done,50))
        if(!el.isConnected||el.value!==a.text)throw Error('数值未保留，请重新检查输入框')
        return {ok:true,verified:true}
      }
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
  if (name === 'video_rect') {
    if (locked()) throw Error('登录页禁止定位视频')
    v.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const { x, y, width, height } = v.getBoundingClientRect()
    return { x, y, width, height }
  }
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
      if (locked()) throw Error('登录页禁止截屏')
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
