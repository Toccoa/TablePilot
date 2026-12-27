import type { Kind, Result } from './data'
export type Trace = {
  source: string
  sql: string
  ms: number
  rows: number
  at: number
  failed: boolean
}
export type NodeInfo = {
  label: string
  depth: number
  rows?: number
  cost?: number
  startup?: number
  note: string
  alert: string
}
export function nodes(kind: Kind, result: Result) {
  const list: NodeInfo[] = []
  const depths = new Map<number, number>(),
    indent: number[] = []
  const col = (key: string) => result.cols.findIndex((k) => k.toLowerCase() === key)
  for (const row of result.rows) {
    let label = '',
      depth = 0,
      note = '',
      rows: number | undefined,
      startup: number | undefined,
      cost: number | undefined
    if (kind === 'SQLite') {
      const parent = Number(row[1])
      depth = depths.get(parent) ?? 0
      depths.set(Number(row[0]), depth + 1)
      label = String(row[3] ?? row[0])
    } else if (kind === 'MySQL') {
      const value = (k: string) => String(row[col(k)] ?? '')
      label = (value('type') || value('select_type')) + ' · ' + value('table')
      note = [value('select_type'), value('key') && '索引 ' + value('key'), value('extra')]
        .filter(Boolean)
        .join(' · ')
      rows = value('rows') ? Number(value('rows')) : undefined
      depth = value('select_type').includes('SUBQUERY') ? 1 : 0
    } else {
      const t = String(row[0])
      const m = t.match(/cost=[\d.]+?\.\.([\d.]+) rows=(\d+)/)
      if (!m && list.length) {
        list[list.length - 1].note += ' ' + t.trim()
        continue
      }
      const space = t.search(/\S/)
      while (indent.length && space <= indent[indent.length - 1]) indent.pop()
      depth = indent.length
      indent.push(space)
      label = t
        .trim()
        .replace(/^->\s*/, '')
        .split('  (cost=')[0]
      if (m) {
        startup = Number(t.match(/cost=([0-9.]+?)\.\./)?.[1] ?? 0)
        cost = Number(m[1])
        rows = Number(m[2])
      }
    }
    const alert = /USING (?:COVERING )?INDEX/i.test(label)
      ? ''
      : /^(?:ALL\s|(?:Parallel )?Seq Scan|SCAN )/i.test(label)
        ? '扫描 · 核对选择性与索引'
        : /filesort|temp b-tree|using temporary|^Sort\b/i.test(label + ' ' + note)
          ? '排序或临时结构 · 核对排序字段'
          : rows && rows >= 10000
            ? '预计行数较多'
            : ''
    list.push({ label, depth, note, alert, cost, rows, startup })
  }
  return list
}
export function aggregate(history: Trace[], threshold: number) {
  const by = new Map<string, Trace[]>()
  for (const r of history) {
    if (r.failed) continue
    const pattern = r.sql
      .replace(/'(?:''|[^'])*'/g, '?')
      .replace(/\b\d+(?:\.\d+)?\b/g, '?')
      .replace(/\s+/g, ' ')
      .trim()
    const k = JSON.stringify([r.source, pattern])
    const list = by.get(k) ?? []
    list.push(r)
    by.set(k, list)
  }
  return [...by.values()]
    .map((list) => {
      const sorted = [...list].sort((a, b) => b.ms - a.ms)
      return {
        worst: sorted[0],
        count: list.length,
        slow: list.filter((r) => r.ms >= threshold).length,
        avg: Math.round(list.reduce((n, r) => n + r.ms, 0) / list.length),
        p95: sorted[Math.floor(list.length * 0.05)].ms,
      }
    })
    .filter((g) => g.slow)
    .sort((a, b) => b.worst.ms - a.worst.ms)
}

export function mysqlPlan(raw: string): { total?: number; items: NodeInfo[] } {
  const items: NodeInfo[] = []
  const num = (x: unknown) =>
    typeof x === 'number' || (typeof x === 'string' && x.trim())
      ? Number.isFinite(Number(x))
        ? Number(x)
        : undefined
      : undefined
  const doc = JSON.parse(raw)
  function visit(v: any, depth: number) {
    if (!v || typeof v !== 'object' || depth > 48 || items.length >= 1500) return
    const table = v.table_name,
      info = v.cost_info
    if (table || v.using_filesort || v.using_temporary_table) {
      const rows = num(v.rows_examined_per_scan)
      const cost = num(info?.prefix_cost ?? info?.sort_cost)
      const alert =
        v.using_filesort || v.using_temporary_table
          ? '排序或临时表 · 检查排序字段与复合索引'
          : v.access_type === 'ALL'
            ? '全表扫描 · 核对过滤条件与索引'
            : rows && rows >= 10000
              ? '预计访问行数较多'
              : ''
      items.push({
        label: table ? v.access_type + ' · ' + table : v.using_filesort ? '排序' : '临时表',
        depth,
        rows,
        cost,
        alert,
        note: [
          v.key && '索引 ' + v.key,
          v.filtered != null && '估计通过 ' + v.filtered + '%',
          info?.read_cost != null && '读取 ' + info.read_cost,
          info?.eval_cost != null && '计算 ' + info.eval_cost,
        ]
          .filter(Boolean)
          .join(' · '),
      })
    }
    for (const child of Object.values(v))
      visit(child, depth + Number(!!(table || v.using_filesort || v.using_temporary_table)))
  }
  visit(doc, 0)
  return { items, total: num(doc?.query_block?.cost_info?.query_cost) }
}
export function analyze(kind: Kind, r: Result) {
  let items = nodes(kind, r),
    total: number | undefined
  if (kind === 'PostgreSQL') total = items[0]?.cost
  if (kind === 'MySQL' && r.cols.length === 1) {
    try {
      const plan = mysqlPlan(String(r.rows[0]?.[0]))
      items = plan.items
      total = plan.total
    } catch {
      items = []
    }
  }
  const scans = items.filter(
    (n) =>
      /^(?:ALL\s|(?:Parallel )?Seq Scan|SCAN )/i.test(n.label) &&
      !/USING (?:COVERING )?INDEX/i.test(n.label),
  )
  const sorts = items.filter((n) =>
    /filesort|temp b-tree|using temporary|^Sort\b|^排序|^临时表/i.test(n.label + ' ' + n.note),
  )
  const focus = items
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.alert)
    .sort((a, b) => (b.n.cost ?? b.n.rows ?? 0) - (a.n.cost ?? a.n.rows ?? 0))
  return { items, scans: scans.length, sorts: sorts.length, focus, total }
}

export function planDelta(kind: Kind, previous: Result, current: Result) {
  const a = analyze(kind, previous),
    b = analyze(kind, current)
  const pct = a.total && b.total != null ? Math.round(100 * (b.total / a.total - 1)) : undefined
  const scans = b.scans - a.scans,
    sorts = b.sorts - a.sorts
  return { pct, scans, sorts, warning: (pct ?? 0) >= 20 || scans > 0 || sorts > 0 }
}
export function elapsedDelta(list: Trace[], sample: Trace) {
  const times = list
    .filter(
      (r) => !r.failed && r.source === sample.source && r.sql === sample.sql && r.rows === sample.rows,
    )
    .sort((a, b) => b.at - a.at)
    .slice(0, 6)
    .map((r) => r.ms)
  if (times.length < 6) return
  const median = (a: number[]) => a.sort((x, y) => x - y)[1]
  const recent = median(times.slice(0, 3)),
    prior = median(times.slice(3))
  const warning = recent - prior >= 50 && recent >= prior * 1.3
  return { recent, prior, warning }
}
