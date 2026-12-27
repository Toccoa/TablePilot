import { useState } from 'react'
import { ArrowUpRight, GitBranch } from 'lucide-react'
import type { resolveSymbol } from './symbols'
import './tide.css'
type Span = { from: number; to: number }
type Graph = ReturnType<typeof resolveSymbol>['graph']
export function LineageGraph({
  graph,
  text,
  jump,
}: {
  graph: Graph
  text: string
  jump: (s: Span) => void
}) {
  const [focus, select] = useState(0)
  const { nodes, links } = graph
  const label = (n: Graph['nodes'][number]) =>
    n.role === '表达式' && n.range ? text.slice(n.range.from, n.range.to).replace(/\s+/g, ' ') : n.label
  const max = Math.max(...nodes.map((x) => x.level))
  const groups = Array.from({ length: max + 1 }, (_, d) => nodes.filter((n) => n.level === d))
  const h = Math.max(...groups.map((x) => x.length)) * 72 + 22,
    w = (max + 1) * 203 - 15
  const pos = nodes.map((n) => ({
    x: 12 + (max - n.level) * 203,
    y: h / 2 + (groups[n.level].indexOf(n) - (groups[n.level].length - 1) / 2) * 72,
  }))
  const active = nodes[focus] || nodes[0]
  const related = new Set([focus])
  for (const e of links)
    if (e.target === focus || e.source === focus) {
      related.add(e.source)
      related.add(e.target)
    }
  return (
    <div className="fieldGraph lineageMap">
      <div className="flex">
        <GitBranch size={15} />
        <b>字段血缘</b>
        <small className="grow">
          {nodes.filter((x) => x.role === '字段').length} 个输入 · {links.length} 条依赖
          {links.some((l) => nodes[l.source].level <= nodes[l.target].level) ? ' · 虚线为回引' : ''}
          {graph.partial ? ' · 仅展示部分' : ''}
        </small>
        <small>选择节点查看表达式</small>
      </div>
      <div className="mapViewport">
        <div style={{ position: 'relative', width: w, height: h, margin: 'auto' }}>
          <svg width={w} height={h} aria-hidden="true">
            {links.map(({ source, target }, i) => {
              const a = pos[source],
                b = pos[target],
                back = a.x >= b.x
              const path = back
                ? 'M' +
                  (a.x + 81) +
                  ' ' +
                  (a.y - 22) +
                  ' C' +
                  (a.x + 81) +
                  ' ' +
                  (a.y - 51) +
                  ' ' +
                  (b.x + 81) +
                  ' ' +
                  (b.y - 51) +
                  ' ' +
                  (b.x + 81) +
                  ' ' +
                  (b.y - 22)
                : 'M' +
                  (a.x + 162) +
                  ' ' +
                  a.y +
                  ' C' +
                  (a.x + 188) +
                  ' ' +
                  a.y +
                  ' ' +
                  (b.x - 26) +
                  ' ' +
                  b.y +
                  ' ' +
                  b.x +
                  ' ' +
                  b.y
              const strong = source === focus || target === focus
              return (
                <path
                  key={i}
                  d={path}
                  fill="none"
                  stroke={back ? '#dc9041' : strong ? '#398cf3' : '#97aec7'}
                  strokeWidth={strong ? 1.8 : 1.25}
                  strokeDasharray={back ? '4 3' : undefined}
                  opacity={strong ? 1 : 0.58}
                />
              )
            })}
          </svg>
          {nodes.map((n) => (
            <button
              key={n.id}
              className={'mapNode ' + (n.id === focus ? 'focused' : '')}
              style={{
                left: pos[n.id].x,
                top: pos[n.id].y - 22,
                opacity: related.has(n.id) || !focus ? 1 : 0.64,
              }}
              onClick={() => select(n.id)}
              title={label(n)}
            >
              <small>
                {n.id === 0 ? '输出 · ' : ''}
                {n.role}
              </small>
              <span className="truncate">{label(n)}</span>
            </button>
          ))}
        </div>
      </div>
      {active.range && (
        <button className="mapCode" title="在 SQL 中定位" onClick={() => jump(active.range)}>
          <code className="truncate">{text.slice(active.range.from, active.range.to)}</code>
          <ArrowUpRight size={14} />
        </button>
      )}
    </div>
  )
}
