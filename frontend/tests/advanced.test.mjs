import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aggregate, nodes } from '../src/diagnostics.ts'
import { restore, snapshot } from '../src/recovery.ts'

test('EXPLAIN paths use the dialect-specific fields and retain operator details', () => {
  const pg = nodes('PostgreSQL', {
    cols: ['QUERY PLAN'],
    rows: [
      ['Sort  (cost=12.00..15.01 rows=24 width=8)'],
      ['  Sort Key: id'],
      ['  ->  Seq Scan on orders  (cost=0.00..9.50 rows=24 width=8)'],
      ['        Filter: (id > 100)'],
    ],
  })
  assert.deepEqual(
    pg.map((n) => [n.depth, n.cost, n.rows]),
    [
      [0, 15.01, 24],
      [1, 9.5, 24],
    ],
  )
  assert.match(pg[0].note, /Sort Key/)
  assert.match(pg[1].alert, /扫描/)
  const sqlite = nodes('SQLite', {
    cols: [],
    rows: [
      [2, 0, 0, 'CO-ROUTINE'],
      [5, 2, 0, 'SCAN orders'],
      [8, 0, 0, 'SEARCH product'],
    ],
  })
  assert.deepEqual(
    sqlite.map((n) => n.depth),
    [0, 1, 0],
  )
  const mysql = nodes('MySQL', {
    cols: ['table', 'type', 'key', 'rows', 'Extra'],
    rows: [
      ['t', 'ALL', null, '800', ''],
      ['k', 'ref', 'idx_code', '2', 'Using index'],
    ],
  })
  assert.match(mysql[0].alert, /扫描/)
  assert.equal(mysql[0].rows, 800)
  assert.match(mysql[1].note, /idx_code/)
})
const sample = { source: 'sample', sql: 'SELECT 10', at: 3, rows: 2, ms: 10, failed: false }
test('slow samples group literals within each profile and exclude failures', () => {
  const list = Array.from({ length: 20 }, (_, i) => ({
    ...sample,
    sql: 'SELECT ' + i + ", 'x" + i + "'",
    ms: i + 1,
  }))
  const out = aggregate(
    [...list, { ...list[0], source: 'second' }, { ...list[0], ms: 500, failed: true }],
    16,
  )
  assert.equal(out.length, 1)
  assert.deepEqual(
    [out[0].slow, out[0].count, out[0].p95, out[0].worst.ms, out[0].avg],
    [5, 20, 19, 20, 11],
  )
})
test('workspace restoration never auto-runs and excludes results, credential-like SQL and oversized scripts', () => {
  const tab = { id: 'query-4', source: 'sample', title: 'SQL', text: 'SELECT 1', auto: true }
  const key = JSON.stringify(['sample', 'main', 't'])
  const s = snapshot({
    history: [{ ...sample, sql: "SELECT 'x' AS password" }, ...Array(201).fill(sample)],
    tabs: [
      { ...tab, rows: ['sensitive'] },
      { ...tab, id: key, object: { schema: 'main', name: 't', view: false, sql: 'SELECT * FROM t' } },
      { ...tab, id: 'query-5', text: 'SELECT access_token' },
      { ...tab, id: 'query-6', text: 'x'.repeat(262145) },
    ],
    current: tab.id,
    width: 320,
    stars: [key],
  })
  assert.doesNotMatch(s, /password|access_token|sensitive/)
  const d = restore(s)
  assert.equal(d.history.length, 200)
  assert.equal(d.tabs.length, 2)
  assert.ok(d.tabs.every((t) => t.restored && !t.auto))
  assert.equal(d.current, tab.id)
  assert.deepEqual(d.stars, [key])
  assert.equal(restore('{').tabs.length, 0)
  const bad = restore(JSON.stringify({ width: 900, tabs: [{}, null], stars: [''], history: [null] }))
  assert.deepEqual(bad, { tabs: [], history: [], stars: [], current: '', width: 400 })
})
