import assert from 'node:assert/strict'
import { searchTranscript } from '../src/shared/transcriptSearch.ts'
const lines = [
  '第一节',
  '关于期末论',
  '文的事情',
  '希望大家',
  '不要这样做',
  '要有原创性',
  '举个例子',
  '计算振动频率',
  '其他章节',
  '新的实验'
]
const segments = lines.map((text, i) => ({ start: i + (i > 7 ? 20 : 0), end: i + 1 + (i > 7 ? 20 : 0), text }))
const run = (o) => searchTranscript(segments, { start: 0, offset: 0, limit: 300, ...o })
assert.deepEqual(
  run({ query: '论文' }).part.map((s) => s.text),
  lines.slice(1, 3)
)
assert.equal(run({ query: '论文', queries: ['论文', '原创性'], context: 3 }).part.length, 8)
const r = run({ query: '期末论文怎么写', topic: true })
assert(r.part.some((s) => s.text === '不要这样做') && r.part.some((s) => s.text === '要有原创性'))
assert(!r.part.some((s) => s.text === '其他章节'))
assert.equal(run({ query: '原创', context: 3, start: 4.1, end: 5.3 }).part.length, 2)
const first = run({ queries: ['期末', '原创'], limit: 1 })
assert.equal(first.next, 1)
assert.equal(run({ queries: ['期末', '原创'], offset: first.next }).part[0].text, '要有原创性')
assert.equal(run({ query: '不存在的词' }).part.length, 0)
const chinese = run({ query: '期末论文怎么写' })
assert(chinese.hits > 0 && chinese.part.length > 0, JSON.stringify(chinese.part))
const exact = run({ queries: ['期末', '原创'] })
assert(exact.hits >= 2 && exact.part.length === 2, JSON.stringify(exact))
assert.deepEqual(run({ queries: ['论文'], limit: 300 }).part.map((s) => s.text), lines.slice(1, 3))
console.log('Search: split keywords, Chinese questions, negation, deduplication, time bounds, long gaps and pagination passed')
