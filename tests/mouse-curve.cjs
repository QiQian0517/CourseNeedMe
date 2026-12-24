const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { BrowserWindow } = require('electron')

function fixtureCurves() {
  const curves = []
  for (let variant = 0; variant < 27; variant++) {
    const duration = 180 + variant * 5
    const bow = 0.12 + variant * 0.008
    const points = [[0, 0, 0]]
    const samples = 28
    for (let i = 1; i < samples; i++) {
      const u = i / samples
      points.push([
        +(duration * u).toFixed(3),
        +(u + 0.02 * Math.sin(Math.PI * 2 * u)).toFixed(8),
        +(bow * Math.sin(Math.PI * u) + 0.015 * Math.sin(Math.PI * 3 * u)).toFixed(8),
      ])
    }
    points.push([duration, 1, 0])
    curves.push({ distance: 100, duration, points })
  }
  return curves
}
const curves = fixtureCurves()

require('./learning-harness.cjs')(async ({ raw, ui, view, shell, js, wait, assert, tab, dir }) => {
  assert.equal(curves.length, 27)

  const id = 'mouse-curve-fixture'
  const curvesBytes = Buffer.from(JSON.stringify({ version: 1, curves }))
  const manifest = {
    apiVersion: 1,
    id,
    name: '曲线测试插件',
    version: '1.0.0',
    author: 'tester',
    description: '测试第三方自动化插件提供的鼠标曲线。',
    keywords: ['测试'],
    matches: [],
    scripts: [],
    styles: [],
    automation: { mouseCurves: 'curves.json' },
    files: { 'curves.json': createHash('sha256').update(curvesBytes).digest('hex') },
  }
  const folder = path.join(dir, 'plugins', id)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest))
  fs.writeFileSync(path.join(folder, 'curves.json'), curvesBytes)
  let state = await ui('plugins.refresh')
  const fixture = state.items.find((item) => item.id === id)
  assert(fixture, 'automation plugin not discovered')
  assert.equal(fixture.enabled, false)
  assert.deepEqual(fixture.automation, { mouseCurves: 'curves.json' })

  const [width, height] = await js('[innerWidth, innerHeight]')
  const at = (fx, fy) => ({ x: Math.round(width * fx), y: Math.round(height * fy) })
  const A = at(0.2, 0.4)
  const B = at(0.5, 0.55)
  const C = at(0.3, 0.62)
  const D = { x: B.x, y: A.y }
  await js(`
    window.__curveEvents = []
    window.addEventListener('mousemove', e => __curveEvents.push([e.clientX, e.clientY, performance.now()]))
    void 0
  `)
  const take = async () => {
    await wait(120)
    return js('__curveEvents.splice(0)')
  }
  const move = async (from, to, options = {}) => {
    await raw('mouse_move', { tab, ...from, unit: 'px', durationMs: 160 })
    await take()
    const started = Date.now()
    const result = await raw('mouse_move', { tab, ...to, unit: 'px', record: true, ...options })
    const wall = Date.now() - started
    const events = await take()
    return { events, result, wall }
  }
  const mapped = (curve, from, to, targetDuration) => {
    const dx = to.x - from.x
    const dy = to.y - from.y
    const distance = Math.hypot(dx, dy)
    const scale = distance / curve.distance
    const duration = targetDuration ?? curve.duration * scale
    const clock = duration / curve.duration
    return {
      scale,
      duration,
      points: curve.points.map(([t, nx, ny]) => ({
        at: t * clock,
        x: Math.max(0, Math.min(width - 1, Math.round(from.x + nx * dx - ny * dy))),
        y: Math.max(0, Math.min(height - 1, Math.round(from.y + nx * dy + ny * dx))),
      })),
    }
  }
  const tolerancePx = 3
  const near = (a, b) => Math.abs(a - b) <= tolerancePx
  const matchEvents = (events, expected) => {
    let cursor = 0
    const matched = []
    let error = 0
    for (const event of events) {
      let found = -1
      for (let j = cursor; j < expected.points.length; j++) {
        if (near(expected.points[j].x, event[0]) && near(expected.points[j].y, event[1])) {
          found = j
          break
        }
      }
      if (found < 0) return null
      matched.push([event, expected.points[found], found])
      error += Math.hypot(expected.points[found].x - event[0], expected.points[found].y - event[1])
      cursor = found + 1
    }
    if (!matched.length || matched[0][2] !== 0) return null
    const last = expected.points.at(-1)
    const tail = events.at(-1)
    if (!near(last.x, tail[0]) || !near(last.y, tail[1])) return null
    return { matched, error }
  }
  const match = (events, from, to, targetDuration) => {
    let best = null
    for (const [index, curve] of curves.entries()) {
      const expected = mapped(curve, from, to, targetDuration)
      const eventMatch = matchEvents(events, expected)
      if (!eventMatch) continue
      const elapsed = events.at(-1)[2] - events[0][2]
      const missing = expected.points.length - eventMatch.matched.length
      if (missing > expected.points.length * 0.5) continue
      const score =
        missing * 100 + (eventMatch.error / eventMatch.matched.length) * 10 + Math.abs(elapsed - expected.duration) / 25
      if (!best || score < best.score) best = { index, curve, expected, elapsed, missing, score }
    }
    return best
  }
  const assertLinear = (events, from, to, label) => {
    assert(events.length >= 2, `${label} events ${events.length}`)
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = Math.hypot(dx, dy)
    const deviation = events.map(([x, y]) => Math.abs((x - from.x) * dy - (y - from.y) * dx) / length)
    assert(Math.max(...deviation) <= 2, `${label} deviation ${Math.max(...deviation)} ${JSON.stringify(events)}`)
    assert(near(events.at(-1)[0], to.x) && near(events.at(-1)[1], to.y), JSON.stringify(events.at(-1)))
    assert(near(events[0][0], from.x) && near(events[0][1], from.y), JSON.stringify(events[0]))
  }

  // 未启用插件时保持默认直线移动。
  const initial = await move(A, B)
  assertLinear(initial.events, A, B, 'plugin-disabled')

  // 开启第三方自动化插件后启用随机轨迹，无需开发者选项。
  state = await ui('plugins.toggle', id, true, fixture.revision)
  assert.equal(state.items.find((item) => item.id === id).enabled, true)

  const pairs = [
    [A, B],
    [A, C],
    [B, C],
    [C, A],
  ]
  const picked = new Set()
  for (const [from, to] of pairs) {
    const { events, wall } = await move(from, to)
    const found = match(events, from, to)
    assert(events.length >= 10, `expected curve samples, got ${events.length}`)
    assert(found, `no recorded curve matched; events=${JSON.stringify(events.slice(0, 4))}`)
    assert(near(events[0][0], from.x) && near(events[0][1], from.y), JSON.stringify(events[0]))
    assert(near(events.at(-1)[0], to.x) && near(events.at(-1)[1], to.y), JSON.stringify(events.at(-1)))
    const tolerance = Math.max(220, found.expected.duration * 0.25)
    assert(
      Math.abs(found.elapsed - found.expected.duration) <= tolerance,
      `duration ${found.elapsed} vs ${found.expected.duration}`,
    )
    console.log(
      'move',
      `${from.x},${from.y} -> ${to.x},${to.y}`,
      'curve',
      found.index + 1,
      'events',
      events.length,
      '/',
      found.expected.points.length,
      'missing',
      found.missing,
      'time',
      Math.round(found.elapsed),
      '/',
      Math.round(found.expected.duration),
      'wall',
      wall,
    )
    picked.add(found.index)
  }
  assert(picked.size > 1, `expected randomized curves, got ${[...picked]}`)

  // 开发者选项仅保留轨迹显示开关，不再包含鼠标曲线随机化。
  const show = async (page) => {
    shell.send('vd:event', { type: 'show-view', payload: page })
    await wait(300)
  }
  await show('settings')
  assert(!(await view("!!document.querySelector('input[aria-label=鼠标曲线随机化]')")))
  await view("document.querySelector('input[aria-label=开发者选项]').click()")
  await require('./developer-warning.cjs')()
  await wait(250)
  const settings = await ui('settings.update', {})
  assert.equal(settings.developerMode, true)
  assert.equal('mouseCurveRandom' in settings, false)
  await ui('settings.update', { pointerTrail: 20 })
  await wait(150)

  // DOM 点击的指针叠加层也沿随机曲线移动，并在轨迹中显示出来。
  await raw('mouse_move', { tab, ...B, unit: 'px', durationMs: 160 })
  await wait(120)
  const overlay = BrowserWindow.getAllWindows().find(
    (w) => w.webContents.getURL().startsWith('data:text/html') && w.webContents.getURL().includes('pointer'),
  )
  assert(overlay, 'pointer overlay window missing')
  const snapshot = await raw('page_snapshot', { tab })
  const startButton = snapshot.elements.find((e) => e.label === 'Start')
  assert(startButton, 'Start button missing from snapshot')
  const clickStarted = Date.now()
  await raw('browser_click', { tab, snapshot: snapshot.snapshot, element: startButton.id })
  const clickMs = Date.now() - clickStarted
  const trail = await overlay.webContents.executeJavaScript(
    "Array.from(document.querySelectorAll('#trail path'), p => p.getAttribute('d') || '')",
  )
  const rawPoints = []
  for (const d of trail)
    for (const m of d.matchAll(/[ML]([-\d.e]+) ([-\d.e]+)/g)) rawPoints.push({ x: Number(m[1]), y: Number(m[2]) })
  const trailPoints = rawPoints.filter((p, i) => !i || p.x !== rawPoints[i - 1].x || p.y !== rawPoints[i - 1].y)
  assert(trailPoints.length >= 5, `dom click trail points ${trailPoints.length}`)
  const first = trailPoints[0]
  const last = trailPoints.at(-1)
  const chord = Math.hypot(last.x - first.x, last.y - first.y)
  assert(chord > 100, `dom click trail chord ${chord}`)
  let deviation = 0
  for (const p of trailPoints)
    deviation = Math.max(
      deviation,
      Math.abs((p.x - first.x) * (last.y - first.y) - (p.y - first.y) * (last.x - first.x)) / chord,
    )
  assert(deviation > 2, `dom click trail deviation ${deviation}`)
  console.log('dom click trail', trailPoints.length, 'points deviation', deviation.toFixed(1), 'ms', clickMs)

  // 显式路径默认按轨迹节奏模仿人类，humanize=false 时保持标准直线。
  await raw('mouse_move', { tab, ...A, unit: 'px', durationMs: 0 })
  const pathEvents = async (name, args) => {
    await wait(100)
    await js('__curveEvents.splice(0)')
    await raw(name, { tab, unit: 'px', durationMs: 300, ...args })
    return take()
  }
  const shapedPath = await pathEvents('mouse_path', {
    points: [
      [A.x, A.y],
      [D.x, D.y],
    ],
    curve: 'polyline',
    mode: 'move',
  })
  assert(shapedPath.length >= 5, `humanized path events ${shapedPath.length}`)
  assert(Math.hypot(shapedPath[0][0] - A.x, shapedPath[0][1] - A.y) <= 12, JSON.stringify(shapedPath[0]))
  assert(near(shapedPath.at(-1)[0], D.x) && near(shapedPath.at(-1)[1], D.y), JSON.stringify(shapedPath.at(-1)))
  const pathLength = Math.hypot(D.x - A.x, D.y - A.y)
  const pathDeviation = Math.max(
    ...shapedPath.map(([x, y]) => Math.abs((x - A.x) * (D.y - A.y) - (y - A.y) * (D.x - A.x)) / pathLength),
  )
  assert(pathDeviation > 0.2 && pathDeviation <= 2.1, `humanized path deviation ${pathDeviation}`)
  console.log('mouse_path humanized events', shapedPath.length, 'deviation', pathDeviation.toFixed(2))

  await raw('mouse_move', { tab, ...A, unit: 'px', durationMs: 0 })
  const straight = await pathEvents('mouse_path', {
    points: [
      [A.x, A.y],
      [D.x, D.y],
    ],
    curve: 'polyline',
    mode: 'move',
    humanize: false,
  })
  assert(straight.length >= 3, `path events ${straight.length}`)
  assert(straight.every((e) => Math.abs(e[1] - straight[0][1]) <= 1), JSON.stringify(straight))
  assert(Math.hypot(straight[0][0] - A.x, straight[0][1] - A.y) <= 12, JSON.stringify(straight[0]))
  assert(near(straight.at(-1)[0], D.x) && near(straight.at(-1)[1], D.y), JSON.stringify(straight.at(-1)))
  console.log('mouse_path straight events', straight.length)

  await raw('mouse_move', { tab, ...D, unit: 'px', durationMs: 0 })
  const drag = await pathEvents('mouse_drag', { x: D.x, y: D.y, toX: A.x, toY: A.y })
  assert(drag.length >= 10, `drag events ${drag.length}`)
  const dragCurve = match(drag, D, A, 300)
  assert(dragCurve, `humanized drag did not match a recorded curve; events=${JSON.stringify(drag.slice(0, 4))}`)
  assert(near(drag[0][0], D.x) && near(drag[0][1], D.y), JSON.stringify(drag[0]))
  assert(near(drag.at(-1)[0], A.x) && near(drag.at(-1)[1], A.y), JSON.stringify(drag.at(-1)))
  assert(Math.abs(dragCurve.elapsed - 300) <= 220, `drag duration ${dragCurve.elapsed}`)
  console.log('mouse_drag humanized curve', dragCurve.index + 1, 'events', drag.length, 'ms', Math.round(dragCurve.elapsed))

  await raw('mouse_move', { tab, ...D, unit: 'px', durationMs: 0 })
  const dragPlain = await pathEvents('mouse_drag', { x: D.x, y: D.y, toX: A.x, toY: A.y, humanize: false })
  assert(dragPlain.length >= 3, `drag events ${dragPlain.length}`)
  assert(dragPlain.every((e) => Math.abs(e[1] - dragPlain[0][1]) <= 1), JSON.stringify(dragPlain))
  assert(near(dragPlain[0][0], D.x) && near(dragPlain[0][1], D.y), JSON.stringify(dragPlain[0]))
  assert(near(dragPlain.at(-1)[0], A.x) && near(dragPlain.at(-1)[1], A.y), JSON.stringify(dragPlain.at(-1)))
  console.log('mouse_drag straight events', dragPlain.length)

  // 关闭插件后立即恢复默认直线移动。
  state = await ui('plugins.state')
  const current = state.items.find((item) => item.id === id)
  assert(current.enabled)
  await ui('plugins.toggle', id, false, current.revision)
  const plain = await move(A, D)
  assertLinear(plain.events, A, D, 'plugin-disabled-again')
  console.log('plugin-disabled linear events', plain.events.length)
}, true)
