import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { WebContents } from 'electron'
import { spatialCompute } from '../spatialCompute'
import { checkType, clean, extract, resolve, test, valueAt, type Obj } from './logic'
import { compile, bound, reads } from './compiler'
import { Evidence, part } from './visual'
import { Listeners, locateVisual, type Host } from './events'
import type { LearningLibrary } from './library'

function code(e: unknown) {
  const msg = e instanceof Error ? e.message : 'FAILED'
  return /^[A-Z_]{3,48}$|^[\u4e00-\u9fff，。 ]{1,80}$/.test(msg) ? msg : 'FAILED'
}
const select = (names: string[], vars: Obj) => Object.fromEntries(names.map((k) => [k, valueAt(vars, k)]))
export class Run {
  id = randomUUID()
  start = performance.now()
  now = () => Math.round((performance.now() - this.start) * 100) / 100
  state = 'arming'
  done = false
  armed = false
  step = ''
  lastSuccess = ''
  hits = 0
  actions = 0
  steps = 0
  seq = 0
  trace: Obj[] = []
  events: Obj[] = []
  emitted: any[] = []
  result: Obj = {}
  vars: Obj
  listeners: Listeners
  evidence: Evidence
  error?: string
  ended?: number
  task?: string
  clip?: Obj
  inFlight = false
  private timers = new Map<string, number>()
  private deadline?: NodeJS.Timeout
  private bytes = 0
  private hasActions = false
  private limits: Obj
  private emitStep(s: Obj, v: Obj) {
    if (s.op === 'release') {
      if (this.hasActions) this.host.release()
      return true
    }
    if (s.op === 'extract') return extract(s, v)
    if (s.op === 'freeze') {
      const evt = v.event ?? {}
      return this.evidence.freeze(
        s.buffer,
        evt.timeMs ?? this.now(),
        s.postMs ?? 0,
        evt.buffer === s.buffer ? evt.frameId : undefined,
        s.toleranceMs ?? 80,
      )
    }
    if (s.op === 'mark') return (v[s.key ?? s.as] = this.now())
    if (s.op === 'set' || s.op === 'let') {
      const val = resolve(s.value, v)
      this.account(val)
      return (v[s.key] = val)
    }
    if (s.op === 'emit') {
      const payload = s.fields ? select(s.fields, v) : resolve(s.value, v)
      this.account(payload)
      this.emitted.push(payload)
      this.traceEvent('emit')
      return payload
    }
    throw Error('未知快速步骤')
  }
  constructor(
    public a: Obj,
    public d: Obj,
    public host: Host,
    private library: LearningLibrary,
    public plan: Obj,
    private finish: (r: Run) => void,
  ) {
    this.limits = d.limits ?? {}
    this.vars = { inputs: a.inputs ?? {}, run: { id: this.id } }
    this.evidence = new Evidence(this.limits.maxImages ?? 16)
    this.listeners = new Listeners(
      d,
      host,
      this.vars,
      this.evidence,
      this.now,
      (w, e) => {
        this.check()
        if (++this.hits > 500) throw Error('BUDGET_EXCEEDED')
        this.vars.event = e
        const event = { ...e, eventId: this.hits }
        this.events.push(event)
        if (this.events.length > 100) this.events.shift()
        this.traceEvent('trigger', { watch: w.id, eventId: this.hits, timeMs: e.timeMs })
        for (const s of w.onMatch ?? []) {
          this.count()
          const val = this.emitStep(s, this.vars)
          if (s.as) this.vars[s.as] = val
        }
      },
      (e) => this.cancel('failed', code(e)),
    )
  }
  private count() {
    if (++this.steps > (this.limits.maxSteps ?? 500)) throw Error('BUDGET_EXCEEDED')
  }
  private account(v: any) {
    clean(v)
    this.bytes += Buffer.byteLength(JSON.stringify(v) ?? '')
    if (this.bytes > (this.limits.maxBytes ?? 262144)) throw Error('BUDGET_EXCEEDED')
  }
  traceEvent(type: string, data: Obj = {}) {
    this.trace.push({ seq: ++this.seq, ms: this.now(), type, ...data })
    if (this.trace.length > 250) this.trace.shift()
  }
  check = () => {
    if (this.done) throw Error('INTERRUPTED')
    if (this.now() > this.plan.timeoutMs) throw Error('TIMEOUT')
    this.host.check()
  }
  private async sleep(ms: number) {
    const end = this.now() + bound(ms, 0, 300000)
    do {
      this.check()
      await delay(Math.min(40, Math.max(0, end - this.now())))
    } while (this.now() < end)
    this.check()
  }
  summary(after?: number) {
    return {
      runId: this.id,
      tab: this.a.tab,
      workflow: this.a.id,
      revision: this.a.revision,
      title: String(this.d.metadata?.name ?? '临时工作流').slice(0, 100),
      state: this.state,
      done: this.done,
      armed: this.armed,
      step: this.step,
      lastSuccess: this.lastSuccess,
      hits: this.hits,
      actions: this.actions,
      steps: this.steps,
      ms: this.ended ?? this.now(),
      error: this.error,
      seq: this.seq,
      capture: !!this.d.buffers?.length,
      media: !!this.task,
      ...(after === undefined
        ? {}
        : {
            events: this.trace.filter((t) => t.seq > after).slice(0, 60),
            nextSeq:
              this.trace
                .filter((t) => t.seq > after)
                .slice(0, 60)
                .at(-1)?.seq ?? this.seq,
          }),
    }
  }
  cancel(state = 'cancelled', error?: string) {
    if (this.done) return
    this.done = true
    this.state = state
    this.error = error
    this.ended = this.now()
    clearTimeout(this.deadline)
    this.listeners.close()
    if (this.hasActions) {
      try {
        this.host.release()
      } catch {
        /* closed tab */
      }
    }
    this.timers.clear()
    if (state !== 'completed') {
      if (this.task) void this.host.media('clear', { id: this.task }).catch(() => {})
      this.evidence.kept = []
      this.evidence.rings.clear()
      this.evidence.freezes = []
      this.events = []
      this.emitted = []
      this.result = {}
      this.trace = this.trace.filter((t) => t.type !== 'emit')
    }
    this.vars = {}
    this.traceEvent('end', { state, error })
    this.finish(this)
  }
  private async call(s: Obj, v: Obj) {
    const args = resolve(s.args ?? {}, v)
    const write = !reads.has(s.tool)
    if (write && ++this.actions > (this.limits.maxActions ?? 50)) throw Error('BUDGET_EXCEEDED')
    if (s.deadlineMs && this.now() - (v.event?.timeMs ?? 0) > s.deadlineMs) throw Error('TOO_LATE')
    this.hasActions ||= write
    this.inFlight = write
    const start = this.now()
    this.listeners.tool(s.tool, 'begin', 'workflow', 0, s.id)
    let timer: NodeJS.Timeout | undefined
    try {
      const r = await Promise.race([
        this.host.call(s.tool, args, s.deadlineMs ? (v.event?.timeMs ?? 0) + s.deadlineMs : undefined),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error(write ? 'ACTION_UNKNOWN' : 'TIMEOUT')), s.timeoutMs ?? 15000)
        }),
      ])
      this.check()
      if (r?.ok === false || r?.ready === false) throw Error('ASSERTION_FAILED')
      this.listeners.tool(s.tool, 'success', 'workflow', this.now() - start, s.id)
      this.traceEvent('tool', {
        name: s.tool,
        elapsedMs: this.now() - start,
        triggerDelayMs: v.event?.timeMs === undefined ? undefined : start - v.event.timeMs,
      })
      if (r?.jpeg) delete r.jpeg
      return r
    } catch (e) {
      this.listeners.tool(s.tool, 'failure', 'workflow', this.now() - start, s.id)
      throw e
    } finally {
      this.inFlight = false
      clearTimeout(timer)
    }
  }
  private async block(nodes: Obj[], v: Obj): Promise<Obj | undefined> {
    for (const s of nodes) {
      this.check()
      this.count()
      this.step = s.id ?? s.op
      this.traceEvent('step', { step: this.step })
      if (s.id) await this.listeners.mark(s.id + '.begin')
      if (s.when !== undefined && !test(s.when, v)) continue
      let out: any, flow: Obj | undefined
      switch (s.op) {
        case 'if': {
          const branch = test(s.test, v) ? s.then : (s.elif?.find((x: Obj) => test(x.test, v))?.then ?? s.else ?? [])
          flow = await this.block(branch, v)
          break
        }
        case 'while':
        case 'forEach': {
          const list = s.op === 'forEach' ? resolve(s.items, v) : null
          if (s.op === 'forEach' && !Array.isArray(list)) throw Error('需要数组')
          const old = { item: v.item, index: v.index },
            begin = this.now()
          for (let i = 0; list ? i < list.length : test(s.test, v); i++) {
            if (i >= (s.maxIterations ?? 100) || this.now() - begin > (s.timeoutMs ?? this.plan.timeoutMs))
              throw Error('LOOP_LIMIT')
            v.index = i
            if (list) v.item = list[i]
            const r = await this.block(s.body, v)
            if (r?.op === 'break') break
            if (r?.op === 'return') return r
            await this.sleep(s.intervalMs ?? 2)
          }
          Object.assign(v, old)
          break
        }
        case 'break':
        case 'continue':
          return s
        case 'call':
          out = await this.call(s, v)
          break
        case 'wait':
        case 'all':
        case 'race': {
          this.state = 'waiting'
          out = await this.listeners.wait(s)
          this.state = 'running'
          v.event = out
          break
        }
        case 'sleep':
          await this.sleep(resolve(s.ms, v))
          break
        case 'awaitTimer': {
          const due = this.timers.get(s.key)
          if (due === undefined) throw Error('计时器不存在')
          await this.sleep(Math.max(0, due - this.now()))
          this.timers.delete(s.key)
          out = this.now() - due
          break
        }
        case 'timer': {
          const name = s.key ?? s.as
          if (s.cancel) {
            this.timers.delete(name)
            out = null
          } else if (s.elapsedFrom) {
            out = this.now() - bound(valueAt(v, s.elapsedFrom), -1000, this.now())
          } else {
            const end = (s.from ? bound(valueAt(v, s.from), -1000, this.now()) : this.now()) + bound(s.ms, 0, 300000)
            this.timers.set(name, end)
            out = end
            if (s.wait) await this.sleep(Math.max(0, end - this.now()))
          }
          v[name] = out
          break
        }
        case 'compute': {
          const input = resolve(s.input ?? {}, v)
          this.account(input)
          try {
            out = (await spatialCompute(s.code, input, this.check, 50, false)).value
          } catch {
            this.check()
            throw Error('SCRIPT_TIMEOUT_OR_ERROR')
          }
          if (s.output) checkType(out, s.output)
          break
        }
        case 'capture': {
          const area = await this.host.area(s)
          const { image, viewport } = await this.host.screenshot()
          this.check()
          const piece = part(image, viewport, area, s.width ?? 960)
          const b = { id: '@capture' + this.steps }
          const frame = this.evidence.add(b, piece.image, piece.region, this.now())
          out = this.evidence.freeze(b.id, frame.timeMs, 0, frame.id)
          this.evidence.rings.delete(b.id)
          break
        }
        case 'invoke': {
          const row = this.library.lookup(s.workflow, s.revision)
          if (
            this.library.lookup(s.workflow).status !== 'active' ||
            row.kind !== 'workflow' ||
            row.definition.watch?.length ||
            row.definition.buffers?.length
          )
            throw Error('子流程需为已启用的纯步骤流程')
          const inputs = resolve(s.inputs ?? {}, v)
          if (row.definition.inputs) checkType(inputs, row.definition.inputs)
          const result = await this.block(row.definition.steps, { inputs, run: this.vars.run })
          out = result?.value
          break
        }
        case 'fail':
          throw Error('EXPLICIT_FAILURE')
        case 'return':
          return { op: 'return', value: s.fields ? select(s.fields, v) : resolve(s.value ?? {}, v) }
        default:
          out = this.emitStep(s, v)
      }
      this.check()
      if (s.as) {
        if (!['freeze', 'capture'].includes(s.op)) this.account(out)
        v[s.as] = out
      }
      if (s.id) await this.listeners.mark(s.id + '.end')
      this.lastSuccess = s.id ?? s.op
      if (flow) return flow
    }
    return undefined
  }
  async begin() {
    this.deadline = setTimeout(
      () => this.cancel('timed_out', this.inFlight ? 'ACTION_UNKNOWN' : 'TIMEOUT'),
      this.plan.timeoutMs,
    )
    try {
      const media = this.d.buffers?.find((b: Obj) => b.media)
      let mediaStart = 0
      if (media) {
        const { id, elapsed } = await this.host.media('start', {
          ...media,
          duration: Math.min(300, this.plan.timeoutMs / 1000 + 1),
        })
        this.task = id
        // Elapsed time includes first-frame work in the encoder process.
        mediaStart = this.now() - Math.max(0, elapsed ?? 0) * 1000
        if (this.done) {
          await this.host.media('clear', { id })
          return
        }
      }
      await this.listeners.arm()
      this.check()
      this.armed = true
      this.state = 'running'
      this.traceEvent('armed')
      let r: Obj | undefined
      try {
        r = await this.block(this.d.steps, this.vars)
      } catch (e) {
        this.check()
        if (!this.d.onError?.length || ['ACTION_UNKNOWN', 'BUDGET_EXCEEDED'].includes(code(e))) throw e
        this.vars.error = code(e)
        r = await this.block(this.d.onError, this.vars)
        if (!r) throw e
      }
      this.state = 'collecting'
      while (this.evidence.freezes.some((e) => e.until > this.now())) await this.sleep(10)
      this.check()
      this.listeners.close()
      if (this.hasActions) this.host.release()
      this.evidence.finish()
      if (this.task) {
        const key = { id: this.task }
        await this.host.media('stop', key)
        while (true) {
          this.check()
          const status = await this.host.media('status', key)
          if (status.state === 'ready') break
          if (status.state === 'failed') throw Error('MEDIA_FAILED')
          await this.sleep(50)
        }
        const hit = this.evidence.freezes.find((e) => e.buffer === media.id)
        if (!hit) throw Error('NO_TRIGGER')
        const at = hit.timeMs - mediaStart
        this.clip = await this.host.media('trim', {
          ...key,
          startMs: at - (media.preMs ?? 500),
          endMs: hit.until - mediaStart,
        })
        this.clip!.triggerMs = at - this.clip!.startMs
        this.check()
      }
      this.result = r?.value ?? select(this.d.outputs ?? [], this.vars)
      this.account(this.result)
      this.cancel('completed')
    } catch (e) {
      if (!this.done) this.cancel(code(e) === 'TIMEOUT' ? 'timed_out' : 'failed', code(e))
    }
  }
  async output(a: Obj, shell: WebContents) {
    const summary = {
      ...this.summary(),
      stats: {
        ...this.listeners.stats,
        droppedFrames: this.evidence.dropped,
        ringPeakBytes: this.evidence.highWater,
        bytes: this.bytes,
      },
    }
    if (a.artifact === 'trace')
      return { ...summary, trace: this.trace.slice(a.offset ?? 0, (a.offset ?? 0) + Math.min(a.limit ?? 50, 100)) }
    if (!this.done || this.state !== 'completed') return summary
    if (a.artifact === 'frame' || a.artifact === 'sheet') return this.evidence.result(a, shell)
    if (a.artifact === 'media' && this.task) return this.host.media('result', { id: this.task })
    if (a.eventId) return { event: this.events.find((e) => e.eventId === a.eventId) }
    return {
      ...summary,
      clip: this.clip,
      outputs: a.fields ? select(a.fields, this.result) : this.result,
      images: this.evidence.kept.length,
      evidence: this.evidence.freezes,
      emitted: this.emitted,
    }
  }
}
export class Runtime {
  active?: Run
  private jobs = new Map<string, Run>()
  private polls = new WeakMap<Run,{at:number;seq:number;state:string}>()
  private requests = new Map<string, { hash: string; id: string }>()
  clear(tab?: number) {
    for (const [id, r] of this.jobs)
      if (tab === undefined || tab === r.a.tab) {
        r.cancel('interrupted')
        if (r.task) void r.host.media('clear', { id: r.task }).catch(() => {})
        this.jobs.delete(id)
      }
    if (tab === undefined) this.requests.clear()
  }
  stop() {
    this.active?.cancel('interrupted', 'INTERRUPTED')
  }
  status() {
    return this.active?.summary()
  }
  tool(name: string, phase: string, elapsed: number) {
    if (!name.startsWith('workflow_') && !name.startsWith('memory_') && name !== 'app_status')
      this.active?.listeners.tool(name, phase, 'external', elapsed)
  }
  async read(name: string, a: Obj, shell: WebContents) {
    const r = this.jobs.get(a.runId)
    if (!r) throw Error('工作流已失效')
    if (name === 'workflow_cancel') r.cancel()
    if (name === 'workflow_result') {
      const data = await r.output(a, shell)
      if (!this.jobs.has(r.id)) throw Error('工作流已失效')
      if (a.compact && !a.artifact && !a.eventId)
        return {
          state: r.state,
          error: r.error,
          outputs: data.outputs,
          images: data.images,
          emitted: data.emitted?.length ? data.emitted : undefined,
        }
      return data
    }
    // First poll and explicit waitMs:0 are immediate. Coalesce tight unchanged polls.
    const now=performance.now(), prev=this.polls.get(r)
    const repeat=a.waitMs===undefined && prev && now-prev.at<300 &&
      prev.seq===r.seq && prev.state===r.state
    const until=now+(a.waitMs??(repeat?750:0))
    const since=a.afterSeq??(repeat?r.seq:undefined)
    while (!r.done && (since===undefined || r.seq<=since) &&
           (!repeat || r.state===prev.state) && performance.now()<until) await delay(20)
    if(name==='workflow_status')this.polls.set(r,{at:performance.now(),seq:r.seq,state:r.state})
    if (!this.jobs.has(r.id)) throw Error('工作流已失效')
    return a.compact
      ? { done: r.done, state: r.state, armed: r.armed, seq: r.seq, error: r.error }
      : r.summary(a.afterSeq ?? 0)
  }
  async start(
    name: string,
    a: Obj,
    library: LearningLibrary,
    visible: (name: string) => boolean,
    build: (id: string) => Host,
  ) {
    const hash = createHash('sha256').update(JSON.stringify(a)).digest('hex')
    const old = name === 'workflow_run' && a.requestId ? this.requests.get(a.requestId) : null
    if (old) {
      if (old.hash !== hash || !this.jobs.has(old.id)) throw Error('请求编号冲突或已失效')
      return this.jobs.get(old.id)!.summary()
    }
    if (!!a.id === !!a.definition) throw Error('请选择流程或提供定义')
    const get = (id: string, rev?: number) => {
      const row = library.lookup(id, rev)
      if (row.kind !== 'workflow' || library.lookup(id).status !== 'active' || row.status !== 'active')
        throw Error('工作流未启用')
      if(!row.definition)throw Error('此技能只有说明，请使用 skill 的 get 阅读后按步骤操作')
      return row
    }
    const row = a.id ? get(a.id, a.revision) : undefined,
      d = row?.definition ?? a.definition
    if (row?.scope && row.scope !== 'global' && row.scope !== a.scope && !a.scope?.endsWith('.' + row.scope))
      throw Error('工作流范围不匹配')
    const plan = compile(d, a.inputs ?? {}, visible, (id, rev) => get(id, rev).definition)
    const host = build(randomUUID())
    if (name === 'workflow_validate') {
      const targets = (d.watch ?? []).filter((w: Obj) => w.target?.selector)
      const located =
        a.mode === 'locate'
          ? await Promise.all(targets.map(async (w: Obj) => (await host.dom('locate', [w], w.frame))[0]))
          : undefined
      const visual=a.mode==='locate' && plan.valid ? await locateVisual(d,host) : []
      return visual.length ? {...plan,located,visual} : {...plan,located}
    }
    if (!plan.valid) throw Error('EXTENSION_DISABLED')
    if (this.active) throw Error('WORKFLOW_BUSY')
    const r = new Run({ ...a, revision: row?.revision }, d, host, library, plan, (task) => {
      if (this.active === task) this.active = undefined
      const summary = task.summary()
      try {
        library.log(task.id, {
          ...summary,
          updated: Date.now(),
          title: row?.title ?? '临时工作流',
          step: undefined,
          lastSuccess: undefined,
          timeline: task.trace.map((t) => ({ type: t.type, ms: t.ms })),
          stats: task.listeners.stats,
        })
      } catch {
        task.traceEvent('history_unavailable')
      }
    })
    if (this.requests.size >= 1000 && a.requestId) throw Error('本次会话请求编号已满')
    if (this.jobs.size >= 6) {
      const prior = this.jobs.values().next().value!
      if (prior.task) void prior.host.media('clear', { id: prior.task }).catch(() => {})
      this.jobs.delete(prior.id)
    }
    this.jobs.set(r.id, r)
    if (a.requestId) this.requests.set(a.requestId, { id: r.id, hash })
    this.active = r
    void r.begin()
    return a.compact ? { runId: r.id, state: r.state } : r.summary()
  }
}
