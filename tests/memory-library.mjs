import { LearningLibrary } from '../src/main/automation/workflows/library.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cnm-memory-unit-'))
let lib = new LearningLibrary(root)
const request = (n, args) => lib.request(n, args)
const create = (body, more = {}) => request('memory_save', { body, ...more })
const long = '# 适用范围\n' + '本地笔记\n'.repeat(3500) + '\n# 操作建议\n等待页面稳定'
const a = create(long, { title: '教学页', scope: 'course.test' })
const ref = request('memory_get', { id: a.id, section: '操作建议' })
assert.equal(ref.body, '# 操作建议\n等待页面稳定')
assert.equal(request('memory_find', { query: '教学页' }).total, 0)
assert.equal(request('memory_find', { query: '教学页', scope: 'sub.course.test' }).total, 1)
assert.equal(request('memory_find', { query: '教学页', scope: 'badcourse.test' }).total, 0)
const problems = [
  '瞬间提示',
  '颜色定位',
  '表格过滤',
  '音频对齐',
  '画布拖拽',
  '提取文字',
  '滚动检查',
  '时间统计',
  '拼图总览',
  '曲线绘制',
]
const ids = []
for (let i = 0; i < 100; i++) {
  const title = problems[i % 10]
  const saved = request('workflow_save', {
    definition: { schemaVersion: 1, steps: [{ op: 'return', fields: [] }] },
    title,
    when: i < 10 ? '精细测量' : '通用',
    tags: ['本地'],
    category: '工作流/' + title,
    guide: title + '工作流' + i,
    draft: i >= 80,
  })
  ids.push(saved.id)
}
let top = 0
for (const [index, name] of problems.entries()) {
  const hits = request('workflow_find', { query: name + ' 精细测量' })
  if (hits.items.some((r) => r.id === ids[index])) top++
}
assert.equal(top, 10)
assert.equal(request('workflow_find', { query: '毫不相关的词语' }).total, 0)
const changed = request('workflow_manage', {
  ids: ids.slice(0, 3),
  revisions: Object.fromEntries(ids.slice(0, 3).map((k) => [k, 1])),
  action: 'move',
  category: '收藏/本地',
})
assert.equal(changed.length, 3)
assert.throws(() => request('workflow_manage', { ids: ids.slice(0, 3), expectedRevision: 1, action: 'archive' }))
assert.equal(request('workflow_find', { category: '收藏' }).total, 3)
const fresh = create('新的示例')
create('修订后的正文', { id: fresh.id, expectedRevision: 1, note: '已验证' })
request('memory_manage', { id: fresh.id, action: 'rollback', revision: 1, expectedRevision: 2 })
assert.equal(request('memory_get', { id: fresh.id }).body, '新的示例')
assert.equal(request('memory_get', { id: fresh.id }).revision, 3)
const independent = new LearningLibrary(path.join(root, 'other'))
assert.equal(independent.request('memory_find', {}).total, 0)
independent.close()
const consent = lib.request('memory_save', { type: 'preference', body: '明确的偏好', verified: true }, true)
assert.throws(() => request('memory_save', { id: consent.id, expectedRevision: 1, body: '覆盖偏好' }))
const purge = create('可删除')
request('memory_manage', { id: purge.id, expectedRevision: 1, action: 'trash' })
lib.purge(purge.id, 2)
assert.throws(() => lib.lookup(purge.id))
const pending = { ...lib.lookup(fresh.id), revision: 4, body: '掉电恢复' }
lib.close()
fs.writeFileSync(path.join(root, 'pending.json'), JSON.stringify([pending]))
lib = new LearningLibrary(root)
assert.equal(lib.lookup(fresh.id).body, '掉电恢复')
assert(!fs.existsSync(path.join(root, 'pending.json')))
lib.close()
console.log(
  'PASS memory library: top3',
  top,
  '/10, 100 flows, scope, long guide, batch edit, rollback, journal recovery',
)
