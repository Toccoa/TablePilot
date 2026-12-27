import { test } from 'node:test'
import assert from 'node:assert/strict'
import { migration, scriptFor } from '../src/migrate.ts'
import { analyze } from '../src/diagnostics.ts'
import { loadProjects, projectOf, removeGroup } from '../src/groups.ts'

test('project removal unlinks folders and keeps unrelated connections', () => {
  const root = { id: 'g-p', name: 'project', parent: '' },
    folder = { id: 'g-f', name: 'folder', parent: 'g-p' }
  const d = loadProjects(
    JSON.stringify({ groups: [root, folder], selected: 'g-p', links: { a: 'g-f', b: 'g-p' } }),
  )
  assert.equal(projectOf(d, 'a'), root.id)
  assert.equal(removeGroup(d, folder).links.a, root.id)
  assert.deepEqual(removeGroup(d, root), { selected: '', groups: [], links: {} })
  assert.deepEqual(loadProjects(JSON.stringify({ ...d, groups: [folder] })).groups, [])
})
test('cost estimates stay engine-specific and cumulative nodes are never summed', () => {
  const pg = analyze('PostgreSQL', {
    cols: ['QUERY PLAN'],
    rows: [
      ['Sort  (cost=16.00..18.50 rows=5 width=4)'],
      [' -> Seq Scan on t  (cost=0.00..15.00 rows=5 width=4)'],
    ],
  })
  assert.equal(pg.total, 18.5)
  assert.equal(pg.items[0].startup, 16)
  assert.deepEqual([pg.scans, pg.sorts], [1, 1])
  const mysql = analyze('MySQL', {
    cols: ['EXPLAIN'],
    rows: [
      [
        JSON.stringify({
          query_block: {
            cost_info: { query_cost: '9.55' },
            ordering_operation: {
              using_filesort: true,
              table: {
                table_name: 'users',
                access_type: 'ALL',
                filtered: 80,
                rows_examined_per_scan: 500,
                cost_info: { prefix_cost: '4.00' },
              },
            },
          },
        }),
      ],
    ],
  })
  assert.equal(mysql.total, 9.55)
  assert.equal(mysql.items[1].cost, 4)
  assert.equal(mysql.items[1].rows, 500)
  assert.equal(mysql.scans, 1)
  assert.equal(
    analyze('SQLite', { cols: [], rows: [[1, 0, 0, 'SCAN t USING COVERING INDEX abc']] }).scans,
    0,
  )
  assert.equal(analyze('MySQL', { cols: ['EXPLAIN'], rows: [['{truncated']] }).total, undefined)
})
function shape(name, names) {
  return {
    name,
    view: false,
    columns: names.map((name) => ({ name, type: 'TEXT', nullable: true, primary: false, comment: '' })),
    body: '',
    attrs: names.map((name, i) => ({
      name,
      kind: 'column',
      detail: '#' + (i + 1) + ' TEXT',
      protected: true,
    })),
  }
}
test('migration respects direction, quotes names, omits destructive and untrusted statements', () => {
  const a = shape('orders', ['id']),
    b = shape('orders', ['id', 'col"x'])
  assert.equal(
    migration('SQLite', 'main', [a], [b])[0].sql,
    'ALTER TABLE "main"."orders" ADD COLUMN "col""x" TEXT;',
  )
  assert.equal(
    migration('MySQL', 'shop', [a], [b])[0].sql,
    'ALTER TABLE ' +
      String.fromCharCode(96) +
      'shop' +
      String.fromCharCode(96) +
      '.' +
      String.fromCharCode(96) +
      'orders' +
      String.fromCharCode(96) +
      ' ADD COLUMN ' +
      String.fromCharCode(96) +
      'col"x' +
      String.fromCharCode(96) +
      ' TEXT;',
  )
  assert.equal(migration('SQLite', 'main', [b], [a])[0].sql, '')
  assert.equal(migration('PostgreSQL', 'public', [], [b])[0].sql.startsWith('CREATE TABLE'), true)
  b.columns[1].type = 'TEXT); DROP TABLE orders; --'
  assert.equal(migration('SQLite', 'main', [a], [b])[0].sql, '')
  const dangerous = shape('a\nDROP TABLE users;', ['id'])
  const script = scriptFor(
    migration('SQLite', 'main', [dangerous], []),
    'SQLite',
    'main',
    'x\nDELETE FROM users;',
    'v2',
  )
  assert.ok(script.split('\n').every((line) => !line || line.startsWith('-- ')))
})
