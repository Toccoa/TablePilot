import type { Result, Value } from './data'
export type Captured = { data: Result; label: string; note: string }
export type DiffEntry = {
  key: Value
  kind: '仅左侧' | '仅右侧' | '已变化' | '相同'
  a?: Value[]
  b?: Value[]
}
export function diffResults(a: Result, b: Result, ka: number, kb: number, la = -1, lb = -1) {
  const index = (d: Result, k: number, side: string) => {
    const m = new Map<Value, Value[]>()
    for (const row of d.rows) {
      const key = row[k]
      if (key == null || m.has(key))
        throw Error(side + '关联键含 NULL 或重复值。请改选唯一列，或在 SQL 中生成唯一键。')
      m.set(key, row)
    }
    return m
  }
  const left = index(a, ka, '左侧'),
    right = index(b, kb, '右侧')
  const pairs: number[][] = []
  if (la >= 0 && lb >= 0) pairs.push([la, lb])
  else
    a.cols.forEach((name, i) => {
      const j = b.cols.indexOf(name)
      if (
        i !== ka &&
        j !== kb &&
        j >= 0 &&
        a.cols.lastIndexOf(name) === i &&
        b.cols.lastIndexOf(name) === j
      )
        pairs.push([i, j])
    })
  const entries: DiffEntry[] = []
  for (const [key, x] of left) {
    const y = right.get(key)
    entries.push({
      key,
      a: x,
      b: y,
      kind: !y ? '仅左侧' : pairs.some(([i, j]) => x[i] !== y[j]) ? '已变化' : '相同',
    })
  }
  for (const [key, y] of right) if (!left.has(key)) entries.push({ key, b: y, kind: '仅右侧' })
  return { pairs, entries }
}
