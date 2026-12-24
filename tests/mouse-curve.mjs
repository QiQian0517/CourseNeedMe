// 通用鼠标曲线引擎单元测试：node --experimental-strip-types tests/mouse-curve.mjs
import assert from 'node:assert/strict'
import { humanizeMousePath, mapMouseCurve, pickMouseCurve } from '../src/main/automation/mouseCurve.ts'

let checks = 0
const close = (a, b, tolerance, message) => {
  assert(Math.abs(a - b) <= tolerance, `${message ?? ''} expected ${b}, got ${a} (tol ${tolerance})`)
  checks++
}

const smoothCurve = (distance, duration, samples, bow, sway) => {
  const points = [[0, 0, 0]]
  for (let i = 1; i < samples; i++) {
    const u = i / samples
    points.push([
      duration * u,
      u + sway * Math.sin(Math.PI * 2 * u),
      bow * Math.sin(Math.PI * u) + sway * Math.sin(Math.PI * 3 * u),
    ])
  }
  points.push([duration, 1, 0])
  return { distance, duration, points }
}

const curves = [
  smoothCurve(100, 240, 48, 0.18, 0.02),
  smoothCurve(160, 320, 64, 0.34, -0.015),
  smoothCurve(80, 180, 32, 0.09, 0.01),
]

// 空列表与随机抽取边界。
assert.equal(pickMouseCurve([]), undefined)
assert.equal(pickMouseCurve(curves, () => 0), curves[0])
assert.equal(pickMouseCurve(curves, () => 0.34), curves[1])
assert.equal(pickMouseCurve(curves, () => 0.999999), curves[2])
assert.equal(pickMouseCurve(curves, () => 1), curves[2])
assert.equal(pickMouseCurve(curves, () => -1), curves[0])
checks += 7

// 映射保持全部采样点、精确端点、空间相似与同比例时间缩放。
const from = { x: 120, y: 90 }
const to = { x: 620, y: 310 }
const targetDistance = Math.hypot(to.x - from.x, to.y - from.y)
const curve = curves[1]
const mapped = mapMouseCurve(curve, from, to)
const timeScale = targetDistance / curve.distance
assert.equal(mapped.points.length, curve.points.length)
close(mapped.scale, timeScale, 1e-12, 'scale')
close(mapped.duration, curve.duration * timeScale, 1e-9, 'duration')
close(mapped.points[0].x, from.x, 0, 'first x')
close(mapped.points[0].y, from.y, 0, 'first y')
close(mapped.points[0].at, 0, 0, 'first time')
close(mapped.points.at(-1).x, to.x, 0, 'last x')
close(mapped.points.at(-1).y, to.y, 0, 'last y')
close(mapped.points.at(-1).at, mapped.duration, 1e-9, 'last time')
const unitX = (to.x - from.x) / targetDistance
const unitY = (to.y - from.y) / targetDistance
for (let i = 0; i < curve.points.length; i++) {
  const [t, nx, ny] = curve.points[i]
  const point = mapped.points[i]
  close(point.at, t * timeScale, 1e-9, `sample ${i} time`)
  close(point.x, from.x + nx * (to.x - from.x) - ny * (to.y - from.y), 1e-9, `sample ${i} x`)
  close(point.y, from.y + nx * (to.y - from.y) + ny * (to.x - from.x), 1e-9, `sample ${i} y`)
  const mappedDx = point.x - from.x
  const mappedDy = point.y - from.y
  close(mappedDx * unitX + mappedDy * unitY, nx * targetDistance, 1e-8, `sample ${i} along`)
  close(-mappedDx * unitY + mappedDy * unitX, ny * targetDistance, 1e-8, `sample ${i} across`)
  if (i > 0) {
    const [pt, px, py] = curve.points[i - 1]
    const prev = mapped.points[i - 1]
    close(
      Math.hypot(point.x - prev.x, point.y - prev.y),
      Math.hypot(nx - px, ny - py) * targetDistance,
      1e-8,
      `sample ${i} step length`,
    )
    close(point.at - prev.at, (t - pt) * timeScale, 1e-9, `sample ${i} step time`)
  }
}
checks += 5

close(mapped.scale, targetDistance / curve.distance, 1e-12, 'space-time similarity scale')
close(mapped.duration / curve.duration, targetDistance / curve.distance, 1e-9, 'time scale equals space scale')
checks++

// 四阶以内导数（局部四次最小二乘拟合）在空间相似 + 同比时间缩放下保持一致。
function solve(matrix, vector) {
  const n = vector.length
  const a = matrix.map((row, i) => [...row, vector[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row
    if (Math.abs(a[pivot][col]) < 1e-14) return null
    ;[a[col], a[pivot]] = [a[pivot], a[col]]
    const div = a[col][col]
    for (let k = col; k <= n; k++) a[col][k] /= div
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = a[row][col]
      for (let k = col; k <= n; k++) a[row][k] -= factor * a[col][k]
    }
  }
  return a.map(row => row[n])
}

function fitQuartic(times, values, center, halfWindow) {
  const size = 5
  const normal = Array.from({ length: size }, () => Array(size).fill(0))
  const rhsX = Array(size).fill(0)
  const rhsY = Array(size).fill(0)
  for (let i = 0; i < times.length; i++) {
    const w = (times[i] - center) / halfWindow
    const basis = [1, w, w * w, w ** 3, w ** 4]
    for (let r = 0; r < size; r++) {
      rhsX[r] += basis[r] * values[i][0]
      rhsY[r] += basis[r] * values[i][1]
      for (let c = 0; c < size; c++) normal[r][c] += basis[r] * basis[c]
    }
  }
  return { x: solve(normal, rhsX), y: solve(normal, rhsY) }
}

const dense = smoothCurve(150, 300, 241, 0.24, 0.015)
const centerTime = dense.duration / 2
const halfWindow = 30
const windowPoints = dense.points.filter(([t]) => Math.abs(t - centerTime) <= halfWindow)
const normalizedTimes = windowPoints.map(([t]) => t)
const normalizedValues = windowPoints.map(([, nx, ny]) => [nx, ny])
const mappedDense = mapMouseCurve(dense, from, to)
const mappedDenseScale = targetDistance / dense.distance
const mappedValues = dense.points
  .map(([t, nx, ny], i) => ({ t, point: mappedDense.points[i], nx, ny }))
  .filter(({ t }) => Math.abs(t - centerTime) <= halfWindow)
  .map(({ point }) => [point.x, point.y])
const fitOriginal = fitQuartic(normalizedTimes, normalizedValues, centerTime, halfWindow)
const fitMapped = fitQuartic(
  normalizedTimes.map(t => t * mappedDenseScale),
  mappedValues,
  centerTime * mappedDenseScale,
  halfWindow * mappedDenseScale,
)
assert(fitOriginal.x && fitOriginal.y && fitMapped.x && fitMapped.y, 'quartic fit')
for (let order = 1; order <= 4; order++) {
  const cx = fitOriginal.x[order]
  const cy = fitOriginal.y[order]
  const expectedX = targetDistance * (cx * unitX - cy * unitY)
  const expectedY = targetDistance * (cx * unitY + cy * unitX)
  close(fitMapped.x[order], expectedX, 1e-7 * Math.max(1, Math.abs(expectedX)), `order ${order} x`)
  close(fitMapped.y[order], expectedY, 1e-7 * Math.max(1, Math.abs(expectedY)), `order ${order} y`)
}
checks += 4

// 显式 durationMs 保持空间采样不变，只均匀缩放时间轴。
const timed = mapMouseCurve(curve, from, to, 900)
assert.equal(timed.points.length, curve.points.length)
close(timed.duration, 900, 1e-9, 'explicit duration')
close(timed.points[0].at, 0, 0, 'explicit first time')
close(timed.points.at(-1).at, 900, 1e-9, 'explicit last time')
for (let i = 0; i < curve.points.length; i++) {
  close(timed.points[i].x, mapped.points[i].x, 1e-9, `explicit sample ${i} x`)
  close(timed.points[i].y, mapped.points[i].y, 1e-9, `explicit sample ${i} y`)
  close(timed.points[i].at, curve.points[i][0] / curve.duration * 900, 1e-9, `explicit sample ${i} time`)
}
checks += 5

// 路径模仿保留精确起终点，并使用录制轨迹的节奏与有界侧向摆动。
const route = [
  { x: 10, y: 80 },
  { x: 110, y: 80 },
  { x: 210, y: 80 },
  { x: 310, y: 80 },
]
const shapedRoute = humanizeMousePath(route, curves[1], 800)
assert.equal(shapedRoute.length, route.length)
assert.deepEqual([shapedRoute[0].x, shapedRoute[0].y, shapedRoute[0].at], [10, 80, 0])
assert.deepEqual([shapedRoute.at(-1).x, shapedRoute.at(-1).y, shapedRoute.at(-1).at], [310, 80, 800])
assert(shapedRoute[1].at > 0 && shapedRoute[1].at < 800, 'humanized route timing')
assert(shapedRoute.some(point => Math.abs(point.y - 80) > 0.2), 'humanized route wobble')
assert(shapedRoute.every(point => Math.abs(point.y - 80) <= 2.000001), 'bounded lateral drift')
for (let i = 1; i < shapedRoute.length; i++) assert(shapedRoute[i].at >= shapedRoute[i - 1].at, 'monotonic route time')
checks += 6

console.log(`PASS mouse-curve unit (${checks} checks)`)
