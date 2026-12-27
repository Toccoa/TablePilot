import { relationships } from './links.ts'
import type { Catalog, Item } from './model'
import type { DBObject } from './data'
export type CatalogFlow = {
  partial: boolean
  edges: { fromSchema: string; from: string; schema: string; name: string; reason: string }[]
}
export type Entity = { schema: string; kind: string; name: string; id: string; owner: string }
export type Step = { node: Entity; depth: number; reason: string; path: string[] }
export function flowIndex(
  objects: DBObject[],
  schema: string,
  items: Item[],
  catalog: Catalog | undefined,
  flow: CatalogFlow,
  guess: boolean,
) {
  const nodes = new Map<string, Entity>(),
    up = new Map<string, Map<string, string>>(),
    down = new Map<string, Map<string, string>>()
  const key = (schema: string, name: string) => JSON.stringify([schema, name])
  for (const x of objects) {
    const id = key(x.schema, x.name)
    nodes.set(id, { ...x, id, owner: x.name, kind: x.view ? 'view' : 'table' })
  }
  const ident = (i: Item) =>
    ['table', 'view'].includes(i.kind)
      ? key(schema, i.name)
      : JSON.stringify([schema, i.kind, i.name, i.owner])
  for (const i of items) {
    const id = ident(i)
    if (!nodes.has(id)) nodes.set(id, { schema, id, kind: i.kind, name: i.name, owner: i.owner })
  }
  function put(m: typeof up, k: string, v: string, s: string) {
    if (!m.has(k)) m.set(k, new Map())
    if (!m.get(k)!.has(v)) m.get(k)!.set(v, s)
  }
  let missing = 0
  function edge(a: string, b: string, s: string) {
    if (!nodes.has(a) || !nodes.has(b)) {
      missing++
      return
    }
    put(up, b, a, s)
    put(down, a, b, s)
  }
  for (const x of flow.edges) edge(key(x.fromSchema, x.from), key(x.schema, x.name), x.reason)
  if (catalog)
    for (const [b, map] of relationships(items, catalog, schema))
      for (const [a, s] of map) if (guess || s !== '文本推测') edge(ident(a), ident(b), s)
  function walk(id: string, forward: boolean, depth: number) {
    const next = forward ? down : up,
      seen = new Set([id]),
      list: Step[] = []
    const q = [{ id, path: [id], inferred: false }]
    for (let i = 0; i < q.length; i++) {
      const here = q[i]
      if (here.path.length > depth) continue
      for (const [to, reason] of next.get(here.id) || []) {
        if (seen.has(to)) continue
        seen.add(to)
        const path = here.path.concat(to)
        const inferred = here.inferred || reason === '文本推测'
        list.push({
          node: nodes.get(to)!,
          depth: here.path.length,
          reason: inferred ? '文本推测' : reason,
          path,
        })
        q.push({ id: to, path, inferred })
      }
    }
    return list
  }
  return { nodes, walk, up, down, missing, key }
}
