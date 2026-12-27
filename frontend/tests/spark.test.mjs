import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lineage, problems, errorSpan } from '../src/sqlSense.ts'
import { suggestions } from '../src/complete.ts'
import { migration, undoFor } from '../src/migrate.ts'
test('SQL local checks honor comments, literals, dollar quoting and UTF16 positions', () => {
  const good = "SELECT '😃, FROM', $$ WHERE ( $$ /* ( /* ) */ */ FROM orders"
  assert.deepEqual(problems(good, 'PostgreSQL'), [])
  const bad = "SELECT '中文😃', FROM orders WHERE ("
  assert.deepEqual(
    problems(bad, 'SQLite').map((x) => bad[x.from]),
    [',', '('],
  )
  assert.equal(problems("select 'bad", 'SQLite').length, 1)
  const stmt = "select '😃', unknown"
  const span = errorSpan(good + stmt, stmt, good.length, 'POSITION 13')
  assert.equal((good + stmt).slice(span.from, span.to), 'unknown')
  assert.equal(errorSpan('SELECT x', 'SELECT x', 0, 'timeout'), undefined)
})
const tables = ['orders', 'customers'].map((name) => ({ name, schema: 'main' }))
const load = async () => [
  { name: 'id', type: 'int' },
  { name: 'product', type: 'text' },
]
test('trace qualified aliases, CTEs, expressions and ambiguous joins', async () => {
  const sql = 'WITH sales AS (SELECT o.product AS sku FROM orders o) SELECT s.sku FROM sales s'
  assert.deepEqual((await lineage(sql, sql.lastIndexOf('sku'), 'SQLite', tables, load)).paths, [
    'main.orders.product',
  ])
  const join = 'SELECT id FROM orders o JOIN customers c ON c.id=o.id'
  assert.equal((await lineage(join, 7, 'SQLite', tables, load)).paths.length, 2)
  const expr = 'SELECT SUM(o.id) AS total FROM orders o'
  assert.deepEqual((await lineage(expr, expr.indexOf('total'), 'SQLite', tables, load)).paths, [
    'main.orders.id',
  ])
})
test('contextual completion uses projected names for CTE, subquery and order by', async () => {
  for (const sql of [
    'WITH sale AS (SELECT product AS sku FROM orders) SELECT s.| FROM sale s',
    'SELECT q.| FROM (SELECT product AS sku FROM orders) q',
    'SELECT product AS sku FROM orders ORDER BY |',
  ]) {
    const r = await suggestions(sql, sql.indexOf('|'), true, 'SQLite', tables, load)
    assert.ok(
      r.options.some((o) => o.label === 'sku'),
      sql,
    )
  }
})
const shape = (name, parents = []) => ({
  name,
  parents,
  attrs: [{ kind: 'column', name: 'id', detail: 'INT' }],
  columns: [{ name: 'id', type: 'INT', nullable: true }],
})
test('migration orders dependencies, reverses undo and flags cycles', () => {
  const child = shape('a', ['b']),
    parent = shape('b')
  const list = migration('SQLite', 'main', [], [child, parent])
  assert.deepEqual(
    list.map((s) => s.owner),
    ['b', 'a'],
  )
  const script = undoFor(list, 'SQLite', 'main', 'left', 'right')
  assert.ok(script.indexOf('DROP TABLE "main"."a"') < script.indexOf('DROP TABLE "main"."b"'))
  assert.ok(script.split('\n').every((s) => !s || s.startsWith('--')))
  parent.parents = ['a']
  assert.ok(
    migration('SQLite', 'main', [], [child, parent]).every((s) => !s.sql && s.change.includes('环')),
  )
})
