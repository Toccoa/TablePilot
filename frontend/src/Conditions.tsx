import type { Criteria } from './criteria'
export function Conditions({
  cols,
  q,
  set,
}: {
  cols: string[]
  q: Criteria
  set: (q: Criteria) => void
}) {
  return (
    <div className="criteria">
      <div className="flex">
        <select value={+q.any} onChange={(e) => set({ ...q, any: !!+e.target.value })}>
          <option value={0}>全部满足</option>
          <option value={1}>任一满足</option>
        </select>
        <div className="grow" />
        <button
          disabled={q.rules.length >= 8}
          onClick={() => set({ ...q, rules: [...q.rules, { column: 0, op: '包含', value: '' }] })}
        >
          ＋ 条件
        </button>
      </div>
      {q.rules.map((r, i) => {
        const edit = (v: Partial<typeof r>) =>
          set({ ...q, rules: q.rules.map((x, j) => (i === j ? { ...r, ...v } : x)) })
        return (
          <div className="flex" key={i}>
            <select value={r.column} onChange={(e) => edit({ column: +e.target.value })}>
              {cols.map((c, k) => (
                <option value={k} key={k}>
                  {k + 1} · {c}
                </option>
              ))}
            </select>
            <select value={r.op} onChange={(e) => edit({ op: e.target.value })}>
              {['包含', '=', '≠', '>', '≥', '<', '≤', '为空', '非空'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <input
              disabled={r.op.endsWith('空')}
              maxLength={1000}
              value={r.value}
              onChange={(e) => edit({ value: e.target.value })}
            />
            <button
              aria-label="移除条件"
              onClick={() => set({ ...q, rules: q.rules.filter((_, j) => i !== j) })}
            >
              ×
            </button>
          </div>
        )
      })}
    </div>
  )
}
