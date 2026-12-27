import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diffResults } from '../src/diffRows.ts'
import { relationships } from '../src/links.ts'
import { arrange, svgMap } from '../src/diagram.ts'
import { restore, snapshot } from '../src/recovery.ts'
test('strict key matching, renamed fields and exact numbers', () => {
  const a = {
    cols: ['id', 'n'],
    rows: [
      [1, null],
      [2, '9007199254740992'],
      [3, false],
    ],
  }
  const b = {
    cols: ['val', 'key'],
    rows: [
      ['9007199254740993', 2],
      [null, 1],
      [false, '3'],
    ],
  }
  const d = diffResults(a, b, 0, 1, 1, 0)
  assert.deepEqual(
    d.entries.map((r) => r.kind),
    ['相同', '已变化', '仅左侧', '仅右侧'],
  )
  for (const rows of [[[1], [1]], [[null]]]) assert.throws(() => diffResults({ ...a, rows }, b, 0, 1))
  assert.equal(diffResults(a, { ...a, cols: ['id', 'n', 'n'] }, 0, 0).pairs.length, 0)
})
test('saved split excludes file access, credentials and invalid split references', () => {
  const tabs = ['select 1', 'select 2', 'select password'].map((text, i) => ({
    source: 's',
    text,
    title: 'draft',
    id: 'query-' + i,
    file: { token: 'access', path: '/secretPath' },
  }))
  const split = { ids: ['query-1', 'query-0'], ratio: 58, vertical: true }
  const s = snapshot({ tabs, current: 'query-1', stars: [], history: [], width: 238, split })
  assert.doesNotMatch(s, /access|secretPath|password/)
  assert.deepEqual(restore(s).split, split)
  assert.equal(restore(s.replace('58', '95')).split, undefined)
  assert.equal(restore(s).tabs[0].auto, false)
})
test('metadata precedes inferred dependencies, ignores quoted literals', () => {
  const table = { name: 'orders', kind: 'table', detail: '' },
    v = { name: 'v', kind: 'view', detail: 'SELECT * FROM orders' },
    t = { name: 'fn', kind: 'function', detail: "SELECT 'from orders'" }
  const deps = relationships([table, v, t], { links: [], uses: [['v', 'orders']] })
  assert.equal(deps.get(v).get(table), '视图目录')
  assert.equal(deps.get(t), undefined)
  assert.equal(relationships([v, table], { links: [] }).get(v).get(table), '文本推测')
})
test('layout tolerates cycles, SVG escapes identifier text', () => {
  const nodes = ['a', 'b', '<script>&'].map((name) => ({
    obj: { name },
    fields: [{ name: 'id', type: 'int' }],
  }))
  const links = ['a', 'b'].map((table) => ({
    table,
    column: 'id',
    parent: table === 'a' ? 'b' : 'a',
    key: 'id',
  }))
  const r = arrange(nodes, links)
  assert.equal(new Set([...r.values()].map((p) => JSON.stringify(p))).size, 3)
  const svg = svgMap(nodes, links, (n) => r.get(n), 1024, 760)
  assert.match(svg, /&lt;script&gt;&amp;/)
  assert.doesNotMatch(svg, /<script>/)
  assert.equal(svg.match(/<path /g).length, 2)
})
