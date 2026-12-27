import { compareCells, type Value } from './data.ts'
export type Condition = { column: number; op: string; value: string }
export type Criteria = { rules: Condition[]; any: boolean }
export type Ordering = { column: number; desc: boolean }
export function accepts(row: Value[], q: Criteria) {
  if (!q.rules.length) return true
  return q.rules[q.any ? 'some' : 'every'](({ column, op, value }) => {
    const v = row[column]
    if (op === '为空') return v === null
    if (op === '非空') return v !== null
    if (v === null) return false
    if (op === '包含') return String(v).toLowerCase().includes(value.toLowerCase())
    const n = compareCells(v, value)
    return op === '='
      ? n === 0
      : op === '≠'
        ? n !== 0
        : op === '>'
          ? n > 0
          : op === '<'
            ? n < 0
            : op === '≥'
              ? n >= 0
              : n <= 0
  })
}
export function compareRows(a: Value[], b: Value[], orders: Ordering[]) {
  for (const o of orders) {
    const n = compareCells(a[o.column], b[o.column])
    if (n) return o.desc ? -n : n
  }
  return 0
}
export function tsv(values: Value[]) {
  return values
    .map((v) => {
      const str = (typeof v === 'string' && /^\s*[=+@-]/.test(v) ? "'" : '') + String(v ?? 'NULL')
      return /[\r\n\t"]/.test(str) ? '"' + str.replaceAll('"', '""') + '"' : str
    })
    .join('\t')
}
