import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDraft, suggest } from '../src/bulk.ts'
const snap = {
  rows: [
    ['1', 'old', 'c'],
    ['2', 'a', 'b'],
  ],
  columns: [
    { name: 'id', primary: true },
    { name: 'name' },
    { name: 'note', nullable: true },
    { name: 'auto', generated: true },
  ],
}
const input = [
  { line: 2, cells: ['', String.raw`\N`] },
  { line: 4, cells: ['=1+1', "O'Brien"] },
]
test('preserves exact values and existing edits in a single undoable batch', () => {
  const draft = { 1: { op: 'update', row: 1, values: { 2: 'pending' } } }
  const { next, lines } = buildDraft(snap, draft, input, [1, 2], [1, 0], true)
  assert.deepEqual(next[1].values, { 1: '', 2: null })
  assert.equal(lines.get(0), 4)
  assert.equal(next[0].values[2], "O'Brien")
  assert.equal(draft[1].values[2], 'pending')
  const insert = buildDraft(snap, draft, input, [1, 2], null, false).next
  assert.equal(insert[2].values[2], '\\N')
  assert.equal(insert[3].values[1], '=1+1')
  assert.equal(insert[1], draft[1])
})
test('mapping requires explicit choices and protects read-only cells and bounds', () => {
  assert.deepEqual(suggest(snap, { cells: ['note', 'auto', 'Name', 'name'] }, true, 0), [2, -2, -2, 1])
  assert.deepEqual(suggest(snap, input[0], false, 1), [1, 2])
  for (const mapping of [
    [1, 1],
    [0, 1],
    [1, 3],
    [-1, -1],
    [1, -2],
    [2, 1],
  ])
    assert.throws(() => buildDraft(snap, {}, input, mapping, [0, 1], true))
  assert.throws(() => buildDraft(snap, {}, input, [1, 2], [1], true))
  assert.throws(() =>
    buildDraft(snap, { 0: { op: 'delete', row: 0, values: {} } }, input, [1, 2], [0, 1], true),
  )
})
