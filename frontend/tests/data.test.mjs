import test from 'node:test'
import assert from 'node:assert/strict'
import { toFile, seriesByHour } from '../src/data.ts'
test('JSON preserves duplicate fields, integers, empty strings and NULL', () => {
  const file = toFile(
    { cols: ['id', 'id', 'id_2', 'id'], rows: [['9007199254740993', null, '', '123.4500']] },
    'JSON',
  )
  assert.deepEqual(JSON.parse(file), [
    { id: '9007199254740993', id_2: null, id_2_2: '', id_3: '123.4500' },
  ])
})
test('CSV escapes formulas, delimiters and quotes', () => {
  const file = toFile(
    {
      cols: ['code', 'value'],
      rows: [
        ['=1+2', 'x,"ok"'],
        [-3, null],
      ],
    },
    'CSV',
  )
  assert.equal(file, `\ufeff"code","value"\r\n"'=1+2","x,""ok"""\r\n"-3",""`)
})
test('hourly series groups by full date in ascending order', () => {
  const cols = ['amount', 'created_at']
  const rows = [
    [200, '2026-12-23 10:10'],
    [100, '2026-12-22 10:10'],
    [300, '2026-12-23 10:11'],
  ]
  assert.deepEqual(seriesByHour({ cols, rows }), [
    { hour: '2026-12-22 10', amount: 100, count: 1 },
    { hour: '2026-12-23 10', amount: 500, count: 2 },
  ])
})
import { compareCells } from '../src/data.ts'
test('numeric sorts respect decimals, negative numbers and long integers', () => {
  const items = ['9007199254740993', '0.11', '0.2', -1.2, -9, '9007199254740992', null]
  assert.deepEqual(items.sort(compareCells), [
    null,
    -9,
    -1.2,
    '0.11',
    '0.2',
    '9007199254740992',
    '9007199254740993',
  ])
})
