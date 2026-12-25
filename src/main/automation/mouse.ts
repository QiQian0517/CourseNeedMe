import type { MouseInputEvent, WebContents } from 'electron'
import type { Browser } from '../browser'
import { setTimeout as wait } from 'node:timers/promises'

import { humanizeMousePath, mapMouseCurve, pickMouseCurve } from './mouseCurve.ts'
import { samplePath } from './mousePath'

type Point = { x: number; y: number }
type Button = NonNullable<MouseInputEvent['button']>
type Echo = Point & { frameId?:number; type: string; wc: WebContents; until: number }

export class AiMouse {
  private echoes: Echo[] = []
  private held?: { wc: WebContents; button: Button; point: Point; count: number; scale: number; stroke: boolean }
  private timer?: ReturnType<typeof setTimeout>

  constructor(private browser: Browser) {
    browser.isAiMouse = (wc, event) => {
      const index = this.echoes.findIndex(e => e.wc === wc && (e.frameId===undefined||e.frameId===event.frameId) && e.type === event.type &&
        e.until >= Date.now() && Math.abs(e.x - event.x) <= 2 && Math.abs(e.y - event.y) <= 2)
      if (index < 0) return false
      this.echoes.splice(index, 1)
      return true
    }
  }

  private expect(wc: WebContents, type: string, point: Point, frame?:Point & {id:number}) {
    if(frame)point={x:point.x-frame.x,y:point.y-frame.y}
    const now = Date.now()
    this.echoes = this.echoes.filter(e => e.until >= now)
    this.echoes.push({wc, frameId:frame?.id,type, ...point, until: now + 500})
  }

  release(only?: WebContents, cancel = true) {
    const h = this.held
    if (!h || (only && only !== h.wc)) return
    this.held = undefined
    if (cancel) this.browser.aiPointer.action('AI', 0)
    clearTimeout(this.timer)
    if (h.wc.isDestroyed()) return
    // A captured stroke can draw a line all the way to an off-page release.
    const p = cancel && !h.stroke ? {x: -10, y: -10} : h.point
    if (h.button === 'right') this.expect(h.wc, 'contextmenu', p)
    this.browser.sendAiInput(h.wc, {type: 'mouseUp', button: h.button, clickCount: h.count, ...p})
  }

  async run(wc: WebContents, name: string, a: Record<string, any>, check: () => void,
    execute: (op: string, args: Record<string, any>) => Promise<any>) {
    try {
      return await this.perform(wc, name, a, check, execute)
    } catch (error) {
      this.release()
      throw error
    }
  }

  private async perform(wc: WebContents, name: string, a: Record<string, any>, check: () => void,
    execute: (op: string, args: Record<string, any>) => Promise<any>) {
    const tab = this.browser.activeTab!
    const win = this.browser.window!
    const bounds = tab.view.getBounds()
    const scale = tab.fit * wc.getZoomFactor()
    const size = await execute('browser_screenshot', {})
    if (!size) throw Error('登录页禁止鼠标操作')
    const validate = () => {
      check()
      const current = tab.view.getBounds()
      if (current.width !== bounds.width || current.height !== bounds.height || scale !== tab.fit * wc.getZoomFactor())
        throw Error('视口已变化')
    }
    const resolve = (x: number, y: number) => {
      const axis = (v: number, max: number) => {
        if (a.unit === 'percent' ? v > 100 : v >= max) throw Error('鼠标坐标超出视口')
        return a.unit === 'percent' ? Math.min(max - 1, Math.floor(v * max / 100)) : Math.floor(v)
      }
      return { x: axis(x, size.width), y: axis(y, size.height) }
    }
    // Chromium floors click.clientX/Y after conversion back to CSS pixels.
    // When zoomed in, choose the first device coordinate inside the requested CSS pixel.
    const deviceAxis = (v: number) => a.coordinateClick && scale > 1 ? Math.ceil(v * scale) : Math.round(v * scale)
    const device = (p: Point) => ({
      x: Math.min(bounds.width - 1, deviceAxis(p.x)),
      y: Math.min(bounds.height - 1, deviceAxis(p.y))
    })
    const safe = async (p: Point) => {
      validate()
      const hit = await execute('browser_click_point', {...p, preview: true, mouse: true})
      validate()
      return hit
    }
    const route = name === 'mouse_path'
      ? samplePath(a.points.map(([x,y]:number[])=>resolve(x,y)),a.curve,a.closed)
      : undefined
    if(route?.some(p=>p.x<0||p.y<0||p.x>=size.width||p.y>=size.height))throw Error('路径坐标超出视口')
    let drawRoute = route
    let routeTimes: number[] | undefined
    if (route && a.humanize !== false) {
      const curves = this.browser.mouseCurves()
      if (curves.length) {
        const shaped = humanizeMousePath(route, pickMouseCurve(curves)!, a.durationMs)
        drawRoute = shaped.map(({ x, y }) => ({ x, y }))
        routeTimes = shaped.map((p) => p.at)
      }
    }
    const point = drawRoute?.[0] ?? resolve(a.x, a.y)
    const end = drawRoute?.[drawRoute.length-1] ?? (name === 'mouse_drag' ? resolve(a.toX, a.toY) : point)
    if (this.held && (this.held.wc !== wc || this.held.scale !== scale ||
      !['mouse_up','mouse_move'].includes(name))) throw Error('请先释放鼠标')
    if (name === 'mouse_up' && !this.held) throw Error('鼠标未按下')
    if (name === 'mouse_wheel' && !a.deltaX && !a.deltaY) throw Error('请指定滚动距离')
    clearTimeout(this.timer)
    if (a.beforeStroke) {
      const points = drawRoute ?? [point,end]
      const xs = points.map(p=>p.x), ys = points.map(p=>p.y)
      const x = Math.max(0, Math.min(...xs)-16), y = Math.max(0,Math.min(...ys)-16)
      await a.beforeStroke({x,y,width:Math.min(size.width,Math.max(...xs)+17)-x,
        height:Math.min(size.height,Math.max(...ys)+17)-y})
      validate()
    }
    const pointer = this.browser.aiPointer
    const path:Point[]=[]
    if(a.record && (name==='mouse_drag'||route))path.push(point)
    const move = async (from: Point, to: Point, duration: number | undefined, allowCurve = true, linearDuration = 145) => {
      const held = this.held
      const curves = allowCurve && (duration === undefined || duration > 0) && (from.x !== to.x || from.y !== to.y)
        ? this.browser.mouseCurves() : []
      const curve = curves.length ? pickMouseCurve(curves) : undefined
      if (curve) {
        const { points } = mapMouseCurve(curve, from, to, duration)
        const started = Date.now()
        for (let i = 0; i < points.length; i++) {
          const due = started + points[i].at
          while (true) {
            const remaining = due - Date.now()
            if (remaining <= 0) break
            await wait(Math.min(40, remaining))
            validate()
            if (held !== this.held) throw Error('鼠标操作已取消')
          }
          const p = {
            x: Math.max(0, Math.min(size.width - 1, Math.round(points[i].x))),
            y: Math.max(0, Math.min(size.height - 1, Math.round(points[i].y)))
          }
          if (held || i === points.length - 1) await safe(p)
          validate()
          if (held !== this.held) throw Error('鼠标操作已取消')
          const physical = device(p)
          if (a.record && (name === 'mouse_move' || held || route && duration === 0)) path.push(p)
          if (held) {
            this.expect(wc, 'pointermove', p, a.spatialFrame)
            held.point = physical
          }
          this.browser.sendAiInput(wc, { type: 'mouseMove', ...physical, button: held?.button,
            modifiers: held ? [`${held.button}buttondown`] : [] })
          await pointer.show(win, bounds, { ...p, width: 0, height: 0 }, scale, false, false, false, true)
        }
        return
      }
      const total = duration ?? linearDuration
      const start = Date.now()
      do {
        const fraction = total ? Math.min(1, (Date.now() - start) / total) : 1
        const p = { x: Math.round(from.x + (to.x - from.x) * fraction),
          y: Math.round(from.y + (to.y - from.y) * fraction) }
        if (held || fraction === 1) await safe(p)
        validate()
        if (held !== this.held) throw Error('鼠标操作已取消')
        const physical = device(p)
        if(a.record && (name==='mouse_move'||held||route&&duration===0))path.push(p)
        if (held) {
          this.expect(wc, 'pointermove', p,a.spatialFrame)
          held.point = physical
        }
        this.browser.sendAiInput(wc, {type: 'mouseMove', ...physical, button: held?.button,
          modifiers: held ? [`${held.button}buttondown`] : []})
        await pointer.show(win, bounds, {...p, width: 0, height: 0}, scale, false, false, false, true)
        if (fraction === 1) break
        await wait(16)
      } while (true)
    }
    const side = (button: Button) => button === 'left' ? '左' : button === 'right' ? '右' : '中'
    const down = async (count: number) => {
      const hit = await safe(point)
      const button: Button = a.button
      const label = name === 'mouse_down' ? (button === 'middle' ? '按下滚轮' : side(button) + '键按下')
        : route ? '绘制路径' : name === 'mouse_drag' ? side(button) + '键拖动'
        : button === 'middle' ? (a.count === 2 ? '滚轮双击' : a.holdMs >= 350 ? '滚轮长按' : '按下滚轮')
        : side(button) + (a.count === 2 ? '双击' : a.holdMs >= 350 ? '长按' : '击')
      pointer.action(label, name === 'mouse_down' ? 0 : (a.durationMs ?? a.holdMs ?? 500) + 700)
      this.held = { wc, button, point: device(point), count, scale, stroke: !!hit?.drawingSurface }
      this.expect(wc, 'pointerdown', point,a.spatialFrame)
      if (button === 'right') this.expect(wc, 'contextmenu', device(point))
      this.browser.sendAiInput(wc, { type: 'mouseDown', ...device(point), button, clickCount: count,
        modifiers: [`${button}buttondown`] })
      void pointer.show(win, bounds, {...point, width: 0, height: 0}, scale, false).catch(() => {})
    }
    await safe(point)
    const current = this.held
      ? {x: Math.round(this.held.point.x / scale), y: Math.round(this.held.point.y / scale)}
      : pointer.coordinates(size.width, size.height) ?? point
    const settled = name !== 'mouse_move' &&
      Math.abs(current.x - point.x) <= 1 && Math.abs(current.y - point.y) <= 1
    if (this.held && name === 'mouse_move') pointer.action(side(this.held.button) + '键拖动', 0)
    if (!settled && (current.x !== point.x || current.y !== point.y)) {
      const distance = Math.hypot(current.x - point.x, current.y - point.y) * scale
      const duration = a.guidedClick ? Math.min(680, 145 + distance * 0.4) : 145
      await move(current, point, name === 'mouse_move' ? a.durationMs : undefined, true,
        name === 'mouse_move' ? 200 : duration)
    }
    validate()
    if (route) {
      if(a.mode==='draw')await down(1)
      else pointer.action('沿路径移动',(a.durationMs ?? 800)+700)
      const times=[0]
      if (routeTimes) for(let i=1;i<routeTimes.length;i++)times.push(routeTimes[i])
      else for(let i=1;i<route.length;i++)times.push(times[i-1]+Math.hypot(route[i].x-route[i-1].x,route[i].y-route[i-1].y))
      const span=times[times.length-1]
      const started=Date.now()
      for(let i=1;i<drawRoute!.length;i++){
        const remaining=started+(span>0?a.durationMs*times[i]/span:0)-Date.now()
        if(remaining>0) {
          const deadline=Date.now()+remaining
          while(Date.now()<deadline){
            await wait(Math.min(40,deadline-Date.now()))
            validate()
          }
        }
        validate()
        if(a.mode==='draw'&&!this.held)throw Error('鼠标操作已取消')
        await move(drawRoute![i-1],drawRoute![i],0,false)
      }
      validate()
      if(a.mode==='draw')this.release(wc,false)
    } else if (name === 'mouse_wheel') {
      const direction = (a.deltaY ? (a.deltaY > 0 ? '下' : '上') : '') + (a.deltaX ? (a.deltaX > 0 ? '右' : '左') : '')
      pointer.action('向' + direction + '滚动')
      this.expect(wc, 'wheel', point,a.spatialFrame)
      this.browser.sendAiInput(wc, {type: 'mouseWheel', ...device(point), deltaX: -a.deltaX * scale,
        deltaY: -a.deltaY * scale, canScroll: true, hasPreciseScrollingDeltas: true})
      await wait(100)
    } else if (name === 'mouse_up') {
      pointer.action(side(this.held!.button) + '键松开')
      this.release(wc, false)
    }
    else if (name === 'mouse_down') await down(1)
    else if (name === 'mouse_drag') {
      await down(1)
      const humanize = a.humanize !== false
      await move(point, end, humanize ? a.durationMs : (a.durationMs ?? 450), humanize, 450)
      validate()
      this.release(wc, false)
    } else if (name === 'mouse_click') {
      const hit = await safe(point)
      if (hit?.nativeSurface) {
        const label = side(a.button) + (a.count === 2 ? '双击' : a.holdMs >= 350 ? '长按' : '击')
        pointer.action(label, (a.durationMs ?? a.holdMs ?? 500) + 700)
        await pointer.show(win, bounds, { ...point, width: 0, height: 0 }, scale, false).catch(() => {})
        for (let i = 1; i <= a.count; i++) {
          validate()
          await this.browser.realClick(wc, device(point), { button: a.button, count: 1, holdMs: a.holdMs })
          validate()
          if (i < a.count) await wait(55)
        }
      } else {
        for (let i = 1; i <= a.count; i++) {
          await down(i)
          await wait(a.holdMs)
          validate()
          this.release(wc, false)
          if (i < a.count) await wait(55)
        }
      }
    }
    if (this.held) this.timer = setTimeout(() => this.release(), 10000)
    return {ok: true, ...end, ...(route?{samples:route.length,mode:a.mode,curve:a.curve}:{}), pressed: this.held?.button ?? null, path:a.record?path:undefined}
  }
}
