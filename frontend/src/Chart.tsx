import { useState } from 'react'
import type { Result } from './data'
const palette = [
  '#785ae8',
  '#42b995',
  '#6396ed',
  '#f0b35a',
  '#d27edb',
  '#36b6cb',
  '#e7828e',
  '#99ae76',
  '#8995ad',
]
export function Chart({ rows, cols }: Result) {
  const guess = cols.findIndex((k) => ['status', 'level', 'category', 'city'].includes(k))
  const [by, group] = useState(guess < 0 ? 0 : guess),
    [metric, setMetric] = useState(-1)
  const groups = new Map<string, number>()
  rows.forEach((row) => {
    const label = String(row[by] ?? 'NULL')
    groups.set(label, (groups.get(label) || 0) + (metric < 0 ? 1 : Number(row[metric] ?? 0)))
  })
  const pairs = [...groups].sort((a, b) => b[1] - a[1])
  const top = pairs.slice(0, 8)
  if (pairs.length > 8)
    top.push(['其他 ' + (pairs.length - 8) + ' 组', pairs.slice(8).reduce((n, p) => n + p[1], 0)])
  const color = (i: number) =>
    (
      ({ 已支付: '#36b68e', 待支付: '#ecae4d', 已发货: '#6396ed', 已退款: '#8995ad' }) as Record<
        string,
        string
      >
    )[top[i][0]] || palette[i]
  const sum = top.reduce((a, b) => a + b[1], 0)
  let start = 0
  const stops = top.map(([, value], i) => {
    const a = start
    start += (value / sum) * 100
    return color(i) + ' ' + a + '% ' + start + '%'
  })
  const format = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return (
    <div className="chart">
      <div className="flex chartTools">
        分组
        <select aria-label="分组" value={by} onChange={(e) => group(+e.target.value)}>
          {cols.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        指标
        <select aria-label="指标" value={metric} onChange={(e) => setMetric(+e.target.value)}>
          <option value="-1">记录数</option>
          {cols.map((c, i) =>
            rows.some((r) => typeof r[i] === 'number') &&
            rows.every((r) => r[i] === null || (typeof r[i] === 'number' && Number(r[i]) >= 0)) ? (
              <option value={i} key={i}>
                求和 · {c}
              </option>
            ) : null,
          )}
        </select>
        <div className="grow" />
        {rows.length} 行 · {pairs.length} 组
      </div>
      {sum > 0 ? (
        <div className="chartBody">
          <div className="donut" style={{ background: 'conic-gradient(' + stops.join(',') + ')' }}>
            <div>
              <b>{format(sum)}</b>
              {metric < 0 ? '记录总数' : cols[metric] + ' 总计'}
            </div>
          </div>
          <div className="bars">
            {top.map(([label, value], i) => (
              <div key={i} className="barRow">
                <span className="truncate" title={label}>
                  {label}
                </span>
                <span className="track">
                  <i style={{ width: (value / sum) * 100 + '%', background: color(i) }} />
                </span>
                <b>{format(value)}</b>
                <span className="muted">{((value / sum) * 100).toFixed(1)}%</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="empty">当前指标无可展示的数据</div>
      )}
    </div>
  )
}
