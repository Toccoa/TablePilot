import type { Catalog, Item } from './model'
export function relationships(items: Item[], cat: Catalog, schema?: string) {
  const edges = new Map<Item, Map<Item, string>>()
  const tables = new Map(items.filter((i) => ['table', 'view'].includes(i.kind)).map((i) => [i.name, i]))
  const byName = new Map<string, Item[]>()
  for (const i of items.filter((i) => ['table', 'view', 'procedure', 'function'].includes(i.kind))) {
    const n = i.name.split('(')[0].toLowerCase()
    byName.set(n, [...(byName.get(n) ?? []), i])
  }
  function add(x: Item | undefined, y: Item | undefined, reason: string) {
    if (!x || !y || x === y) return
    let m = edges.get(x)
    if (!m) {
      m = new Map()
      edges.set(x, m)
    }
    if (!m.has(y)) m.set(y, reason)
  }
  for (const l of cat.links) add(tables.get(l.table), tables.get(l.parent), '外键')
  for (const [v, t] of cat.uses ?? []) add(tables.get(v), tables.get(t), '视图目录')
  for (const x of items) {
    if (x.kind === 'trigger' || x.kind === 'index') add(x, tables.get(x.owner), '所属对象')
    if (!['view', 'trigger', 'procedure', 'function'].includes(x.kind)) continue
    const sql = x.detail.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    for (const m of sql.matchAll(
      /(?:\b(?:from|join|update|into|call|references)\s+|(?=[\w"]+\s*\())(?:["\x60\[]?([\w\u0080-\uffff]+)["\x60\]]?\s*\.\s*)?["\x60\[]?([\w\u0080-\uffff]+)/gi,
    )) {
      if (schema && m[1] && m[1] !== schema) continue
      const candidates = byName.get(m[2].toLowerCase())
      if (candidates?.length === 1) add(x, candidates[0], '文本推测')
    }
  }
  return edges
}
