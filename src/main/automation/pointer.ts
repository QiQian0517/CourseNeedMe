import { BrowserWindow, type Rectangle } from 'electron'
import { pickMouseCurve, type MouseCurve } from './mouseCurve'

// A separate click-through surface keeps the indicator out of page captures and the page DOM.
const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
body { margin:0; overflow:hidden; opacity:0; transition:opacity 160ms }
#pointer { position:absolute; top:0; left:0; filter:drop-shadow(0 2px 3px #10163555) }
b { position:absolute; left:16px; top:18px; background:#5744d8; border:1px solid white;
    border-radius:8px; padding:2px 6px; color:white; font:700 12px system-ui }
#ring { position:absolute; left:-18px; top:-18px; width:32px; height:32px; border-radius:50%;
    border:2px solid #7554ff; background:#6b5dff30; opacity:0 }
#typing-hint { opacity:0; transition:opacity 420ms ease 850ms; pointer-events:none }
#typing-hint.typing { opacity:1; transition:opacity 125ms ease }
#box { position:absolute; border-radius:8px; background:#795aff0d; box-shadow:0 0 9px #675aff55 }
#box::after, #watching.framed::after { content:''; position:absolute; inset:-2px; border-radius:inherit; padding:2px;
  background:linear-gradient(115deg,#287bff,#923bff);
  mask:linear-gradient(white 0 0) content-box,linear-gradient(white 0 0); mask-composite:exclude }
#keyboard { position:absolute; display:flex; align-items:center; gap:7px; box-sizing:border-box;
  width:max-content; max-width:min(352px,calc(100vw - 16px)); max-height:calc(100vh - 16px); overflow:hidden;
  padding:6px 10px; color:white; background:linear-gradient(120deg,#285ee1,#7136cd); border:1px solid #ffffffab;
  border-radius:10px; box-shadow:0 3px 10px #10163533; font:600 13px/18px system-ui;

  transform:translateY(-5px) scale(.94); transition:transform 420ms ease 300ms }
#keyboard svg { flex:none }
#key-label { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:4; max-height:72px;
  min-width:0; white-space:pre-wrap; overflow-wrap:anywhere; overflow:hidden }
#pointer b { width:max-content; white-space:nowrap; transition:background 120ms }
#pointer b.active { background:#244fd4 }
.typing #keyboard { transform:none; transition:transform 125ms ease }
#watching { position:absolute; opacity:0; pointer-events:none; border-radius:9px;
  transition:opacity 380ms ease 480ms }
#watching.active { opacity:1; transition:opacity 130ms ease }
#watching.framed { box-shadow:0 0 12px #675aff66 }
#watching.framed::before { content:''; position:absolute; inset:-2px; border-radius:inherit;
  opacity:0; border:2px solid #8065ff; box-shadow:0 0 12px #527affaa }
#watching.active.framed::before { animation:watch-wave 1550ms ease-out infinite }
@keyframes watch-wave {
  0% { inset:-2px; opacity:0 }
  18% { opacity:.82 }
  100% { inset:-15px; border-radius:21px; opacity:0 }
}
#watching span { position:absolute; display:flex; align-items:center; gap:6px;
  padding:5px 10px; border-radius:10px; border:1px solid #ffffffbf; white-space:nowrap;
  color:white; font:600 13px system-ui; background:linear-gradient(115deg,#287bff,#813df7);
  box-shadow:0 2px 8px #16184144 }
#choices { position:absolute; padding:4px; border:1px solid #8773ff; border-radius:9px;
  color:#27243b; background:white; font:14px/30px system-ui; box-shadow:0 4px 16px #21195140;
  opacity:0; transition:opacity 140ms; pointer-events:none }
#choices div { padding:0 10px; border-radius:5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
#choices .chosen { background:linear-gradient(110deg,#287bff,#813df7); color:white }
#display-preview { opacity:0; transition:opacity 120ms; pointer-events:none }
#display-preview.open { opacity:1 }
#display-preview section { position:absolute; box-sizing:border-box; width:178px; padding:5px;
  border:1px solid #8271e85c; border-radius:11px; background:#fcfcff; color:#202136;
  font:13px/30px system-ui; box-shadow:0 5px 18px #16184133; transform-origin:top right;
  animation:unfold 150ms ease-out }
@keyframes unfold { from { opacity:0; transform:translateY(-5px) scale(.96) } }
#display-preview div { padding:0 10px; border-radius:6px; white-space:nowrap }
#display-preview .muted { color:#777991; font-size:12px }
#display-preview .branch::after { content:'›'; float:right; font-size:18px }
#display-preview .selected { background:linear-gradient(110deg,#287bff,#813df7); color:white }
</style>
<svg id="trail" aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none"></svg>
<div id="display-preview"></div>
<div id="choices"></div>
<div id="watching"><span>
<svg width="20" height="16" viewBox="0 0 20 16">
  <rect x="1" y="1" width="18" height="14" rx="4" fill="none" stroke="white" stroke-width="1.6"/>
  <path d="M8 4.5L14 8L8 11.5Z" fill="white"/>
</svg>正在看视频</span></div>
<div id="typing-hint"><div id="box"></div>
<div id="keyboard"><svg width="30" height="21" viewBox="0 0 44 30" aria-hidden="true">
  <rect x="1" y="1" width="42" height="28" rx="7" fill="url(#g)" stroke="white" stroke-width="2"/>
  <path stroke="white" stroke-width="3" stroke-linecap="round"
    d="M8 9h1m5 0h1m5 0h1m5 0h1m5 0h1 M10 15h1m5 0h1m5 0h1m5 0h1m5 0h1 M14 21h16"/>
</svg><span id="key-label"></span></div>
</div><div id="pointer"><div id="ring"></div>
<svg width="25" height="30" viewBox="0 0 25 30"><defs><linearGradient id="g" x2="1" y2="1">
<stop stop-color="#287bff"/><stop offset="1" stop-color="#923bff"/></linearGradient></defs>
<path d="M1 1L23 15L14 17L19 26L14 29L9 19L3 26Z" stroke="white" stroke-width="2" stroke-linejoin="round" fill="url(#g)"/></svg><b>AI</b></div>`

// Runs only in the trusted pointer overlay. Sample its rendered transform so
// toolbar animations and streamed page movements follow the same path.
function installTrail(seconds: number) {
  const root = document.getElementById('trail')!
  const pointer = document.getElementById('pointer')!
  const state = window as Window & { stopTrail?: () => void }
  state.stopTrail?.()
  if (!seconds) return
  let previous: {x:number;y:number} | undefined
  let frame = 0
  let segment: SVGPathElement | undefined
  let started = 0
  function sample(now: number) {
    frame = 0
    if (!pointer.style.transform) return
    const {x,y} = pointer.getBoundingClientRect()
    if (previous && (x !== previous.x || y !== previous.y)) {
      // Batch short stretches together. Chromium fades and expires idle paths.
      if (!segment || now - started >= 100) {
        started = now
        const path = document.createElementNS('http://www.w3.org/2000/svg','path')
        path.setAttribute('d','M'+previous.x+' '+previous.y)
        path.setAttribute('fill','none')
        path.setAttribute('stroke','#7254ff')
        path.setAttribute('stroke-width','3')
        path.setAttribute('stroke-linejoin','round')
        path.setAttribute('stroke-linecap','round')
        root.append(path)
        path.animate([{opacity:0.9},{opacity:0}],{duration:seconds*1000,fill:'forwards'}).onfinish=()=>path.remove()
        segment = path
      }
      segment.setAttribute('d',segment.getAttribute('d')+' L'+x+' '+y)
    }
    previous = {x,y}
    if (pointer.getAnimations().length) schedule()
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(sample)
  }
  function clear() {
    cancelAnimationFrame(frame)
    frame = 0
    previous = segment = undefined
    for (const animation of root.getAnimations({subtree:true})) animation.cancel()
    root.replaceChildren()
  }
  const observer = new MutationObserver(schedule)
  observer.observe(pointer,{attributes:true,attributeFilter:['style']})
  window.addEventListener('resize',clear)
  state.stopTrail = () => {
    observer.disconnect()
    window.removeEventListener('resize',clear)
    clear()
    delete state.stopTrail
  }
  schedule()
}

function paint(x: number, y: number, width: number, height: number, typing: boolean, replay: boolean, toolbar: boolean,
  curve?: { distance: number; duration: number; points: number[][] } | null) {
  const pointer = document.getElementById('pointer')!
  const box = document.getElementById('box')!
  const ring = document.getElementById('ring')!
  const keyboard = document.getElementById('keyboard')!
  const hint = document.getElementById('typing-hint')!
  for (const el of [ring, pointer]) el.getAnimations().forEach(animation => animation.cancel())
  if (typing) {
    document.getElementById('key-label')!.textContent = '输入'
    keyboard.style.left = Math.max(8, Math.min(innerWidth - keyboard.offsetWidth - 8, x - keyboard.offsetWidth / 2)) + 'px'
    const above = y - height / 2 - keyboard.offsetHeight - 8
    keyboard.style.top = Math.max(8, Math.min(innerHeight - keyboard.offsetHeight - 8,
      above >= 8 ? above : y + height / 2 + 8)) + 'px'
    Object.assign(box.style, { display: 'block', left: x - width / 2 + 'px', top: y - height / 2 + 'px',
      width: width + 'px', height: height + 'px', borderRadius: toolbar ? '18px' : '8px' })
    hint.classList.add('typing')
  }
  const at = (a: number, b: number) => 'translate(' + a + 'px,' + b + 'px)'
  const fallbackX = Math.max(0, x - 65), fallbackY = Math.max(0, y - 36)
  const current = pointer.style.transform ? pointer.getBoundingClientRect() : { left: fallbackX, top: fallbackY }
  const from = pointer.style.transform || at(fallbackX, fallbackY)
  pointer.style.transform = at(x, y)
  const arrow = pointer.querySelector('svg')!
  arrow.style.transformOrigin = '0 0'
  arrow.style.scale = (x > innerWidth - 48 ? '-1' : '1') + ' ' + (y > innerHeight - 40 ? '-1' : '1')
  const badge = pointer.querySelector('b')!
  badge.style.left = Math.max(4 - x, Math.min(innerWidth - x - badge.offsetWidth - 4,
    x + badge.offsetWidth + 20 > innerWidth ? -badge.offsetWidth - 6 : 16)) + 'px'
  badge.style.top = y > innerHeight - 40 ? '-36px' : '18px'
  let animated = 0
  const canAnimate = !replay || toolbar
  const dx = x - current.left, dy = y - current.top
  const distance = Math.hypot(dx, dy)
  if (canAnimate && curve && distance > 0) {
    const duration = curve.duration * distance / curve.distance
    const frames = curve.points.map(([t, nx, ny]) => ({
      offset: Math.min(1, Math.max(0, t / curve.duration)),
      transform: at(current.left + nx * dx - ny * dy, current.top + nx * dy + ny * dx)
    }))
    pointer.animate(frames, { duration, easing: 'linear' })
    animated = duration
  } else if (canAnimate) {
    pointer.animate([{ transform: from }, { transform: pointer.style.transform }], { duration: 190, easing: 'ease-out' })
    animated = 190
  }
  document.body.style.opacity = '1'
  if ((!typing || toolbar) && !replay) ring.animate([{ transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 }],
    { duration: 480, delay: 190, easing: 'ease-out' })
  return animated
}

// Runs in an isolated world in the trusted application shell, never in the captured site.
export async function annotatePointer(png: string, p: { x: number; y: number; xPercent: number; yPercent: number },
  width: number, height: number) {
  const image = new Image()
  image.src = png
  await image.decode()
  const canvas = document.createElement('canvas')
  const w = canvas.width = image.naturalWidth
  const h = canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(image, 0, 0)
  const x = p.x * w / width, y = p.y * h / height
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(x > w - 25 ? -1 : 1, y > h - 30 ? -1 : 1)
  const arrow = new Path2D('M0 0L22 14L13 16L18 25L13 28L8 18L2 25Z')
  ctx.strokeStyle = 'white'
  ctx.lineWidth = 3
  ctx.lineJoin = 'round'
  ctx.stroke(arrow)
  ctx.fillStyle = '#563ce9'
  ctx.fill(arrow)
  ctx.restore()
  const label = 'AI  ' + p.x + ', ' + p.y + ' px   ' + p.xPercent + '%, ' + p.yPercent + '%'
  ctx.font = 'bold 14px sans-serif'
  const size = Math.min(w, ctx.measureText(label).width + 18)
  const left = Math.max(0, Math.min(w - size, x - 8))
  const top = y > 40 ? y - 38 : Math.min(h - 26, y + 34)
  ctx.fillStyle = '#282052'
  ctx.fillRect(left, top, size, 26)
  ctx.fillStyle = 'white'
  ctx.fillText(label, left + 8, top + 18, Math.max(1, size - 16))
  return canvas.toDataURL('image/jpeg', 0.88).split(',')[1]
}

export class AiPointer {
  private layer?: BrowserWindow
  private ready?: Promise<void>
  private workspace?: { width: number; height: number }
  curves: () => readonly MouseCurve[] = () => []

  // Use the native overlay bounds to clip every effect, including menus and shadows.
  setWorkspace(parent: BrowserWindow, slot: Rectangle) {
    this.workspace = { width: Math.max(1, Math.floor(slot.x + slot.width)),
      height: Math.max(1, Math.floor(slot.y + slot.height)) }
    if (this.layer && !this.layer.isDestroyed()) this.layer.setBounds(this.overlayBounds(parent))
  }

  private overlayBounds(parent: BrowserWindow) {
    const bounds = parent.getContentBounds()
    if (this.workspace) {
      bounds.width = Math.min(bounds.width, this.workspace.width)
      bounds.height = Math.min(bounds.height, this.workspace.height)
    }
    return bounds
  }

  private paused = false

  pause() {
    this.action('AI', 0)
    this.paused = true
    this.inToolbar = false
    this.hide()
    this.finishVideo(true)
    this.finishTyping()
    if (this.layer && !this.layer.isDestroyed()) {
      void this.layer.webContents.executeJavaScript("document.getElementById('display-preview').classList.remove('open')").catch(() => {})
    }
  }

  private position?: { x: number; y: number }

  start() {
    this.paused = false
    this.position ??= { x: 0.5, y: 0.5 }
  }

  coordinates(width: number, height: number) {
    const point = this.position
    if (!point || this.paused) return null
    const x = Math.min(width - 1, Math.round(point.x * width))
    const y = Math.min(height - 1, Math.round(point.y * height))
    return { x, y, xPercent: +(100 * x / width).toFixed(3), yPercent: +(100 * y / height).toFixed(3) }
  }

  restore(parent: BrowserWindow, bounds: Rectangle, glide = false) {
    if (this.inToolbar) return
    const pos = this.position
    if (!pos) return this.hide()
    const rect = { x: pos.x * bounds.width, y: pos.y * bounds.height, width: 0, height: 0 }
    void this.show(parent, bounds, rect, 1, false, true, glide).catch(() => this.hide())
  }
  private generation = 0
  private inToolbar = false

  async toolbar(parent: BrowserWindow, target: number | 'new' | 'address' | 'viewport' | 'history' |
    { history: number; row?: number; close?: boolean }) {
    const selector = typeof target === 'number' ? '[data-tab-id="' + target + '"]' :
      typeof target === 'object' ? (target.close ? '[data-tab-id="' + target.history + '"] .tab-close' :
        '[data-history-id="' + target.history + '"] ' + (target.row ?
          '[data-visit-id="' + target.row + '"] .open' : 'input[type=search]')) :
      target === 'history' ? '.open-history' : target === 'new' ? '.new-tab:not(.private-tab)' :
      target === 'viewport' ? '.viewport-menu' : '.omnibox'
    const rect = await parent.webContents.executeJavaScriptInIsolatedWorld(4272, [{
      code: `(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return null
        if (el.matches('.tab-close')) {
          const tab = el.closest('.tab')
          tab.classList.add('ai-closing')
          setTimeout(() => tab.classList.remove('ai-closing'), 800)
        }
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        const { x, y, width, height } = el.getBoundingClientRect()
        return { x, y, width, height }
      })()`
    }])
    if (!rect?.width || !this.position || this.paused) return
    this.setShape('pointer')
    this.inToolbar = true
    await this.show(parent, { x: 0, y: 0, width: 0, height: 0 }, rect,
      parent.webContents.getZoomFactor(), target === 'address' ||
        (typeof target === 'object' && !target.row && !target.close), false, true)
    this.action('左击')
    await new Promise(resolve => setTimeout(resolve, 145))
    return rect
  }

  // Only the transparent overlay is animated. Native menu callbacks are never invoked here.
  async viewportMenu(parent: BrowserWindow, labels: string[],
    steps: { row: number; value?: string; options?: string[] }[]) {
    const button = await this.toolbar(parent, 'viewport')
    const win = this.layer
    if (!button || !win || win.isDestroyed()) return
    const scale = parent.webContents.getZoomFactor()
    const { width, height } = this.overlayBounds(parent)
    const panelWidth = Math.min(178, Math.floor((width - 16) / 2))
    const x = Math.max(4, Math.min(width - panelWidth - 5, (button.x + button.width) * scale - panelWidth))
    const y = Math.max(4, Math.min(height - 200, (button.y + button.height) * scale + 5))
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const script = (body: string) => win.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('display-preview')
      ${body}
    })()`)
    const panel = async (items: string[], left: number, top: number, main: boolean) => {
      await script(`
        if (${main}) { root.replaceChildren(); root.classList.add('open') }
        const panel = document.createElement('section')
        panel.style.width = '${panelWidth}px'
        panel.style.left = '${left}px'
        panel.style.top = '${top}px'
        const labels = ${JSON.stringify(items)}
        labels.forEach((label, index) => {
          const row = document.createElement('div')
          row.textContent = label
          if (${main}) row.className = index === 1 ? 'muted' : [0,3,4].includes(index) ? 'branch' : ''
          panel.append(row)
        })
        root.append(panel)
      `)
      await wait(155)
    }
    const point = async (left: number, top: number, row: number, branch: boolean) => {
      await this.show(parent, { x: 0, y: 0, width, height },
        { x: left + 112, y: top + 21 + row * 30, width: 0, height: 0 }, 1, false, branch, true)
      await script(`root.lastElementChild.children[${row}].classList.add('selected')`)
      await wait(170)
    }
    try {
      await panel(labels, x, y, true)
      for (const step of steps) {
        if (win.isDestroyed() || !this.inToolbar) return
        await script("root.firstElementChild.querySelector('.selected')?.classList.remove('selected'); if(root.children.length > 1) root.lastElementChild.remove()")
        await point(x, y, step.row, !!step.options)
        if (!step.options || !step.value) continue
        const index = step.options.indexOf(step.value)
        const options = index < 0 ? ['自定义 · ' + step.value] :
          step.options.slice(Math.max(0, index - 3), index + 4)
        const left = x >= panelWidth + 8 ? x - panelWidth - 4 : Math.min(width - panelWidth - 4, x + panelWidth + 4)
        const top = Math.max(4, Math.min(height - options.length * 30 - 18, y + step.row * 30))
        await panel(options, left, top, false)
        await point(left, top, Math.max(0, options.indexOf(step.value)), false)
      }
    } finally {
      if (!win.isDestroyed()) await script("root.classList.remove('open')")
    }
  }

  leaveToolbar() {
    this.inToolbar = false
    this.finishTyping()
  }

  private trailSeconds = 0
  private trailInstalled = false
  setTrail(seconds: number) {
    if (seconds === this.trailSeconds) return
    this.trailSeconds = seconds
    if (this.layer?.isVisible()) void this.syncTrail(this.layer).catch(() => {})
  }

  private async syncTrail(win: BrowserWindow) {
    await this.ready
    if (win.isDestroyed() || this.layer !== win) return
    this.trailInstalled = !!this.trailSeconds
    await win.webContents.executeJavaScript('(' + installTrail.toString() + ')(' + this.trailSeconds + ')')
  }

  hide() {
    if (this.trailInstalled && this.layer && !this.layer.isDestroyed()) {
      this.trailInstalled = false
      void this.layer.webContents.executeJavaScript('window.stopTrail?.()').catch(() => {})
    }
    this.generation++
    if (this.layer && !this.layer.isDestroyed()) this.layer.hide()
  }

  destroy() {
    clearTimeout(this.badgeTimer)
    this.inToolbar = false
    this.videoGeneration++
    this.position = undefined
    this.hide()
    if (this.layer && !this.layer.isDestroyed()) this.layer.destroy()
    this.layer = undefined
  }

  private videoGeneration = 0

  async watchVideo(bounds: Rectangle, scale: number, rect?: Rectangle, label = '正在看视频') {
    const win = this.layer
    const token = ++this.videoGeneration
    const finish = () => {
      if (this.videoGeneration === token) this.finishVideo()
    }
    if (this.paused || !win || win.isDestroyed()) return finish
    await this.ready
    if (this.videoGeneration !== token || win.isDestroyed()) return finish
    const left = rect ? Math.max(0, rect.x * scale) : 0
    const top = rect ? Math.max(0, rect.y * scale) : 0
    const width = rect ? Math.min(bounds.width, (rect.x + rect.width) * scale) - left : 0
    const height = rect ? Math.min(bounds.height, (rect.y + rect.height) * scale) - top : 0
    const framed = width >= 16 && height >= 16
    const style = { left: bounds.x + (framed ? left : 0) + 'px', top: bounds.y + (framed ? top : 0) + 'px',
      width: (framed ? width : bounds.width) + 'px', height: (framed ? height : 0) + 'px' }
    await win.webContents.executeJavaScript(`(() => {
      const el = document.getElementById('watching')
      Object.assign(el.style, ${JSON.stringify(style)})
      el.classList.toggle('framed', ${framed})
      const badge = el.querySelector('span')
      badge.lastChild.textContent = ${JSON.stringify(label)}
      badge.querySelector('svg').style.display = ${JSON.stringify(label==='正在看视频'?'':'none')}
      const frame = el.getBoundingClientRect()
      const w = badge.offsetWidth, h = badge.offsetHeight, gap = 10
      const clamp = (v, max) => Math.max(4, Math.min(v, max - 4))
      let x = clamp(frame.left + (frame.width - w) / 2, innerWidth - w)
      let y = frame.top - h - gap
      if (y < 4) {
        if (frame.bottom + gap + h <= innerHeight - 4) y = frame.bottom + gap
        else {
          x = frame.right + gap + w <= innerWidth - 4 ? frame.right + gap : frame.left - gap - w
          y = frame.top + (frame.height - h) / 2
          if (x < 4) badge.style.visibility = 'hidden'
        }
      }
      if (x >= 4) badge.style.visibility = 'visible'
      badge.style.left = clamp(x, innerWidth - w) - frame.left + 'px'
      badge.style.top = clamp(y, innerHeight - h) - frame.top + 'px'
      el.classList.add('active')
    })()`)
    return finish
  }

  finishVideo(immediate = false) {
    this.videoGeneration++
    const win = this.layer
    if (!win || win.isDestroyed()) return
    void win.webContents.executeJavaScript(`(() => {
      const el = document.getElementById('watching')
      el.classList.remove('active')
      if (${immediate}) el.getAnimations().forEach(a => a.finish())
    })()`).catch(() => {})
  }

  async previewChoice(bounds: Rectangle, rect: Rectangle, scale: number,
    choice: { selected: number; labels: string[] }) {
    const win = this.layer
    if (!win || win.isDestroyed()) return
    const generation = this.generation
    const width = Math.min(bounds.width - 18, Math.max(165, rect.width * scale))
    const height = 10 + choice.labels.length * 30
    const x = Math.max(4, Math.min(rect.x * scale, bounds.width - width - 14))
    const below = (rect.y + rect.height) * scale + 5
    const y = below + height <= bounds.height ? below : Math.max(0, rect.y * scale - height - 5)
    try {
      await win.webContents.executeJavaScript(`(() => {
        const panel = document.getElementById('choices')
        panel.replaceChildren()
        const options = ${JSON.stringify(choice.labels)}
        options.forEach((text, i) => {
          const row = document.createElement('div')
          row.textContent = text
          if (i === ${choice.selected}) row.className = 'chosen'
          panel.append(row)
        })
        Object.assign(panel.style, ${JSON.stringify({ width: width + 'px', left: bounds.x + x + 'px',
          top: bounds.y + y + 'px', opacity: '1' })})
      })()`)
      await new Promise(resolve => setTimeout(resolve, 200))
      if (this.generation !== generation) return
      await this.show(win.getParentWindow()!, bounds, {
        x: x + width / 2, y: y + 20 + choice.selected * 30, width: 0, height: 0
      }, 1, false)
      await new Promise(resolve => setTimeout(resolve, 220))
    } finally {
      if (!win.isDestroyed()) await win.webContents.executeJavaScript("document.getElementById('choices').style.opacity='0'")
    }
  }

  private badgeTimer?: ReturnType<typeof setTimeout>
  action(label: string, duration = 800) {
    clearTimeout(this.badgeTimer)
    const win = this.layer
    if (!win || win.isDestroyed() || this.paused) return
    void win.webContents.executeJavaScript(`(() => {
      const b = document.querySelector('#pointer b')
      const p = document.getElementById('pointer').getBoundingClientRect()
      b.textContent = ${JSON.stringify(label)}
      b.classList.toggle('active', b.textContent !== 'AI')
      b.style.left = Math.max(4 - p.x, Math.min(innerWidth - p.x - b.offsetWidth - 4,
        p.x + b.offsetWidth + 20 > innerWidth ? -b.offsetWidth - 6 : 16)) + 'px'
      b.animate([{opacity:.6,transform:'scale(.9)'},{opacity:1,transform:'scale(1)'}],{duration:130})
    })()`).catch(() => {})
    if (duration) this.badgeTimer = setTimeout(() => this.action('AI', 0), duration)
  }

  keyHint(text: string, rect?: Rectangle) {
    const win = this.layer
    if (!win || win.isDestroyed() || this.paused) return
    const chars = Array.from(text)
    const preview = chars.length > 100 ? chars.slice(0, 99).join('') + '…' : text
    void win.webContents.executeJavaScript(`(() => {
      const hint = document.getElementById('typing-hint')
      const key = document.getElementById('keyboard')
      const box = document.getElementById('box')
      const rect = ${JSON.stringify(rect ?? null)}
      const label = document.getElementById('key-label')
      label.textContent = ${JSON.stringify(preview)}
      box.style.display = rect ? 'block' : 'none'
      if (rect) Object.assign(box.style, {left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'})
      const layout = () => {
        const maxX = innerWidth - key.offsetWidth - 10, maxY = innerHeight - key.offsetHeight - 10
        const above = rect && rect.y - key.offsetHeight - 9
        const x = rect ? rect.x + rect.width/2 - key.offsetWidth/2 : maxX
        const y = rect ? (above >= 8 ? above : rect.y + rect.height + 9) : maxY
        key.style.left = Math.max(8,Math.min(maxX,x))+'px'
        key.style.top = Math.max(8,Math.min(maxY,y))+'px'
      }
      window.onresize = layout
      layout()
      hint.classList.add('typing')
    })()`).catch(() => {})
  }

  setShape(type: string) {
    const win = this.layer
    if (this.paused || this.inToolbar || !win || win.isDestroyed()) return
    const shapes: Record<string, string> = {
      pointer: 'M1 1L23 15L14 17L19 26L14 29L9 19L3 26Z',
      hand: 'M8 17V4Q8 0 12 4V12Q14 9 16 12Q18 10 20 13Q24 12 24 16L22 26H10L2 16Q2 12 8 17Z',
      ibeam: 'M5 2H20V6H15V23H20V27H5V23H10V6H5Z',
      horizontal: 'M1 14L9 6V11H16V6L24 14L16 22V17H9V22Z',
      vertical: 'M12 1L20 10H15V19H20L12 28L4 19H9V10H4Z',
      move: 'M12 1L17 8H14V12H18V9L24 14L18 19V16H14V20H17L12 27L7 20H10V16H6V19L0 14L6 9V12H10V8H7Z',
      crosshair: 'M10 2H14V12H24V16H14V26H10V16H1V12H10Z',
      grab: 'M4 17L2 10Q4 7 7 12V5Q9 2 11 5V3Q14 1 16 5Q20 2 21 8Q24 7 24 12L21 26H10Z'
    }
    if (type === 'text' || type === 'vertical-text') type = 'ibeam'
    if (type === 'grabbing') type = 'grab'
    if (['ew-resize','e-resize','w-resize','col-resize'].includes(type)) type = 'horizontal'
    if (['ns-resize','n-resize','s-resize','row-resize'].includes(type)) type = 'vertical'
    const kind = Object.hasOwn(shapes, type) ? type : 'pointer'
    const offset = kind === 'pointer' ? [0, 0] : kind === 'hand' ? [-10, -2] : [-12, -14]
    void win.webContents.executeJavaScript(`(() => {
      const svg = document.querySelector('#pointer svg')
      svg.querySelector('path').setAttribute('d', '${shapes[kind]}')
      svg.style.translate = '${offset[0]}px ${offset[1]}px'
      svg.dataset.shape = '${kind}'
    })()`).catch(() => {})
  }

  finishTyping() {
    const win = this.layer
    if (!win || win.isDestroyed()) return
    void win.webContents.executeJavaScript(`(() => {
      const hint = document.getElementById('typing-hint')
      hint.classList.remove('typing')
      setTimeout(() => {
        if (!hint.classList.contains('typing')) {
          document.getElementById('key-label').textContent = ''
          window.onresize = null
        }
      }, 1320)
    })()`)
      .catch(() => {})
  }

  async show(parent: BrowserWindow, bounds: Rectangle, rect: Rectangle, scale: number, typing: boolean, replay = false, toolbar = false, tracking = false) {
    if (!this.position || this.paused) return
    if (!replay && !toolbar) {
      const relative = (v: number, size: number) => Math.min(1, Math.max(0, v * scale / Math.max(1, size)))
      this.position = { x: relative(rect.x + rect.width / 2, bounds.width),
        y: relative(rect.y + rect.height / 2, bounds.height) }
    }
    if (!parent.isVisible() || parent.isMinimized()) return
    const generation = ++this.generation
    if (!this.layer || this.layer.isDestroyed()) {
      const win = new BrowserWindow({ parent, ...this.overlayBounds(parent), show: false, frame: false, transparent: true,
        focusable: false, skipTaskbar: true, hasShadow: false, resizable: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
      win.setIgnoreMouseEvents(true)
      this.layer = win
      this.ready = win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    }
    const win = this.layer
    await this.ready
    if (generation !== this.generation || win.isDestroyed() || parent.isDestroyed()) return
    if (this.trailSeconds && !this.trailInstalled) await this.syncTrail(win)
    if (generation !== this.generation || win.isDestroyed() || parent.isDestroyed()) return
    win.setBounds(this.overlayBounds(parent))
    win.showInactive()
    const values = [rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width, rect.height].map(n => n * scale)
    values[0] += bounds.x
    values[1] += bounds.y
    const pool = (!replay || toolbar) && !tracking ? this.curves() : []
    const curve = pool.length ? pickMouseCurve(pool) ?? null : null
    const animated = await win.webContents.executeJavaScript('(' + paint.toString() + ')(...' + JSON.stringify([...values, typing, replay || tracking, toolbar, curve]) + ')')
    if (!tracking) await new Promise(resolve => setTimeout(resolve, typeof animated === 'number' && animated > 0 ? animated : 190))
  }
}
