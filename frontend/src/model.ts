import type { Column, DBObject, Kind } from './data'
export type Item = { kind: string; name: string; owner: string; detail: string }
export type Link = { table: string; column: string; parent: string; key: string; guess?: boolean }
export type Catalog = { uses?: [string, string][]; items: Item[]; links: Link[]; partial: boolean }
export type Metrics = { at: number; values: Record<string, number> }
export type Entity = { obj: DBObject; fields: Column[] }
export function edges(nodes: Entity[], links: Link[], suggest: boolean) {
  const tables = new Map(nodes.map((n) => [n.obj.name, n]))
  const out = links.filter((l) => tables.has(l.table) && tables.has(l.parent))
  if (suggest)
    for (const n of nodes)
      for (const f of n.fields) {
        if (!/_id$/i.test(f.name) || links.some((l) => l.table === n.obj.name && l.column === f.name))
          continue
        const root = f.name.slice(0, -3).toLowerCase()
        const matches = nodes.filter((t) =>
          [root, root + 's', root.replace(/y$/, 'ie') + 's'].includes(t.obj.name.toLowerCase()),
        )
        const parent = matches[0],
          keys = parent?.fields.filter((c) => c.primary)
        if (matches.length === 1 && keys?.length === 1 && keys[0].name.toLowerCase() === 'id')
          out.push({
            table: n.obj.name,
            column: f.name,
            parent: parent.obj.name,
            key: keys[0].name,
            guess: true,
          })
      }
  return out
}
export function rate(now: Metrics, prev: Metrics | undefined, key: string) {
  if (
    !prev ||
    prev.at >= now.at ||
    prev.values.reset !== now.values.reset ||
    now.values.Uptime < prev.values.Uptime
  )
    return
  const delta = now.values[key] - prev.values[key]
  return delta >= 0 ? (delta * 1000) / (now.at - prev.at) : undefined
}
export function series(kind: Kind, list: Metrics[]) {
  const read = (name: string, key: string, unit = '', perSecond = false) => ({
    name,
    unit,
    points: list.map((m, i) => (perSecond ? rate(m, list[i - 1], key) : m.values[key])),
  })
  const pool = [read('本地连接池', 'pool'), read('本地使用中', 'busy'), read('本地累计等待', 'wait')]
  if (kind === 'SQLite')
    return [read('总页数', 'pages'), read('空闲页', 'free'), read('每页大小', 'pageSize', 'B'), ...pool]
  if (kind === 'MySQL')
    return [
      read('语句速率', 'Questions', '次/s', true),
      read('已连接', 'Threads_connected'),
      read('运行线程', 'Threads_running'),
      read('慢查询累计', 'Slow_queries'),
      read('发送速率', 'Bytes_sent', 'B/s', true),
      read('接收速率', 'Bytes_received', 'B/s', true),
      read('行锁等待累计', 'Innodb_row_lock_waits'),
      ...pool,
    ]
  return [
    read('事务速率', 'transactions', '次/s', true),
    read('数据库连接', 'clients'),
    read('可见活跃会话', 'active'),
    read('磁盘读块', 'reads', '块/s', true),
    read('缓存命中', 'hits', '块/s', true),
    read('死锁累计', 'deadlocks'),
    read('临时文件累计', 'temp', 'B'),
    ...pool,
  ]
}
