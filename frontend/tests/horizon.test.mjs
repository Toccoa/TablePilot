import test from 'node:test'
import assert from 'node:assert/strict'
import { flowIndex } from '../src/flow.ts'
import { parseCompatible, parserInput, resolveSymbol } from '../src/symbols.ts'
import Pg from 'node-sql-parser/build/postgresql.js'
import Lite from 'node-sql-parser/build/sqlite.js'
test('lineage traverses schema boundaries, deduplicates cycles and stops at depth', () => {
  const objects = [
    ['public', 'a'],
    ['report', 'a'],
    ['report', 'q'],
  ].map(([schema, name]) => ({ schema, name, view: true }))
  const edges = objects.map((o, i) => ({
    fromSchema: o.schema,
    from: o.name,
    schema: objects[(i + 1) % 3].schema,
    name: objects[(i + 1) % 3].name,
    reason: '视图目录',
  }))
  const g = flowIndex(objects, 'public', [], undefined, { edges, partial: false }, false)
  const key = g.key('public', 'a')
  assert.equal(g.walk(key, true, 10).length, 2)
  assert.equal(g.walk(key, true, 1)[0].node.schema, 'report')
  assert.equal(g.walk(key, false, 1)[0].node.name, 'q')
})
test('SQLite inferred view edges are optional', () => {
  const items = [
    { name: 'orders', owner: 'orders', kind: 'table', detail: '' },
    { name: 'summary', owner: 'summary', kind: 'view', detail: 'SELECT count(*) FROM orders' },
  ]
  for (const guess of [true, false]) {
    const g = flowIndex(
      [],
      'main',
      items,
      { items, links: [], partial: false },
      { edges: [], partial: false },
      guess,
    )
    assert.equal(g.walk(g.key('main', 'orders'), true, 2).length, Number(guess))
  }
})
const parsers = { SQLite: new Lite.Parser(), PostgreSQL: new Pg.Parser() }
for (const kind of Object.keys(parsers))
  test(kind + ' CTE hints and aggregate window expressions preserve spans', () => {
    const parse = (sql) => parseCompatible(sql, kind, (k, v) => parsers[k].astify(v))
    const sql = 'WITH a AS NOT MATERIALIZED (SELECT amount FROM orders) SELECT a.amount FROM a'
    assert.equal(parserInput(sql, kind).length, sql.length)
    assert.equal(resolveSymbol(sql, sql.lastIndexOf('amount') + 1, kind, parse).refs.length, 2)
    parse('SELECT SUM(x) FILTER (WHERE x > 0) FROM t')
    parse('SELECT SUM(x) OVER (ORDER BY id ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) FROM t')
    assert.throws(() => parse('SELECT SUM(x) OVER (ORDER BY ) FROM t'))
    assert.equal(
      parserInput("SELECT 'AS MATERIALIZED (SELECT 1)'", kind),
      "SELECT 'AS MATERIALIZED (SELECT 1)'",
    )
  })
test('qualified foreign schemas do not create phantom local lineage', () => {
  const rows = [
    { name: 'orders', owner: 'orders', kind: 'table', detail: '' },
    { name: 'rollup', owner: 'rollup', kind: 'view', detail: 'SELECT id FROM remote.orders' },
  ]
  const g = flowIndex(
    [],
    'main',
    rows,
    { items: rows, links: [], partial: false },
    { edges: [], partial: false },
    true,
  )
  assert.equal(g.walk(g.key('main', 'orders'), true, 3).length, 0)
})
