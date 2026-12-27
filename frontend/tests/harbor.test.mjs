import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSymbol, projectRefs, parserInput } from '../src/symbols.ts'
for (const [kind, mod] of [
  ['MySQL', 'mysql'],
  ['PostgreSQL', 'postgresql'],
  ['SQLite', 'sqlite'],
]) {
  const { default: m } = await import('node-sql-parser/build/' + mod + '.js')
  const parser = new m.Parser()
  const parse = (s) => parser.astify(parserInput(s, kind))
  test(kind + ' schema, branch and case boundaries', () => {
    const sql = 'SELECT a.id FROM orders a UNION ALL SELECT a.id FROM other a'
    const hits = (s) => projectRefs(s, kind, { table: 'orders', column: 'id' }, parse).refs.length
    assert.equal(hits(sql), 1)
    assert.equal(hits('SELECT id FROM Orders'), kind === 'MySQL' ? 0 : 1)
    assert.equal(hits('SELECT id FROM sales.orders'), 0)
    assert.equal(hits("SELECT 'id' FROM orders /* id */"), 0)
    assert.equal(hits('SELECT id FROM orders WHERE id IN (SELECT x.id FROM other x)'), 2)
  })
  const resolve = (s, k) => resolveSymbol(s, s.indexOf(k) + 1, kind, parse)
  test(kind + ' CTE chain, derived and projected output', () => {
    const sql =
      'WITH src AS (SELECT o.amount FROM orders o), stage AS (SELECT s.amount FROM src s) SELECT a.amount FROM stage a'
    const r = resolve(sql, 'amount')
    assert.equal(r.refs.length, 3)
    assert.equal(r.table, 'orders')
    const q = 'SELECT d.price FROM (SELECT o.amount AS price FROM orders o) d ORDER BY d.price'
    assert.equal(resolve(q, 'amount').refs.length, 1)
    assert.equal(resolve(q, 'price').refs.length, 3)
  })
  test(kind + ' correlated and shadowed aliases stay isolated', () => {
    const q = 'SELECT o.id FROM orders o WHERE EXISTS (SELECT i.id FROM items i WHERE i.p = o.id)'
    assert.equal(resolve(q, 'o.id').refs.length, 3)
    assert.equal(resolve(q, 'id').refs.length, 2)
    const shadow = 'SELECT o.id FROM orders o WHERE EXISTS (SELECT o.id FROM other o WHERE o.id = 3)'
    assert.equal(resolve(shadow, 'o.id').refs.length, 2)
    assert.equal(resolve(shadow, 'id').refs.length, 1)
    const file = shadow + "; SELECT id FROM orders; SELECT id FROM sales.orders; SELECT 'id' FROM orders"
    assert.equal(projectRefs(file, kind, { table: 'orders', column: 'id' }, parse).refs.length, 2)
  })
}
