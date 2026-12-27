import { test } from 'node:test'
import assert from 'node:assert/strict'
import { edges, series, rate } from '../src/model.ts'
test('ER keeps catalog relationships distinct from optional guesses', () => {
  const table = (name, cols = []) => ({
    obj: { name },
    fields: [{ name: 'id', primary: true }, ...cols.map((name) => ({ name }))],
  })
  const entities = [table('orders', ['user_id', 'category_id']), table('users'), table('categories')]
  assert.equal(edges(entities, [], false).length, 0)
  assert.equal(edges(entities, [], true).length, 2)
  const actual = { table: 'orders', column: 'user_id', parent: 'customers', key: 'id' }
  assert.deepEqual(
    edges(entities, [actual], true).map((l) => l.parent),
    ['categories'],
  )
  assert.deepEqual(edges([...entities, table('customers')], [actual], false), [actual])
})
test('monitor divides by elapsed time and drops resets and missing intervals', () => {
  const a = { at: 1000, values: { Uptime: 30, Questions: 100 } },
    b = { at: 5000, values: { Uptime: 34, Questions: 110 } }
  assert.deepEqual(series('MySQL', [a, b])[0].points, [undefined, 2.5])
  assert.equal(rate(a, b, 'Questions'), undefined)
  assert.equal(rate({ ...b, values: { Uptime: 3, Questions: 500 } }, a, 'Questions'), undefined)
  assert.equal(rate(b, a, 'absent'), undefined)
  assert.equal(rate({ ...b, values: { reset: 22, Questions: 90 } }, a, 'Questions'), undefined)
})

import { layoutKey, readLayout } from '../src/layout.ts'
test('layout storage separates profiles, rejects invalid coordinates and keeps exact scale', () => {
  const d = {
    positions: [['customers', { x: 15, y: 17 }]],
    left: 0,
    top: 40,
    zoom: 0.7,
    page: 1,
    filter: 't',
    compact: true,
    guess: false,
  }
  assert.deepEqual(readLayout(JSON.stringify(d)), d)
  assert.notEqual(layoutKey('ab', 'c', false), layoutKey('a', 'bc', false))
  assert.notEqual(layoutKey('ab', 'c', false), layoutKey('ab', 'c', true))
  assert.equal(readLayout(JSON.stringify({ ...d, positions: [['bad', { x: NaN, y: -2 }]] })), undefined)
  assert.equal(readLayout('broken'), undefined)
})
