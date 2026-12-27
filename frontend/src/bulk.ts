import type { Draft, Snapshot } from './changes'
export type RecordRow = { line: number; cells: string[] }
export function suggest(snap: Snapshot, first: RecordRow, header: boolean, start: number) {
  return first.cells.map((v, i) => {
    const j = header ? snap.columns.findIndex((c) => c.name === v) : i + start
    return snap.columns[j] && !snap.columns[j].generated ? j : -2
  })
}
export function buildDraft(
  snap: Snapshot,
  original: Draft,
  data: RecordRow[],
  mapping: number[],
  targets: number[] | null,
  nulls: boolean,
) {
  const used = mapping.filter((j) => j >= 0)
  if (mapping.includes(-2)) throw Error('请为每一列选择目标字段或明确忽略')
  if (!used.length) throw Error('请至少映射一个字段')
  if (new Set(used).size !== used.length) throw Error('多个输入列指向同一字段，请检查映射')
  if (targets && targets.length < data.length)
    throw Error('从选中行起的可见记录不足，请减少行数或切换为新增')
  const next = { ...original },
    lines = new Map<number, number>()
  const first = Math.max(snap.rows.length - 1, ...Object.keys(original).map(Number)) + 1
  for (const [i, { line, cells }] of data.entries()) {
    if (cells.length !== mapping.length) throw Error('第 ' + line + ' 行列数不符')
    const row = targets ? targets[i] : first + i,
      old = next[row]
    if (targets && (!snap.rows[row] || old?.op === 'delete'))
      throw Error('第 ' + line + ' 行对应新增或待删除的记录，请重新选择范围')
    const values = { ...old?.values }
    for (const [k, j] of mapping.entries()) {
      if (j === -1) continue
      const c = snap.columns[j],
        value = nulls && cells[k] === '\\N' ? null : cells[k]
      if (!c || c.generated || (targets && c.primary))
        throw Error('第 ' + line + ' 行 · 第 ' + (k + 1) + ' 列指向受保护字段')
      if (value === null && (!c.nullable || c.primary))
        throw Error('第 ' + line + ' 行 · ' + c.name + ' 不能设为 NULL')
      if (targets && snap.rows[row][j] === value) delete values[j]
      else values[j] = value
    }
    if (targets && !Object.keys(values).length) delete next[row]
    else next[row] = { row, op: targets ? 'update' : 'insert', values }
    lines.set(row, line)
  }
  if (JSON.stringify(original) === JSON.stringify(next)) throw Error('内容与当前数据相同，无需变更')
  return { next, lines }
}
