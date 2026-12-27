import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSymbol, projectRefs, parserInput } from '../src/symbols.ts'
for (const [kind, mod] of [
  ['SQLite', 'sqlite'],
  ['MySQL', 'mysql'],
  ['PostgreSQL', 'postgresql'],
]) {
  const parser = new (await import('node-sql-parser/build/' + mod + '.js')).default.Parser()
  const parse = (x) => parser.astify(parserInput(x, kind))
  const resolve = (sql, word) => resolveSymbol(sql, sql.lastIndexOf(word) + 1, kind, parse)
  test(kind + ' recursive CTE local column and inherited inputs', () => {
    const sql =
      'WITH RECURSIVE tree(node_id,total) AS (SELECT id,amount FROM orders UNION ALL SELECT i.id,t.total+i.price FROM items i JOIN tree t ON i.parent=t.node_id) SELECT t.total FROM tree t'
    const s = resolve(sql, 'total')
    assert.equal(s.refs.length, 3)
    assert.ok(s.graph.nodes.some((n) => n.label === 'items.price'))
    assert.ok(s.graph.links.some((l) => s.graph.nodes[l.source].level <= s.graph.nodes[l.target].level))
    assert.deepEqual(s.paths.map((p) => p.column).sort(), ['amount', 'price'])
    assert.equal(projectRefs(sql, kind, { table: 'tree', column: 'total' }, parse).refs.length, 0)
    const implicit =
      'WITH RECURSIVE nums AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM nums WHERE n<4) SELECT n FROM nums'
    assert.equal(resolve(implicit, 'n FROM nums').refs.length, 4)
  })
  test(kind + ' CASE, aggregation and computed output paths', () => {
    const sql =
      'WITH totals AS (SELECT SUM(CASE WHEN o.amount > 0 THEN o.amount * i.price ELSE 0 END) AS revenue FROM orders o JOIN items i ON o.id = i.id) SELECT COALESCE(t.revenue,0) AS net FROM totals t'
    assert.deepEqual(
      resolve(sql, 'net')
        .paths.map((p) => p.column)
        .sort(),
      ['amount', 'price'],
    )
  })
}
test('unqualified join input and inferred union cannot be renamed partially', async () => {
  const parser = new (await import('node-sql-parser/build/sqlite.js')).default.Parser()
  const parse = (s) => parser.astify(s)
  const sql = 'SELECT o.id, id FROM orders o JOIN items i ON o.id=i.id'
  assert.equal(resolveSymbol(sql, sql.indexOf('id'), 'SQLite', parse).unsafe, true)
  assert.equal(projectRefs(sql, 'SQLite', { table: 'orders', column: 'id' }, parse).skipped, 1)
  const branch = 'WITH c AS (SELECT id FROM orders UNION ALL SELECT id FROM items) SELECT c.id FROM c'
  assert.equal(resolveSymbol(branch, branch.indexOf('id'), 'SQLite', parse).unsafe, true)
})
