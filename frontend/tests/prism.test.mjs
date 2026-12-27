import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSymbol } from '../src/symbols.ts'
import { accepts, compareRows, tsv } from '../src/criteria.ts'
import { planDelta, elapsedDelta } from '../src/diagnostics.ts'
import { migration } from '../src/migrate.ts'
for (const [kind, mod] of [
  ['PostgreSQL', 'postgresql'],
  ['MySQL', 'mysql'],
  ['SQLite', 'sqlite'],
]) {
  const { default: m } = await import('node-sql-parser/build/' + mod + '.js')
  const parser = new m.Parser()
  const resolve = (sql, key) => resolveSymbol(sql, sql.indexOf(key) + 1, kind, (x) => parser.astify(x))
  test(kind + ' scope-aware references, string/comment safety and aliases', () => {
    const sql =
      "SELECT o.amount, c.amount, 'o.amount' AS msg FROM orders o JOIN customers c ON o.id=c.id WHERE o.amount>5 /*o.amount*/; SELECT amount FROM users"
    const r = resolve(sql, 'amount')
    assert.equal(r.table, 'orders')
    assert.equal(r.refs.length, 2)
    assert.equal(resolve(sql, 'o.amount').role, '别名')
    assert.equal(resolve(sql, 'o.amount').refs.length, 4)
    assert.equal(resolve(sql, 'orders').role, '表')
    assert.equal(resolve('SELECT amount FROM orders WHERE amount>1', 'amount').refs.length, 2)
    assert.throws(() => resolve('SELECT amount FROM orders o JOIN customers c ON o.id=c.id', 'amount'))
    assert.equal(resolve('SELECT a.id FROM (SELECT id FROM orders) a', 'id').refs.length, 2)
    assert.throws(() => resolve('SELECT id FROM orders', 'SELECT'))
  })
}
test('ordered comparison and compound null rules', () => {
  const orders = [
    { column: 1, desc: false },
    { column: 0, desc: true },
  ]
  const rows = [
    [1, 2],
    [2, 2],
    [4, 1],
    [3, null],
  ]
  assert.deepEqual(
    rows.sort((a, b) => compareRows(a, b, orders)).map((x) => x[0]),
    [3, 4, 2, 1],
  )
  const rules = [
    { column: 0, op: '≥', value: '3' },
    { column: 1, op: '非空', value: '' },
  ]
  assert.equal(rows.filter((row) => accepts(row, { rules, any: false })).length, 1)
  assert.equal(rows.filter((row) => accepts(row, { rules, any: true })).length, 4)
  assert.equal(tsv([null, 23, '=x', 'A\t"B', '\nq']), 'NULL\t23\t\'=x\t"A\t""B"\t"\nq"')
})
test('regression metrics separate estimated cost and elapsed samples', () => {
  const pg = (n) => ({ cols: ['plan'], rows: [['Result  (cost=0.00..' + n + ' rows=20 width=8)']] })
  assert.equal(planDelta('PostgreSQL', pg(10), pg(13)).pct, 30)
  assert.equal(
    planDelta(
      'SQLite',
      { cols: [], rows: [[1, 0, 0, 'SEARCH t']] },
      { cols: [], rows: [[1, 0, 0, 'SCAN t']] },
    ).warning,
    true,
  )
  const list = [50, 40, 50, 100, 101, 102].map((ms, i) => ({
    rows: 1,
    source: 'db',
    sql: 'x',
    at: i,
    ms,
    failed: false,
  }))
  assert.deepEqual(elapsedDelta(list, list[0]), { recent: 101, prior: 50, warning: true })
  assert.equal(elapsedDelta(list.slice(1), list[0]), undefined)
})
test('only executable structured migration requests for simple supported steps', () => {
  const table = {
    name: 't',
    view: false,
    attrs: [{ kind: 'column', name: 'title', detail: 'TEXT' }],
    columns: [{ name: 'title', type: 'TEXT', nullable: true, primary: false }],
  }
  assert.equal(migration('SQLite', 'main', [], [table])[0].request.action, 'create')
  assert.equal(migration('SQLite', 'main', [table], [])[0].request, undefined)
  assert.equal(migration('SQLite', 'main', [], [{ ...table, partial: true }])[0].request, undefined)
})

import { parserInput } from '../src/symbols.ts'
test('SQLite parser shim preserves offsets and literal/comment text', async () => {
  const sql = "SELECT a.id, 'CROSS JOIN' FROM orders a CROSS JOIN orders b /* CROSS JOIN */"
  const input = parserInput(sql, 'SQLite')
  assert.equal(sql.length, input.length)
  assert.equal(input, "SELECT a.id, 'CROSS JOIN' FROM orders a       JOIN orders b /* CROSS JOIN */")
  const { default: m } = await import('node-sql-parser/build/sqlite.js')
  assert.equal(new m.Parser().astify(input).from.length, 2)
  assert.equal(parserInput(sql, 'MySQL'), sql)
})
