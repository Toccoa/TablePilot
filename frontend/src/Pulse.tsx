import { useId, useMemo, useState } from 'react'
import { AreaChart, ChartColumn, X } from 'lucide-react'
import { seriesByHour, type Result } from './data'
import { Icon, SelectMenu } from './ui'

export function Pulse({
  data,
  close,
  hour,
  chooseHour,
}: {
  data: Result
  close: () => void
  hour: string
  chooseHour: (s: string) => void
}) {
  const id = useId().replaceAll(':', '')
  const series = useMemo(() => seriesByHour(data), [data])
  const [metric, set] = useState('amount'),
    [bars, swap] = useState(false),
    [hover, pick] = useState<number | null>(null)
  const money = metric === 'amount'
  const amounts = series.map((p) => (money ? p.amount : p.count))
  const max = Math.max(...amounts, 1),
    total = amounts.reduce((sum, n) => sum + n, 0)
  const step = 300 / (series.length - 1)
  const points = amounts.map((a, i) => ({ x: step * i + 6, y: 94 - (a / max) * 85 }))
  const path = points
    .map(({ x, y }, i) =>
      i
        ? 'C' +
          (x - step * 0.54) +
          ',' +
          points[i - 1].y +
          ' ' +
          (x - step * 0.46) +
          ',' +
          y +
          ' ' +
          x +
          ',' +
          y
        : 'M' + x + ',' + y,
    )
    .join(' ')
  const selected = series.findIndex((p) => p.hour === hour)
  const i = hover ?? (selected === -1 ? points.length - 1 : selected),
    pt = points[i]
  const showTotal = hover === null && selected === -1
  const select = (i: number) => chooseHour(i === selected ? '' : series[i].hour)
  const indexAt = (x: number, element: HTMLDivElement) => {
    const b = element.getBoundingClientRect()
    return Math.min(
      points.length - 1,
      Math.max(0, Math.round((((x - b.left) / b.width) * 312 - 6) / step)),
    )
  }
  const label = (i: number) => series[i].hour.slice(-2) + ':00'
  return (
    <aside className="pulse" aria-label="查询结果的每小时趋势">
      <div className="pulseHead flex">
        <SelectMenu
          label={money ? '订单总额' : '订单数量'}
          align="left"
          items={[
            ['amount', '订单总额', money],
            ['count', '订单数量', !money],
          ]}
          choose={(v) => {
            set(v)
            pick(null)
          }}
        />
        <div className="grow" />
        <Icon label={bars ? '曲线图' : '柱状图'} onClick={() => swap(!bars)}>
          {bars ? <AreaChart /> : <ChartColumn />}
        </Icon>
        <Icon label="收起趋势" onClick={close}>
          <X />
        </Icon>
      </div>
      <div className="pulseValue">
        {money && <span>¥</span>}
        {(showTotal ? total : amounts[i]).toLocaleString('en-US', { maximumFractionDigits: 2 })}
        <small>{showTotal ? '按小时' : series[i].hour.slice(5) + ':00'}</small>
      </div>
      <div
        className="plot"
        tabIndex={0}
        role="button"
        aria-label="方向键查看每小时数值，回车筛选"
        title="单击筛选此小时，再次单击取消"
        onClick={(e) => select(indexAt(e.clientX, e.currentTarget))}
        onPointerMove={(e) => pick(indexAt(e.clientX, e.currentTarget))}
        onPointerLeave={() => pick(null)}
        onBlur={() => pick(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            select(i)
          }
          if (e.key === 'ArrowLeft') pick(Math.max(0, i - 1))
          if (e.key === 'ArrowRight') pick(Math.min(i + 1, points.length - 1))
          if (e.key === 'Escape') {
            pick(null)
            chooseHour('')
          }
        }}
      >
        <svg width="100%" height="100%" viewBox="0 0 312 100" preserveAspectRatio="none">
          <defs>
            <linearGradient id={id + 'area'} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="#148bff" stopOpacity=".34" />
              <stop offset=".72" stopColor="#4cb7ff" stopOpacity=".12" />
              <stop offset="1" stopColor="#5caeff" stopOpacity=".01" />
            </linearGradient>
            <linearGradient id={id + 'curve'}>
              <stop stopColor="#48bdff" />
              <stop offset=".54" stopColor="#167cff" />
              <stop offset="1" stopColor="var(--accent)" />
            </linearGradient>
          </defs>
          {[18, 54, 90].map((y) => (
            <path
              key={y}
              d={'M6 ' + y + 'H306'}
              stroke="var(--line)"
              strokeWidth=".75"
              strokeDasharray="3 4"
            />
          ))}
          {bars ? (
            points.map(({ x, y }, index) => (
              <rect
                key={x}
                x={x - Math.min(5, step * 0.36)}
                width={Math.min(10, step * 0.72)}
                y={y}
                height={100 - y}
                fill="var(--accent)"
                opacity={showTotal || index === i ? 1 : 0.4}
                rx="2.7"
              />
            ))
          ) : (
            <>
              <path d={path + ' V100 H6 Z'} fill={'url(#' + id + 'area)'} />
              <path
                d={path}
                stroke={'url(#' + id + 'curve)'}
                fill="none"
                strokeWidth="2.4"
                vectorEffect="non-scaling-stroke"
              />
              {!showTotal && (
                <path d={'M' + pt.x + ' 0V100'} stroke="var(--accent)" strokeDasharray="3 3" />
              )}
            </>
          )}
        </svg>
        {!bars && <i style={{ top: pt.y + '%', left: (pt.x / 312) * 100 + '%' }} />}
      </div>
      <div className="axis">
        {Array.from({ length: Math.min(series.length, 4) }, (_, k) => (
          <span key={k}>
            {label(Math.round((k * (series.length - 1)) / Math.min(3, series.length - 1)))}
          </span>
        ))}
      </div>
    </aside>
  )
}
