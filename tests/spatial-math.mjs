import assert from 'node:assert/strict'
import { spatialMath } from '../src/main/automation/spatialMath.ts'
import { visualAnchor } from '../src/main/automation/spatialTrack.ts'
function frameAt(xs) {
  const width = 160,
    height = 100,
    data = Buffer.alloc(width * height * 4, 255)
  for (const x of xs)
    for (let i = -8; i <= 8; i++)
      for (let j = -8; j <= 8; j++) {
        const k = ((50 + j) * width + x + i) * 4
        data[k] = 40 + i * 4
        data[k + 1] = j > 1 ? 20 : 145
        data[k + 2] = 20 + j * 2
      }
  return { width, height, data, clip: { x: 0, y: 0, width, height } }
}
const track = visualAnchor(frameAt([40]), { x: 40, y: 50 })
assert.equal(track(frameAt([70])).x, 70)
assert.equal(track(frameAt([55, 110])), null)
assert.equal(track(frameAt([])), null)
assert.throws(() => visualAnchor(frameAt([40, 90]), { x: 40, y: 50 }), /AMBIGUOUS_TARGET/)
console.log('Visual anchor translation, duplicated and lost targets passed')
const m = spatialMath()
const cam = {
  position: [0, 0, 10],
  target: [0, 0, 0],
  up: [0, 1, 0],
  verticalFovDeg: 50,
  projection: 'perspective',
}
const close = (n, v) => assert(Math.abs(n - v) < 1e-6, n + ' vs ' + v)
let seed = 0x2a51c
function seeded() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  return seed / 4294967296
}
for (let i = 0; i < 256; i++) {
  const c = {
    ...cam,
    position: [seeded() * 8, seeded() * 12, 1 + seeded() * 9],
    projection: i % 2 ? 'perspective' : 'orthographic',
    leftHanded: !!(i & 2),
    viewHeight: 1 + seeded() * 7,
    verticalFovDeg: 20 + seeded() * 95,
  }
  const x = seeded() * 100, y = seeded() * 100, aspect = 0.3 + seeded() * 3
  const { origin, direction } = m.ray(c, x, y, aspect)
  const k = 1 + seeded() * 30
  const screen = m.project(c, origin.map((v, j) => v + k * direction[j]), aspect)
  assert(screen.inFrustum)
  close(screen.x, x)
  close(screen.y, y)
}
for (const projection of ['perspective', 'orthographic']) {
  for (const leftHanded of [true, false]) {
    for (const aspect of [0.6, 1, 1.6]) {
      const c = { ...cam, projection, viewHeight: 6, leftHanded }
      for (const [x, y] of [
        [50, 50],
        [35, 60],
        [12, 91],
      ]) {
        const { origin, direction } = m.ray(c, x, y, aspect)
        const p = m.project(c, m.add(origin, m.scale(direction, 8)), aspect)
        close(p.x, x)
        close(p.y, y)
      }
      assert.equal(m.project(c, [0, 0, 12], aspect).inFrustum, false)
      const pose = m.orbit(c, 45, 35)
      close(m.distance(pose.target, pose.position), 10)
      close(m.dot(pose.up, m.sub(pose.target, pose.position)), 0)
    }
  }
}
const t = { position: [0, 0, 0], radius: 0.6, id: 'A' }
const b = { position: [0, 0, 3], radius: 1, id: 'B' }
const args = { samples: 64, margin: 0.1, minVisible: 0.95 }
const vis = m.visibility(cam, [t], [t, b], 1)[0]
assert.deepEqual(vis.blockers, ['B'])
assert.equal(vis.visibleRatio, 0)
const better = m.plan(cam, [t], [t, b], 1, args)
assert(better.meetsEstimate && !better.verified)
const enclosed = m.plan(cam, [t], [t, { ...b, position: [0, 0, 0], radius: 6 }], 1, args)
assert(!enclosed.meetsEstimate)
assert.equal(m.visibility(cam, [{ ...t, visible: false }], [t], 1)[0].visibleRatio, 0)
assert.throws(() => m.norm([0, 0, 0]), /INVALID_ARGUMENT/)
assert.throws(() => m.plan(cam, Array(64).fill(t), Array(25000).fill(b), 1, args), /BUDGET_EXCEEDED/)
console.log('Projection, raycasting, orbit, blocked and enclosed targets, budget checks passed')
