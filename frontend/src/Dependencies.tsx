import { useMemo } from 'react'
import { relationships } from './links'
import type { Catalog, Item } from './model'
export function Dependencies({
  items,
  current,
  cat,
  jump,
}: {
  items: Item[]
  current: Item
  cat?: Catalog
  jump: (item: Item) => void
}) {
  const edges = useMemo(
    () => (cat ? relationships(items, cat) : new Map<Item, Map<Item, string>>()),
    [items, cat],
  )
  const out = [...(edges.get(current) ?? [])]
  const back = [...edges].flatMap(([i, m]) => (m.has(current) ? [[i, m.get(current)!] as const] : []))
  if (!cat) return null
  return (
    <details className="depends">
      <summary>
        对象依赖　<span>引用 {out.length}</span>　<span>被引用 {back.length}</span>
      </summary>
      <div>
        {[out, back].map((arr, i) => (
          <section key={i}>
            <b>{i ? '被以下对象引用' : '引用的对象'}</b>
            {arr.map(([item, reason], j) => (
              <button key={j} onClick={() => jump(item)}>
                <span className="truncate">{item.name}</span>
                <small>{reason}</small>
              </button>
            ))}
            {!arr.length && <small>暂无可见引用</small>}
          </section>
        ))}
      </div>
      <small>
        仅限当前 Schema。文本推测可能漏报或误报，动态 SQL 与不可见对象需另行检查。
        {cat.partial ? '目录不完整。' : ''}
      </small>
    </details>
  )
}
