export type Kind = 'MySQL' | 'PostgreSQL' | 'SQLite'
export type Profile = {
  ssh?: { host: string; port: number; user: string }
  allowProduction?: boolean
  id: string
  name: string
  kind: Kind
  db: string
  host: string
  port: number
  env: string
  user: string
  tls: boolean
  remember: boolean
  timeout: number
}
export type DBObject = { schema: string; name: string; view: boolean; sql: string }
export type Column = { name: string; type: string; nullable: boolean; primary: boolean; comment: string }
export type Connection = { profile: Profile; version: string }
export type SQLFile = { token: string; name: string; path: string; text: string; auto?: boolean }
export type Tab = {
  file?: SQLFile
  id: string
  source: string
  title: string
  text: string
  object?: DBObject
  auto?: boolean
  restored?: boolean
}
export type Value = string | number | boolean | null
export type Result = { cols: string[]; rows: Value[][]; types?: string[] }
export type Batch = Result & { done: boolean; ms: number; clipped: number; truncated: boolean }
export const query = `SELECT
    o.id AS order_id,
    c.name AS customer,
    o.product, o.amount, o.status, o.created_at
FROM orders o
JOIN customers c ON o.customer_id = c.id
WHERE o.amount >= 100
ORDER BY o.created_at DESC
LIMIT 100;`
export function toFile(data: Result, mode: string) {
  const keys: string[] = []
  data.cols.forEach((name) => {
    let key = name,
      n = 2
    while (keys.includes(key)) key = name + '_' + n++
    keys.push(key)
  })
  if (mode === 'JSON')
    return JSON.stringify(
      data.rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i]]))),
      null,
      2,
    )
  const quote = (v: Value) =>
    '"' +
    (typeof v === 'string' && /^[=+@\-\t\r]/.test(v) ? "'" : '') +
    String(v ?? '').replaceAll('"', '""') +
    '"'
  return '\ufeff' + [keys, ...data.rows].map((r) => r.map(quote).join(',')).join('\r\n')
}
export function seriesByHour(result: Result) {
  const time = result.cols.indexOf('created_at')
  const value = result.cols.indexOf('amount')
  if (time < 0 || value < 0) return []
  const sums = new Map<string, { amount: number; count: number }>()
  for (const row of result.rows) {
    const stamp = row[time],
      v = row[value]
    if (
      typeof stamp !== 'string' ||
      !/^\d{4}-\d\d-\d\d \d\d:/.test(stamp) ||
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < 0
    )
      return []
    const hour = stamp.slice(0, 13)
    const point = sums.get(hour) || { amount: 0, count: 0 }
    sums.set(hour, { amount: point.amount + v, count: point.count + 1 })
  }
  return [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([hour, values]) => ({ hour, ...values }))
}

const collator = new Intl.Collator('zh-CN', { numeric: true })
export function compareCells(a: Value, b: Value) {
  if (a === b) return 0
  if (a === null || b === null) return a === null ? -1 : 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const x = String(a),
    y = String(b)
  if (/^-?\d+(\.\d+)?$/.test(x) && /^-?\d+(\.\d+)?$/.test(y)) {
    const delta = Number(x) - Number(y)
    if (delta) return delta
    if (x.includes('.') || y.includes('.')) {
      const [ai, af = ''] = x.split('.'),
        [bi, bf = ''] = y.split('.')
      const width = Math.max(af.length, bf.length)
      return (
        (collator.compare(ai, bi) || af.padEnd(width, '0').localeCompare(bf.padEnd(width, '0'))) *
        (x.startsWith('-') ? -1 : 1)
      )
    }
    return collator.compare(x, y) * (x.startsWith('-') ? -1 : 1)
  }
  return collator.compare(x, y)
}
