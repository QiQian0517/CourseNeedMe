import assert from 'node:assert/strict'
import { checkType, extract, clean, resolve, test, period } from '../src/main/automation/workflows/logic.ts'
assert.equal(period(20, 10, 87), 90)
assert.equal(period(10, 25, 10), 35)
const rows = [
  { price: 7, ok: true },
  { price: 3, ok: false },
  { price: 12, ok: true },
]
const data = { rows, zero: 0, no: null, flag: false }
assert(
  test(
    {
      all: [
        { exists: { ref: 'no' } },
        { exists: { ref: 'zero' } },
        { eq: [{ ref: 'flag' }, false] },
        { not: { exists: { ref: 'none' } } },
      ],
    },
    data,
  ),
)
assert(test({ any: [{ eq: [1, 2] }, { contains: ['test', 'st'] }] }, data))
assert.equal(
  extract({ source: 'rows', column: 'price', filter: { truthy: { ref: 'item.ok' } }, aggregate: 'mean' }, data),
  9.5,
)
assert.deepEqual(extract({ source: 'rows', sort: 'price', column: 'price', limit: 2 }, data), [3, 7])
assert.equal(extract({ source: 'missing', fallback: 0 }, data), 0)
assert.equal(extract({ source: 'a', number: true }, { a: '-12.5 Å' }), -12.5)
assert.throws(() => clean(JSON.parse('{"__proto__":{"x":true}}')))
assert.equal(resolve({ ref: 'rows.constructor' }, data), undefined)
assert.throws(() => checkType({ v: 'x' }, { type: 'object', properties: { v: { type: 'number' } } }))
assert.throws(() => test({ match: ['a', '(a+)+'] }, data))
console.log('PASS workflow logic, virtual clock, extraction and validation')
