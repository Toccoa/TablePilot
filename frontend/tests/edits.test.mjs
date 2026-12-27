import test from 'node:test'
import assert from 'node:assert/strict'
import { changes, setCell, toggleDelete } from '../src/changes.ts'
const snap = {
  columns: [{ primary: true }, { nullable: true }, { generated: true }],
  rows: [['1', 'A', 'a']],
}
test('immutable draft protects existing keys, generated values and restored cells', () => {
  const initial = {}
  assert.equal(setCell(snap, initial, 0, 0, '2'), initial)
  assert.equal(setCell(snap, initial, 0, 2, 'b'), initial)
  const edited = setCell(snap, initial, 0, 1, 'B')
  assert.deepEqual(setCell(snap, edited, 0, 1, 'A'), initial)
  assert.deepEqual(changes(edited), [{ row: 0, op: 'update', values: { 1: 'B' } }])
  const deleted = toggleDelete(edited, 0)
  assert.deepEqual(changes(deleted), [{ row: 0, op: 'delete', values: {} }])
  assert.deepEqual(toggleDelete(deleted, 0), edited)
})
test('new row distinguishes null, empty string, omitted fields and cancellation', () => {
  const added = { 1: { op: 'insert', row: 1, values: {} } }
  const withID = setCell(snap, added, 1, 0, '9007199254740993')
  const empty = setCell(snap, withID, 1, 1, '')
  assert.equal(changes(empty)[0].values[1], '')
  const nil = setCell(snap, empty, 1, 1, null)
  assert.equal(changes(nil)[0].values[1], null)
  assert.deepEqual(setCell(snap, nil, 1, 1, undefined), withID)
  assert.deepEqual(toggleDelete(nil, 1), {})
})
