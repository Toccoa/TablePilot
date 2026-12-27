import type { Column } from './data'
export type EditColumn = Omit<Column, 'comment'> & { generated: boolean; defaulted: boolean }
export type Snapshot = { columns: EditColumn[]; rows: (string | null)[][]; more: boolean }
export type EditView = { token: string; data: Snapshot }
export type Change = {
  op: 'insert' | 'update' | 'delete'
  row: number
  values: Record<number, string | null>
}
export type Plan = {
  sql: string
  args: (string | null)[]
  change: Change
  before: (string | null)[] | null
}
export type Review = { id: string; statements: Plan[]; manual: boolean }
export type Outcome = {
  state: 'active' | 'failed' | 'unknown' | 'committed' | 'rolledback'
  message: string
  revision: string
  data?: Snapshot
}
export type Draft = Record<number, Change>

export function setCell(
  snap: Snapshot,
  draft: Draft,
  row: number,
  col: number,
  value: string | null | undefined,
): Draft {
  const c = snap.columns[col],
    old = draft[row],
    fresh = old?.op === 'insert'
  if (!c || c.generated || (!fresh && (c.primary || !snap.rows[row])) || old?.op === 'delete')
    return draft
  if (value === null && !c.nullable) return draft
  const values = { ...old?.values }
  if (value === undefined || (!fresh && value === snap.rows[row][col])) delete values[col]
  else values[col] = value
  const next = { ...draft }
  if (!fresh && !Object.keys(values).length) delete next[row]
  else next[row] = { row, op: fresh ? 'insert' : 'update', values }
  return next
}
export function toggleDelete(draft: Draft, row: number): Draft {
  const next = { ...draft },
    old = next[row]
  if (old?.op === 'insert') delete next[row]
  else if (old?.op === 'delete') {
    if (Object.keys(old.values).length) next[row] = { ...old, op: 'update' }
    else delete next[row]
  } else next[row] = { op: 'delete', row, values: old?.values || {} }
  return next
}
export function changes(draft: Draft): Change[] {
  return Object.values(draft).map((c) => (c.op === 'delete' ? { ...c, values: {} } : c))
}
