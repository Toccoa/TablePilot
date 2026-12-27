import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Maximize2, Minus, Plus, KeyRound, Table2 } from 'lucide-react'
import type { DBObject, Profile } from './data'
import { api, message } from './bridge'
import { edges, type Entity, type Link } from './model'
import { arrange, svgMap } from './diagram'
import { Save, RotateCcw, Download, Workflow, Grid2x2 } from 'lucide-react'
import { layoutKey, readLayout } from './layout'
import { Icon } from './ui'
type Point = { x: number; y: number }
const width = 249,
  row = 24,
  header = 40
export function MapView({
  p,
  schema,
  tables,
  links,
  open,
}: {
  p: Profile
  schema: string
  tables: DBObject[]
  links: Link[]
  open: (o: DBObject) => void
}) {
  const storageKey = layoutKey(p.id, schema, import.meta.env.MODE === 'smoke')
  const [saved] = useState(() => readLayout(localStorage.getItem(storageKey)))
  const [status, report] = useState(saved ? '已恢复布局' : ''),
    [reset, ask] = useState(false)
  const [query, search] = useState(saved?.filter ?? ''),
    [page, turn] = useState(saved?.page ?? 0),
    [guess, suggest] = useState(saved?.guess ?? p.id === 'sample'),
    [compact, collapse] = useState(saved?.compact ?? false)
  const [nodes, load] = useState<Entity[]>([]),
    [error, fail] = useState(''),
    [loading, wait] = useState(true)
  const [pinned, move] = useState(new Map<string, Point>()),
    [active, focus] = useState(''),
    [zoom, scale] = useState(saved?.zoom ?? 0.9)
  const frame = useRef<HTMLDivElement>(null)
  const filtered = useMemo(
    () => tables.filter((o) => !o.view && o.name.toLowerCase().includes(query.toLowerCase())),
    [tables, query],
  )
  const initial = useRef(saved)
  const dirty = () => {
    ask(false)
    report('布局未保存')
  }
  useEffect(() => {
    if (!nodes.length || !initial.current) return
    const d = initial.current
    initial.current = undefined
    move(new Map(d.positions.filter(([name]) => nodes.some((n) => n.obj.name === name))))
    const id = requestAnimationFrame(() => frame.current?.scrollTo(d.left, d.top))
    return () => cancelAnimationFrame(id)
  }, [nodes])
  useEffect(() => {
    if (page > 0 && tables.length && page * 24 >= filtered.length) turn(0)
  }, [page, tables, filtered])
  function saveLayout() {
    try {
      const el = frame.current!
      const data = JSON.stringify({
        positions: items.map((n) => [n.obj.name, pos(n.obj.name)]),
        zoom,
        left: Math.max(0, el.scrollLeft),
        top: Math.max(0, el.scrollTop),
        guess,
        compact,
        page,
        filter: query,
      })
      if (!readLayout(data)) throw Error()
      localStorage.setItem(storageKey, data)
      report('布局已保存到本机')
      ask(false)
    } catch {
      report('保存失败，请检查本机存储或布局范围')
    }
  }
  function clearLayout() {
    try {
      localStorage.removeItem(storageKey)
    } catch {
      report('无法清除本机布局')
      ask(false)
      return
    }
    initial.current = undefined
    move(new Map())
    scale(0.9)
    turn(0)
    search('')
    suggest(p.id === 'sample')
    collapse(false)
    frame.current?.scrollTo(0, 0)
    ask(false)
    report('已重置布局')
  }
  useEffect(() => {
    let live = true
    const set = filtered.slice(page * 24, page * 24 + 24),
      results: Entity[] = []
    load([])
    wait(true)
    fail('')
    focus('')
    move(new Map())
    let i = 0
    async function worker() {
      while (live && i < set.length) {
        const index = i++,
          obj = set[index]
        results[index] = { obj, fields: await api.columns(p.id, obj) }
      }
    }
    const timer = setTimeout(
      () =>
        Promise.all([worker(), worker(), worker()])
          .then(() => {
            if (live) load(results)
          })
          .catch((e) => {
            if (live) fail(message(e))
          })
          .finally(() => {
            if (live) wait(false)
          }),
      160,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [p.id, filtered, page])
  const connections = useMemo(() => edges(nodes, links, guess), [nodes, links, guess])
  const items = useMemo(
    () =>
      !compact
        ? nodes
        : nodes.map((n) => ({
            ...n,
            fields: n.fields.filter(
              (f) =>
                f.primary ||
                connections.some(
                  (l) =>
                    (l.table === n.obj.name && l.column === f.name) ||
                    (l.parent === n.obj.name && l.key === f.name),
                ),
            ),
          })),
    [nodes, compact, connections],
  )
  const base = useMemo(() => arrange(items, connections), [items, connections])
  const pos = (name: string) => pinned.get(name) ?? base.get(name)!
  const w = Math.max(1, ...items.map((n) => pos(n.obj.name).x + width + 50)),
    h = Math.max(1, ...items.map((n) => pos(n.obj.name).y + header + n.fields.length * row + 28))
  function anchor(table: string, key: string) {
    const i = items.find((n) => n.obj.name === table)!.fields.findIndex((f) => f.name === key)
    const { x, y } = pos(table)
    return { x, y: y + (i < 0 ? header / 2 : header + row * (i + 0.5)) }
  }
  function organize(grid: boolean) {
    const map = arrange(items, connections, grid)
    const el = frame.current!
    const right = Math.max(...items.map((n) => map.get(n.obj.name)!.x + width + 58))
    const bottom = Math.max(
      ...items.map((n) => map.get(n.obj.name)!.y + header + row * n.fields.length + 32),
    )
    move(map)
    focus('')
    scale(Math.max(0.15, Math.min(1, el.clientWidth / right, el.clientHeight / bottom)))
    el.scrollTo(0, 0)
    dirty()
  }
  async function exportMap() {
    try {
      if (await api.save('SVG', svgMap(items, connections, pos, w, h))) report('已导出本页 SVG')
    } catch (e) {
      report(message(e))
    }
  }
  const related = new Set(
    connections.filter((l) => [l.table, l.parent].includes(active)).flatMap((l) => [l.table, l.parent]),
  )
  const drag = useRef<{ name: string; origin: Point; start: Point } | undefined>(undefined)
  return (
    <div className="diagram">
      <div className="labBar">
        <input
          aria-label="筛选图中表"
          placeholder="筛选表…"
          value={query}
          onChange={(e) => {
            dirty()
            search(e.target.value)
            turn(0)
          }}
        />
        <label>
          <input
            type="checkbox"
            checked={guess}
            onChange={(e) => {
              dirty()
              suggest(e.target.checked)
            }}
          />
          推测关联
        </label>
        <label>
          <input
            type="checkbox"
            checked={compact}
            onChange={(e) => {
              dirty()
              collapse(e.target.checked)
              move(new Map())
            }}
          />
          仅键列
        </label>
        <div className="grow" />
        <Icon
          label="按依赖自动布局"
          className="arrangeER"
          disabled={!items.length}
          onClick={() => organize(false)}
        >
          <Workflow />
        </Icon>
        <Icon label="均衡排列" disabled={!items.length} onClick={() => organize(true)}>
          <Grid2x2 />
        </Icon>
        <Icon label="导出本页 SVG" disabled={!items.length} onClick={exportMap}>
          <Download />
        </Icon>
        <button
          className="textBtn saveER"
          disabled={loading || !items.length}
          title="在本机保存当前连接和 Schema 的表位置、筛选及缩放"
          onClick={saveLayout}
        >
          <Save />
          保存布局
        </button>
        <Icon label="清除已保存的布局" onClick={() => ask(!reset)}>
          <RotateCcw />
        </Icon>
        <Icon
          label="缩小"
          onClick={() => {
            dirty()
            scale(Math.max(0.25, zoom - 0.1))
          }}
        >
          <Minus />
        </Icon>
        <button
          title="重新排列并恢复至 100%"
          onClick={() => {
            dirty()
            move(new Map())
            scale(1)
          }}
        >
          {Math.round(zoom * 100)}%
        </button>
        <Icon
          label="放大"
          onClick={() => {
            dirty()
            scale(Math.min(2, zoom + 0.1))
          }}
        >
          <Plus />
        </Icon>
        <Icon
          label="适应画布"
          onClick={() => {
            const el = frame.current!
            dirty()
            scale(Math.max(0.15, Math.min(1, el.clientWidth / w, el.clientHeight / h)))
          }}
        >
          <Maximize2 />
        </Icon>
      </div>
      <div
        className="canvasER"
        onWheel={() => {
          if (
            frame.current &&
            (frame.current.scrollHeight > frame.current.clientHeight ||
              frame.current.scrollWidth > frame.current.clientWidth)
          )
            dirty()
        }}
        ref={frame}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          const card = (e.target as HTMLElement).closest<HTMLElement>('[data-node]')
          const name = card?.dataset.node ?? ''
          focus(name)
          drag.current = {
            name,
            origin: name ? pos(name) : { x: e.currentTarget.scrollLeft, y: e.currentTarget.scrollTop },
            start: { x: e.clientX, y: e.clientY },
          }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !drag.current) return
          const { name, start, origin } = drag.current,
            dx = e.clientX - start.x,
            dy = e.clientY - start.y
          if (dx || dy) dirty()
          if (!name) {
            e.currentTarget.scrollTo(origin.x - dx, origin.y - dy)
            return
          }
          move(
            new Map(pinned).set(name, {
              x: Math.max(0, origin.x + dx / zoom),
              y: Math.max(0, origin.y + dy / zoom),
            }),
          )
        }}
        onLostPointerCapture={() => {
          drag.current = undefined
        }}
      >
        {loading || !items.length ? (
          <div className="empty">{loading ? '正在读取字段…' : error || '当前没有可绘制的表'}</div>
        ) : (
          <div style={{ width: w * zoom, height: h * zoom, overflow: 'hidden', margin: 'auto' }}>
            <div
              style={{
                position: 'relative',
                width: w,
                height: h,
                transform: 'scale(' + zoom + ')',
                transformOrigin: '0 0',
              }}
            >
              <svg width={w} height={h} className="erLinks">
                {connections.map((l, i) => {
                  const a = anchor(l.table, l.column),
                    b = anchor(l.parent, l.key)
                  const left = a.x <= b.x,
                    x = a.x + (left ? width : 0),
                    end = b.x + (left && a.x !== b.x ? 0 : width),
                    gap = (end - x) / 2
                  const path =
                    a.x === b.x
                      ? 'M ' +
                        x +
                        ' ' +
                        a.y +
                        ' C ' +
                        (x + 55) +
                        ' ' +
                        a.y +
                        ' ' +
                        (x + 55) +
                        ' ' +
                        b.y +
                        ' ' +
                        end +
                        ' ' +
                        b.y
                      : 'M ' +
                        x +
                        ' ' +
                        a.y +
                        ' C ' +
                        (x + gap) +
                        ' ' +
                        a.y +
                        ' ' +
                        (end - gap) +
                        ' ' +
                        b.y +
                        ' ' +
                        end +
                        ' ' +
                        b.y
                  return (
                    <g
                      key={i}
                      opacity={active && ![l.table, l.parent].includes(active) ? 0.18 : 1}
                      className={l.guess ? 'inferred' : ''}
                    >
                      <title>{l.table + '.' + l.column + ' → ' + l.parent + '.' + l.key}</title>
                      <path d={path} />
                      <circle cx={end} cy={b.y} r={4} />
                      <circle cx={x} cy={a.y} r={2} />
                    </g>
                  )
                })}
              </svg>
              {items.map(({ obj, fields }) => {
                const { x, y } = pos(obj.name)
                return (
                  <div
                    key={obj.name}
                    data-node={obj.name}
                    className={
                      'entity ' +
                      (active === obj.name ? 'chosen' : active && !related.has(obj.name) ? 'fade' : '')
                    }
                    style={{ left: x, top: y, width }}
                  >
                    <div className="erHead">
                      <Table2 />
                      <b className="truncate" title={obj.name}>
                        {obj.name}
                      </b>
                      <div className="grow" />
                      <Icon label={'打开 ' + obj.name} onClick={() => open(obj)}>
                        <ArrowUpRight />
                      </Icon>
                    </div>
                    {fields.map((f) => {
                      const rel = connections.filter((l) => l.table === obj.name && l.column === f.name)
                      return (
                        <div
                          key={f.name}
                          className="erRow"
                          title={
                            f.name +
                            ' · ' +
                            f.type +
                            rel
                              .map((l) => ' → ' + l.parent + '.' + l.key + (l.guess ? '（推测）' : ''))
                              .join('')
                          }
                        >
                          <span>
                            {f.primary ? <KeyRound /> : rel.length ? rel[0].guess ? '?' : 'FK' : ''}
                          </span>
                          <b className="truncate">{f.name}</b>
                          <small className="truncate">{f.type}</small>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
      <div className="labBar legend">
        {reset ? (
          <>
            <button className="danger clearER" onClick={clearLayout}>
              确认删除布局
            </button>
            <button onClick={() => ask(false)}>取消</button>
          </>
        ) : (
          <b className="erStatus">{status}</b>
        )}
        <span>实线 · 外键 {connections.filter((l) => !l.guess).length}</span>
        <span>虚线 · 推测 {connections.filter((l) => l.guess).length}</span>
        <div className="grow" />
        仅显示本页关联 · 拖动布局
        {filtered.length > 24 && (
          <>
            <button
              disabled={!page}
              onClick={() => {
                dirty()
                turn(page - 1)
              }}
            >
              上一页
            </button>
            {page + 1} / {Math.ceil(filtered.length / 24)}
            <button
              disabled={(page + 1) * 24 >= filtered.length}
              onClick={() => {
                dirty()
                turn(page + 1)
              }}
            >
              下一页
            </button>
          </>
        )}
      </div>
    </div>
  )
}
