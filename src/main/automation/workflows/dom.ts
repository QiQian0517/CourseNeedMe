// Serialized in the same isolated world as pageCommand. No main-world hooks.
export function domWatch(run: string, op: string, args: any, loginAccess = false, loginGate = false) {
  const scope = globalThis as any
  const state = scope.cnmLearning
  if (op === 'dispose') {
    if (state?.run === run) {
      state.close()
      delete scope.cnmLearning
    }
    return
  }
  const now = () => performance.now()
  const polling = op === 'poll' || op === 'mark'
  const roots: (Document | ShadowRoot)[] = polling && state?.roots ? state.roots : [document]
  if (!polling)
    for (const root of roots) for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot)
  const unsafe = () =>
    scope.vaultProtected || roots.some((r) => r.querySelector('input[type=password],[autocomplete=one-time-code]'))
  if (!loginAccess && unsafe()) {
    if (loginGate) throw Error('LOGIN_PAGE_APPROVAL_REQUIRED')
    throw Error('登录页已保护')
  }
  const find = (s: string) => roots.map((root) => root.querySelector(s)).find(Boolean)
  if (op === 'locate') return args.map((w: any) => ({ id: w.id, found: !!find(w.target.selector) }))
  if (op === 'rect') {
    const target = find(args)
    if (!target) throw Error('TARGET_LOST')
    const r = target.getBoundingClientRect()
    let x = Math.max(0, r.x),
      y = Math.max(0, r.y),
      right = Math.min(innerWidth, r.right),
      bottom = Math.min(innerHeight, r.bottom)
    const parent = (el: Element) => el.parentElement ?? (el.getRootNode() as ShadowRoot).host
    for (let p = parent(target); p; p = parent(p)) {
      const rect = p.getBoundingClientRect(),
        style = getComputedStyle(p)
      if (style.overflowX !== 'visible') {
        x = Math.max(x, rect.x)
        right = Math.min(right, rect.right)
      }
      if (style.overflowY !== 'visible') {
        y = Math.max(y, rect.y)
        bottom = Math.min(bottom, rect.bottom)
      }
    }
    if (right <= x || bottom <= y || getComputedStyle(target).visibility === 'hidden') throw Error('TARGET_LOST')
    return { x, y, width: right - x, height: bottom - y }
  }
  if (op === 'poll' || op === 'mark') {
    if (state?.run !== run || state.blocked) throw Error('页面监听已失效')
    if (op === 'mark') state.marks.add(args)
    const entries = state.entries.splice(0),
      dropped = state.dropped
    state.dropped = 0
    return { now: now(), entries, dropped }
  }
  if (op !== 'install') throw Error('无效操作')
  state?.close()
  const cleanup: (() => void)[] = []
  const marks = new Set<string>()
  const entries: any[] = []
  const watch = (scope.cnmLearning = {
    run,
    roots,
    entries,
    marks,
    dropped: 0,
    blocked: false,
    close: () => {
      for (const f of cleanup) f()
      entries.length = 0
    },
  })
  const protect = new MutationObserver((records) => {
    if (loginAccess) return
    if (
      unsafe() ||
      records.some((r) =>
        Array.from(r.addedNodes).some(
          (n) => n instanceof Element && (n.matches('input[type=password]') || n.querySelector('input[type=password]')),
        ),
      )
    ) {
      watch.blocked = true
      watch.close()
    }
  })
  cleanup.push(() => protect.disconnect())
  for (const root of roots)
    protect.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['type', 'autocomplete'],
    })
  try {
    for (const w of args) {
      const selector = w.target.selector
      const initial = find(selector)
      const cond = w.condition ?? {}
      let previous = false,
        last = '',
        fired = false,
        priorText = ''
      const publish = (
        el: Element | null | undefined,
        kind: string,
        force = false,
        override?: string,
        trusted?: boolean,
      ) => {
        if (
          watch.blocked ||
          (fired && w.once) ||
          el?.closest('input,textarea,select,[contenteditable],script,style,noscript')
        )
          return
        const content = () => {
          if (!el) return ''
          if (!el.querySelector('script,style,noscript,input,textarea,select,[contenteditable]'))
            return el.textContent ?? ''
          const iter = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          let out = '',
            n: Node | null,
            count = 0
          while ((n = iter.nextNode()) && out.length < 2048 && count++ < 1024) {
            if (!n.parentElement?.closest('script,style,noscript,input,textarea,select,[contenteditable]'))
              out += n.textContent ?? ''
          }
          return out
        }
        const text = (override ?? content()).trim().slice(0, 2048)
        const b = el?.getBoundingClientRect()
        const visible = !!(
          b &&
          b.width &&
          b.height &&
          b.right > 0 &&
          b.bottom > 0 &&
          b.x < innerWidth &&
          b.y < innerHeight &&
          getComputedStyle(el!).visibility !== 'hidden'
        )
        const attr =
          cond.attribute && /^(?:class|title|role|aria-[\w-]+|disabled|hidden|open)$/.test(cond.attribute)
            ? el?.getAttribute(cond.attribute)
            : undefined
        const rows = el?.querySelectorAll('tr').length ?? 0
        const t = el instanceof HTMLMediaElement ? el.currentTime : undefined
        const pass =
          (cond.exists ?? true) === !!el &&
          (!cond.textContainsAny || cond.textContainsAny.some((q: string) => text.includes(q))) &&
          (!cond.text || text.includes(cond.text)) &&
          (cond.visible === undefined || visible === cond.visible) &&
          (cond.equals === undefined || attr === cond.equals) &&
          (cond.minRows === undefined || rows >= cond.minRows) &&
          (cond.time === undefined || (t !== undefined && t >= cond.time))
        const rect = b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null
        const signature = JSON.stringify([pass, text, attr, rows, rect, visible, t])
        const send = pass && (force || (w.edge === 'enter' ? !previous : signature !== last))
        const oldText = priorText
        last = signature
        previous = pass
        priorText = text
        if (!send || (kind === 'initial' && !w.initial) || (w.since && !marks.has(w.since))) return
        if (entries.length >= 128) {
          entries.shift()
          watch.dropped++
        }
        entries.push({
          watch: w.id,
          kind,
          trusted,
          at: now(),
          text,
          oldText,
          rect,
          visible,
          rows,
          attr,
          time: t,
          exists: !!el,
        })
        fired = true
      }
      if (w.source === 'dom.event') {
        const seen = new WeakSet<Event>()
        const cb = (e: Event) => {
          if (seen.has(e)) return
          seen.add(e)
          const el = e.composedPath().find((v) => v instanceof Element && v.matches(selector)) as Element | undefined
          if (el) publish(el, e.type, true, undefined, e.isTrusted)
        }
        for (const root of roots) {
          root.addEventListener(w.event, cb, true)
          cleanup.push(() => root.removeEventListener(w.event, cb, true))
        }
      } else if (w.source === 'media') {
        const cb = () => publish(find(selector), 'media')
        const timer = setInterval(cb, 50)
        cleanup.push(() => clearInterval(timer))
        publish(initial, 'initial')
      } else if (w.source === 'dom.resize' || w.source === 'dom.visibility') {
        if (!initial) throw Error('目标不存在')
        const cb = () => publish(initial, 'layout')
        const obs = w.source === 'dom.resize' ? new ResizeObserver(cb) : new IntersectionObserver(cb)
        publish(initial, 'initial')
        obs.observe(initial)
        cleanup.push(() => obs.disconnect())
      } else {
        publish(initial, 'initial')
        const obs = new MutationObserver((records) => {
          if (watch.blocked) return
          for (const r of records.slice(0, 256)) {
            const parent = r.target instanceof Element ? r.target : r.target.parentElement
            if (parent?.closest(selector) && r.type === 'characterData' && r.oldValue)
              publish(parent.closest(selector)!, 'oldText', false, r.oldValue)
            for (const n of r.addedNodes) {
              if (n instanceof Element) {
                const match = n.matches(selector) ? n : n.querySelector(selector)
                if (match) publish(match, 'added')
              }
              if (n.nodeType === Node.TEXT_NODE && parent?.matches(selector) && n.textContent)
                publish(parent, 'addedText', false, n.textContent)
            }
          }
          publish(find(selector), 'mutation')
        })
        for (const root of roots)
          obs.observe(root, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
            characterDataOldValue: true,
          })
        cleanup.push(() => obs.disconnect())
      }
    }
    return now()
  } catch (e) {
    watch.close()
    throw e
  }
}
