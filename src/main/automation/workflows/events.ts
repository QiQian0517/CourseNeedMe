import type { NativeImage } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { Evidence, measure, part } from './visual'
import { test, period, type Obj } from './logic'
export interface Host {
  check: () => void
  keepActive?: () => () => void
  dom: (op: string, args: any, frame?: number) => Promise<any>
  subscribe: (listener: (image: NativeImage) => void) => () => void
  repaint: () => void
  inspect: () => Promise<any>
  screenshot: () => Promise<{ image: NativeImage; viewport: any }>
  area: (b: Obj) => Promise<any>
  pending: () => number
  call: (name: string, args: Obj, deadline?: number) => Promise<any>
  release: () => void
  media: (cmd: string, args: Obj) => Promise<any>
}
// Anonymous watches with the same sampling geometry share a crop and bitmap.
// Explicit evidence buffers retain independent histories and names.
function visualPlan(d: Obj) {
  const buffers: Obj[] = [...(d.buffers ?? [])]
  const watches: Obj[] = (d.watch ?? []).map((w:Obj)=>({...w}))
  const groups = new Map<string,Obj[]>()
  const shared = new Map<string,string>()
  for(const w of watches) {
    if(w.source!=='color' && w.source!=='change') continue
    if(!w.buffer) {
      const source={region:w.region,canvasId:w.canvasId,target:w.target,preMs:0,fps:w.fps??12,exact:!!w.exact}
      const key=JSON.stringify(source)
      w.buffer=shared.get(key) ?? '@'+w.id
      if(!shared.has(key)) {
        shared.set(key,w.buffer)
        buffers.push({...source,id:w.buffer})
      }
    }
    const group=groups.get(w.buffer) ?? []
    group.push(w)
    groups.set(w.buffer,group)
  }
  return {buffers,watches,groups}
}

function sampleLimit(b:Obj) {
  const frames=Math.max(1,Math.ceil((b.preMs??500)*(b.fps??10)/1000)+1)
  const maxSide=Math.max(1,Math.floor(Math.sqrt((b.maxBytes??33554432)/4/frames)))
  return b.exact ? Infinity : Math.min(b.width??640,maxSide,1920)
}

function viewportCenter(center:{x:number,y:number}|null|undefined,region:Obj,width:number,height:number) {
  return center ? {x:region.x+center.x*region.width/width,y:region.y+center.y*region.height/height} : undefined
}

export async function locateVisual(d:Obj,host:Host) {
  const {buffers,watches,groups}=visualPlan(d)
  if(!groups.size)return []
  const sources=buffers.filter(b=>groups.has(b.id))
  const areas=await Promise.all(sources.map(b=>host.area(b)))
  const {image,viewport}=await host.screenshot()
  const rows=new Map<string,Obj>()
  let lastYield=performance.now()
  for(const [i,b] of sources.entries()){
    host.check()
    const piece=part(image,viewport,areas[i],sampleLimit(b))
    const {width,height}=piece.image.getSize()
    const pixels=piece.image.toBitmap({scaleFactor:1})
    if(pixels.length!==width*height*4) throw Error('画面采样尺寸异常')
    for(const w of groups.get(b.id)!){
      if(performance.now()-lastYield>10){
        await delay(0)
        host.check()
        lastYield=performance.now()
      }
      const m=measure(pixels,width,height,w)
      const threshold=w.threshold??0.05
      const matched=m.ratio==null||m.baseline ? null : w.below ? m.ratio<=threshold : m.ratio>=threshold
      rows.set(w.id,{id:w.id,source:w.source,region:piece.region,width,height,matched,
        ...(m.baseline?{baseline:true}:{pixels:m.pixels,total:m.total,ratio:m.ratio,
          viewportCenter:viewportCenter(m.center,piece.region,width,height)})})
    }
  }
  return watches.filter(w=>rows.has(w.id)).map(w=>rows.get(w.id)!)
}

export class Listeners {
  data = new Map<string, Obj>()
  frames = new Set<number>()
  offsets = new Map<number, number>()
  starts = new Map<string, number>()
  queues = new Map<string, Obj[]>()
  stats = { dropped: 0, missedTicks: 0, samples: 0, maxGapMs: 0, clockErrorMs: 0, regions: Object.create(null) as Obj }
  last = 0
  closed = false
  error?: Error
  private off?: () => void
  private incoming: { image: NativeImage; time: number }[] = []
  private dependents=new Map<string,Obj[]>()
  private groups: Map<string,Obj[]>
  private sizes=new Map<string,number>()
  private sampledBytes=0
  buffers: Obj[]
  watches: Obj[]
  constructor(
    d: Obj,
    private host: Host,
    private vars: Obj,
    private evidence: Evidence,
    private now: () => number,
    private accept: (watch: Obj, event: Obj) => void,
    private abort: (e: Error) => void,
  ) {
    const plan=visualPlan(d)
    this.buffers=plan.buffers
    this.watches=plan.watches
    this.groups=plan.groups
    for (const w of this.watches) {
      w.since ??= d.steps.find((s: Obj) => s.op === 'wait' && s.watch === w.id && s.since)?.since
      if (w.source.startsWith('dom.') || w.source === 'media') this.frames.add(w.frame ?? -1)
      for(const source of new Set<string>(w.watches??[])){
        const targets=this.dependents.get(source)??[]
        targets.push(w)
        this.dependents.set(source,targets)
      }
      this.queues.set(w.id, [])
      this.data.set(w.id, { fires: 0, last: -Infinity, previous: false, streak: 0, active: false })
    }
  }
  private state(id: string) {
    return this.data.get(id)!
  }
  private assert() {
    if (this.error) throw this.error
    if (this.closed) throw Error('INTERRUPTED')
    this.host.check()
  }
  private restoreThrottle?: () => void
  async arm() {
    this.assert()
    if(this.frames.size || this.buffers.length)this.restoreThrottle=this.host.keepActive?.()
    for (const frame of this.frames) {
      const start = this.now()
      const stamp = await this.host.dom(
        'install',
        this.watches.filter((w) => (w.frame ?? -1) === frame && (w.source.startsWith('dom.') || w.source === 'media')),
        frame,
      )
      const end = this.now()
      this.offsets.set(frame, (end + start) / 2 - stamp)
      this.stats.clockErrorMs = Math.max(this.stats.clockErrorMs, (end - start) / 2)
      this.assert()
    }
    for (const w of this.watches) this.state(w.id).next = this.now() + (w.delayMs ?? w.intervalMs ?? 0)
    await this.sample(true)
    this.assert()
    // Frame and tool callbacks deliver events directly. Only poll for time-based or DOM sources.
    if (this.frames.size || this.watches.some((w) => w.debounceMs || ['timer', 'absence', 'network'].includes(w.source)))
      void this.pump().catch((e) => this.fault(e))
    if (this.buffers.length) {
      if (this.watches.some((w) => w.source === 'color' || w.source === 'change')) {
        try {
          this.off = this.host.subscribe((image) => {
            if (this.closed) return
            if (this.incoming.length >= 3) {
              this.incoming.shift()
              this.stats.dropped++
            }
            this.incoming.push({ image, time: this.now() })
            this.wake?.()
          })
        } catch {
          this.off = undefined
        }
      }
      void this.camera().catch((e) => this.fault(e))
    }
    const warm = Math.max(0, ...this.buffers.map((b) => (b.warmup ? (b.preMs ?? 500) : 0)))
    if (warm) await delay(warm)
    this.assert()
  }
  private fault(e: Error) {
    if (!this.closed) {
      this.error = e
      this.abort(e)
    }
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.restoreThrottle?.()
    this.restoreThrottle=undefined
    try {
      this.off?.()
    } catch {
      /* view already closed */
    }
    this.wake?.()
    this.incoming = []
    for (const f of this.frames) void this.host.dom('dispose', {}, f).catch(() => {})
    this.data.clear()
    this.queues.clear()
  }
  private push(w: Obj, evt: Obj) {
    if (this.closed) return
    const state = this.state(w.id),
      t = evt.timeMs
    if (w.since && (!this.starts.has(w.since) || t < this.starts.get(w.since)! - this.stats.clockErrorMs)) return
    if (w.test && !test(w.test, { ...this.vars, event: evt })) return
    if (
      state.fires >= (w.once ? 1 : (w.maxFires ?? 100)) ||
      t - state.last < Math.max(w.cooldownMs ?? 0, w.throttleMs ?? 0)
    )
      return
    if (w.debounceMs && !evt.debounced) {
      state.pending = { ...evt, debounced: true }
      state.due = this.now() + w.debounceMs
      return
    }
    state.last = t
    state.fires++
    const e = { ...evt, watch: w.id, source: w.source, receivedMs: this.now(), occurrence: state.fires }
    state.latest = e
    const queue = this.queues.get(w.id)!
    if (queue.length >= 64) {
      queue.shift()
      this.stats.dropped++
    }
    queue.push(e)
    this.accept(w, e)
    for (const group of this.dependents.get(w.id)??[]) {
      const gs = this.state(group.id)
      if (group.source === 'absence') {
        gs.next = t + (group.windowMs ?? 500)
        continue
      }
      const events = group.watches.map((k: string) => this.state(k).latest)
      if (
        group.source !== 'any' &&
        (events.some((x: Obj) => !x || x.timeMs <= gs.last || t - x.timeMs > (group.windowMs ?? 1000)) ||
          (group.source === 'sequence' && events.some((x: Obj, i: number) => i && x.timeMs < events[i - 1].timeMs)))
      )
        continue
      this.push(group, {
        timeMs: t,
        children: events.filter(Boolean).map((x: Obj) => ({ watch: x.watch, timeMs: x.timeMs })),
      })
    }
  }
  tool(name: string, phase: string, source: string, elapsed: number, actionId?: string) {
    if (this.closed) return
    try {
      for (const w of this.watches)
        if (
          w.source === 'tool' &&
          (!w.tool || w.tool === name) &&
          (!w.phase || w.phase === phase) &&
          (source === 'external' || (w.includeSelf && w.actionId === actionId)) &&
          elapsed >= (w.minMs ?? 0)
        )
          this.push(w, { timeMs: this.now(), tool: name, phase, origin: source, elapsed, actionId })
    } catch (e) {
      this.fault(e as Error)
    }
  }
  async mark(id: string) {
    this.starts.set(id, this.now())
    for (const w of this.watches)
      if (w.since === id && w.source === 'timer') this.state(w.id).next = this.now() + (w.delayMs ?? w.intervalMs)
    if (this.watches.some((w) => w.since === id)) await this.poll(id)
  }
  private async poll(mark?: string) {
    for (const f of this.frames) {
      const r = await this.host.dom(mark ? 'mark' : 'poll', mark ?? null, f)
      this.assert()
      this.stats.dropped += r.dropped
      for (const e of r.entries) {
        const w = this.watches.find((w) => w.id === e.watch)
        if (w) this.push(w, { ...e, timeMs: e.at + this.offsets.get(f)! })
      }
    }
  }
  private async pump() {
    while (!this.closed) {
      this.assert()
      await this.poll()
      if (this.closed) return
      for (const w of this.watches) {
        const s = this.state(w.id),
          now = this.now()
        if (s.pending && now >= s.due) {
          this.push(w, s.pending)
          s.pending = null
        }
        if (w.since && !this.starts.has(w.since)) continue
        if (w.source === 'network') {
          if (this.host.pending() > 0) {
            s.idle = null
            s.sent = false
            continue
          }
          s.idle ??= now
          if (now - s.idle >= (w.stableMs ?? 200) && !s.sent) {
            this.push(w, { timeMs: now, pending: 0 })
            s.sent = true
          }
        }
        if (w.source === 'absence' && !s.initialized) {
          s.next = now + (w.windowMs ?? 500)
          s.initialized = true
        }
        if ((w.source === 'timer' || w.source === 'absence') && now >= s.next) {
          const missed = w.intervalMs ? Math.floor((now - s.next) / w.intervalMs) : 0
          this.stats.missedTicks += missed
          this.push(w, { timeMs: now, scheduled: s.next, jitter: now - s.next, missed })
          s.next = w.intervalMs ? period(s.next, w.intervalMs, now) : Infinity
        }
      }
      await delay(this.frames.size ? 10 : 5)
    }
  }
  // Reuse one read-only pixel buffer across watches on the same frame.
  private bitmapCache = new WeakMap<ReturnType<Evidence['add']>, Buffer>()
  private bitmap(f: ReturnType<Evidence['add']>) {
    let pixels = this.bitmapCache.get(f)
    if (!pixels) {
      pixels = f.image.toBitmap({ scaleFactor: 1 })
      this.bitmapCache.set(f, pixels)
    }
    return pixels
  }
  private evaluate(w: Obj, f: ReturnType<Evidence['add']>) {
    const s = this.state(w.id)
    const { width, height } = f.image.getSize()
    const bitmap = this.bitmap(f)
    if (bitmap.length !== width * height * 4) throw Error('画面采样尺寸异常')
    if (s.width !== width || s.height !== height) {
      if (s.base && w.onResize === 'fail') throw Error('STALE_VIEWPORT')
      s.base = null
      s.width = width
      s.height = height
      s.streak = 0
      s.active = false
      s.start = undefined
    }
    if (s.fires >= (w.once ? 1 : (w.maxFires ?? 100))) return
    const result = measure(bitmap, width, height, w, s.base)
    if (
      !s.base ||
      w.baseline === 'previous' ||
      (w.baseline === 'stable' && result.ratio !== null && result.ratio < 0.01)
    )
      s.base = bitmap
    if (result.baseline || result.ratio === null) return
    const threshold = s.active ? (w.exitThreshold ?? w.threshold ?? 0.05) : (w.threshold ?? 0.05)
    const pass = w.below ? result.ratio <= threshold : result.ratio >= threshold
    if (!pass) {
      s.pending = null
      s.active = false
      s.streak = 0
      s.start = undefined
      return
    }
    s.streak++
    s.start ??= f.timeMs
    if (s.streak < (w.consecutive ?? 1) || f.timeMs - s.start < (w.stableMs ?? 0)) return
    if (!s.active || w.edge === 'level') {
      const center=viewportCenter(result.center,f.region,width,height)
      this.push(w, {
        ...result,
        timeMs: f.timeMs,
        frameId: f.id,
        region: f.region,
        viewportCenter: center,
        width,
        height,
        buffer: w.buffer,
      })
    }
    s.active = true
  }
  private next = new Map<string, number>()
  private wake?: () => void
  private async sample(initial = false, presented?: { image: NativeImage; time: number }) {
    const due = this.buffers.filter(
      (b) =>
        (this.next.get(b.id) ?? 0) <= this.now() ||
        (presented && this.groups.has(b.id)),
    )
    if (!due.length) return
    const areas = await Promise.all(due.map((b) => this.host.area(b)))
    const { image, viewport } = presented
      ? { image: presented.image, viewport: await this.host.inspect() }
      : await this.host.screenshot()
    this.assert()
    // A fallback grab can finish after older compositor frames have queued.
    // Never process the newer screenshot first and then replay old color edges.
    if (!presented && this.incoming.length) return
    const time = presented?.time ?? this.now()
    if (!initial) this.stats.maxGapMs = Math.max(this.stats.maxGapMs, time - this.last)
    this.stats.samples++
    this.last = time
    let lastYield=performance.now()
    for (const [i, b] of due.entries()) {
      const interval = 1000 / (b.fps ?? 10),
        planned = this.next.get(b.id) ?? time
      if (time >= planned) this.next.set(b.id, period(planned, interval, time))
      this.stats.missedTicks += Math.max(0, Math.floor((time - planned) / interval))
      const limit=sampleLimit(b)
      const piece = part(image, viewport, areas[i], limit)
      const size = piece.image.getSize()
      // Charge actual frame bytes once per source, not once per color.
      const bytes=size.width*size.height*4
      this.sampledBytes+=bytes-(this.sizes.get(b.id)??0)
      if(this.sampledBytes>128*1024*1024) throw Error('BUFFER_OVERFLOW')
      this.sizes.set(b.id,bytes)
      this.stats.regions[b.id] = {
        width: size.width,
        height: size.height,
        scaledForBudget: !b.exact && limit < (b.width ?? 640),
        presentation: !!this.off,
      }
      const f = this.evidence.add(b, piece.image, piece.region, time)
      try {
        for (const w of this.groups.get(b.id) ?? []) {
          if(performance.now()-lastYield>10) {
            await delay(0)
            this.assert()
            lastYield=performance.now()
          }
          this.evaluate(w,f)
        }
      } finally {
        this.bitmapCache.delete(f)
      }
    }
  }
  private async camera() {
    let lastRepaint = -Infinity
    while (!this.closed) {
      const wait = Math.max(1, Math.min(90, Math.min(...this.next.values()) - this.now()))
      if (!this.incoming.length)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            this.wake = undefined
            resolve()
          }, wait)
          this.wake = () => {
            clearTimeout(timer)
            this.wake = undefined
            resolve()
          }
        })
      if (this.closed) return
      this.assert()
      const next = this.incoming.shift()
      if (next) await this.sample(false, next)
      else if (this.off && this.now() - this.last < 120) {
        // Prefer a repaint through the same ordered stream on stationary pages.
        if (this.now() - this.last >= 65 && this.now() - lastRepaint >= 65) {
          this.host.repaint()
          lastRepaint = this.now()
        }
        for (const b of this.buffers)
          if ((this.next.get(b.id) ?? 0) <= this.now())
            this.next.set(b.id, this.now() + Math.min(50, 1000 / (b.fps ?? 10)))
      } else await this.sample()
    }
  }
  async wait(s: Obj) {
    const keys: string[] = s.watches ?? [s.watch]
    const deadline = this.now() + (s.timeoutMs ?? 5000)
    while (true) {
      this.assert()
      const since = s.since ? (this.starts.get(s.since) ?? Infinity) : -Infinity
      const qs = keys.map((k) => this.queues.get(k)!)
      for (const q of qs) while (q.length && q[0].timeMs < since - this.stats.clockErrorMs) q.shift()
      if (s.op === 'all' && qs.every((q) => q.length)) return qs.map((q) => q.shift())
      if (s.op !== 'all') {
        const first = qs.filter((q) => q.length).sort((a, b) => a[0].timeMs - b[0].timeMs)[0]
        if (first) return first.shift()
      }
      if (this.now() >= deadline) {
        if (s.onTimeout === 'continue') return null
        throw Error('TRIGGER_TIMEOUT')
      }
      await delay(4)
    }
  }
}
