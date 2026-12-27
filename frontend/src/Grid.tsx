import { api, message as errorMessage } from './bridge'
import {
  Pin,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChartPie,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  Copy,
  Download,
  Filter,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  SquareTerminal,
  Table2,
  Terminal,
  X,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react'
import { Chart } from './Chart'
import { ListFilter } from 'lucide-react'
import { Conditions } from './Conditions'
import { accepts, compareRows, tsv, type Criteria, type Ordering } from './criteria'
import { toFile, type Result, type Value } from './data'
import { Dialog, FieldIcon, Icon, SelectMenu, copy } from './ui'

import { Pager, FilterButton } from './Paging'
import type { ServerPage } from './page'
type Props = {
  cacheOffset?: number
  active: boolean
  stream?: () => void
  server?: ServerPage
  feedback?: string
  data: Result
  name: string
  message?: string
  ms?: number
  expanded?: boolean
  expand?: () => void
  notify: (s: string) => void
  refresh?: () => void
  stale?: boolean
  running?: boolean
  error?: string
  hour?: string
  clearHour?: () => void
  limited?: boolean
}
function display(v: Value, key: string) {
  if (v === null) return <i className="null">NULL</i>
  if (key === 'status' && typeof v === 'string' && ['已支付', '待支付', '已退款', '已发货'].includes(v))
    return (
      <span className={'badge b' + ['已支付', '待支付', '已退款', '已发货'].indexOf(v)}>
        <i />
        {v}
      </span>
    )
  return String(v)
}
export function Grid({
  cacheOffset,
  active,
  stream,
  data,
  server,
  feedback,
  name,
  message,
  ms,
  expanded,
  expand,
  notify,
  refresh,
  stale,
  running,
  error,
  limited,
  hour,
  clearHour,
}: Props) {
  const cached = cacheOffset !== undefined
  const [search, setSearch] = useState(''),
    [find, setFind] = useState(false),
    [log, setLog] = useState(false),
    [orders, sortBy] = useState<Ordering[]>([]),
    [criteria, filterBy] = useState<Criteria>({ rules: [], any: false }),
    [draft, configure] = useState<Criteria>(),
    [size, setSize] = useState(cached ? 250 : 50),
    [page, setPage] = useState(0),
    [hidden, setHidden] = useState<number[]>([]),
    [sel, select] = useState<number[]>([]),
    [inspect, setInspect] = useState(false),
    [ex, setEx] = useState(false),
    [mode, setMode] = useState('CSV'),
    [where, setWhere] = useState(-1),
    [val, setVal] = useState('')
  const [scope, setScope] = useState<'results' | 'cell'>('results')
  const [pinned, pin] = useState(false)
  const [chart, setChart] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const { cols, rows } = data
  const visible = useMemo(() => cols.map((_, i) => i).filter((i) => !hidden.includes(i)), [cols, hidden])
  const matches = useMemo(() => {
    const matches: { row: Value[]; id: number }[] = []
    const time = cols.indexOf('created_at'),
      term = search.toLowerCase()
    for (let id = 0; id < rows.length; id++) {
      const row = rows[id]
      if (hour && !String(row[time]).startsWith(hour)) continue
      if (
        term &&
        !row.some(
          (v, k) =>
            (where < 0 || where === k) &&
            String(v ?? 'NULL')
              .toLowerCase()
              .includes(term),
        )
      )
        continue
      if (accepts(row, criteria)) matches.push({ row, id })
    }
    if (orders.length) matches.sort((a, b) => compareRows(a.row, b.row, orders))
    return matches
  }, [rows, cols, hour, search, where, orders, criteria])
  const count = matches.length,
    pages = Math.max(1, Math.ceil(count / size)),
    offset = server ? server.page.index * server.page.size : page * size
  const batch = useMemo(
    () =>
      server || (offset === 0 && size >= matches.length)
        ? matches
        : matches.slice(offset, offset + size),
    [!!server, matches, offset, size],
  )
  const virtual = batch.length > 64 || batch.length * visible.length > 2500
  const [windowRows, viewport] = useState({ from: 0, count: 32, height: 34 })
  const start = virtual ? Math.min(windowRows.from, Math.max(0, batch.length - windowRows.count)) : 0
  const end = virtual ? Math.min(batch.length, start + windowRows.count) : batch.length
  useLayoutEffect(() => {
    const el = scroll.current
    if (!active || !el || !virtual) return
    let frame = 0,
      lastTop = 0
    const measure = () => {
      frame = 0
      const h = el.querySelector('tr[data-index]')?.getBoundingClientRect().height
      if (!h || !el.clientHeight) return
      lastTop = el.scrollTop
      const from = Math.max(0, Math.floor(lastTop / h) - 6),
        count = Math.ceil(el.clientHeight / h) + 13
      viewport((old) =>
        old.from === from && old.count === count && old.height === h ? old : { from, count, height: h },
      )
    }
    const update = () => {
      // Render large jumps immediately, coalesce small wheel movements per frame.
      if (Math.abs(el.scrollTop - lastTop) >= el.clientHeight && el.clientHeight) {
        cancelAnimationFrame(frame)
        measure()
      } else if (!frame) frame = requestAnimationFrame(measure)
    }
    const observer = new ResizeObserver(update)
    observer.observe(el)
    const tr = el.querySelector('tr[data-index]')
    if (tr) observer.observe(tr)
    el.addEventListener('scroll', update, { passive: true })
    measure()
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', update)
      cancelAnimationFrame(frame)
    }
  }, [active, virtual, chart, log, error, batch.length, find, expanded, visible])
  function pad(n: number) {
    return n > 0 ? (
      <tr aria-hidden="true">
        <td
          style={{ height: n * windowRows.height, border: 0, padding: 0 }}
          colSpan={visible.length + 1}
        />
      </tr>
    ) : null
  }
  const targeted = useMemo(
    () =>
      !chart && !ex
        ? data
        : {
            cols: visible.map((i) => cols[i]),
            rows: matches.map((x) =>
              visible.length === cols.length ? x.row : visible.map((i) => x.row[i]),
            ),
          },
    [cols, matches, visible, chart, ex, data],
  )
  function cell(i: number, j: number) {
    return rows[i]?.[j]
  }
  const bounds = useMemo(() => {
    if (sel.length < 2) return
    const a = batch.findIndex((x) => x.id === (sel[2] ?? sel[0])),
      b = batch.findIndex((x) => x.id === sel[0]),
      c = visible.indexOf(sel[3] ?? sel[1]),
      d = visible.indexOf(sel[1])
    if (Math.min(a, b, c, d) < 0) return
    return { top: Math.min(a, b), bottom: Math.max(a, b), left: Math.min(c, d), right: Math.max(c, d) }
  }, [sel, batch, visible])
  function pick(id: number, j: number, extend: boolean) {
    select((old) => (extend && old.length ? [id, j, old[2] ?? old[0], old[3] ?? old[1]] : [id, j]))
  }
  function copyGrid() {
    const list = bounds ? batch.slice(bounds.top, bounds.bottom + 1) : matches
    const keys = bounds ? visible.slice(bounds.left, bounds.right + 1) : visible
    if (!list.length) return
    const lines = bounds ? [] : [tsv(keys.map((i) => cols[i]))]
    let n = 0
    for (const x of list) {
      const line = tsv(keys.map((i) => x.row[i]))
      n += line.length + 1
      if (n > 4000000) return notify('选区过大，请缩小范围或导出文件')
      lines.push(line)
    }
    copy(lines.join('\n'), notify)
  }
  function inspectCell(i: number, j: number) {
    select([i, j])
    setVal(String(cell(i, j) ?? 'NULL'))
    setInspect(true)
  }
  useLayoutEffect(() => {
    setPage(0)
    select([])
    if (scroll.current) scroll.current.scrollTop = 0
  }, [search, size, orders, criteria, hidden, where, hour])
  useEffect(() => {
    if (hour) setLog(false)
  }, [hour])
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
    select([])
  }, [page])
  const exported =
    scope === 'cell' && sel.length ? { cols: [cols[sel[1]]], rows: [[cell(sel[0], sel[1])]] } : targeted
  async function download() {
    try {
      if (await api.save(mode, toFile(exported, mode))) {
        setEx(false)
        notify('已导出 ' + exported.rows.length + ' 行')
      }
    } catch (e) {
      setEx(false)
      notify(errorMessage(e))
    }
  }
  return (
    <div className="gridPanel">
      <div className="gridHead flex">
        {refresh ? (
          <>
            <Icon label="刷新数据" onClick={refresh}>
              <RefreshCw />
            </Icon>
            <span className="muted">
              {name} · {rows.length} 行
            </span>
          </>
        ) : (
          <div className="resultTabs">
            <button
              className={!log && !chart ? 'chosen' : ''}
              onClick={() => {
                setLog(false)
                setChart(false)
              }}
            >
              <Table2 />
              {cached ? '本页结果' : '查询结果'} <span className="counter">{count}</span>
            </button>
            <button
              className={chart ? 'chosen' : ''}
              disabled={!cols.length}
              onClick={() => {
                setChart(true)
                setLog(false)
                select([])
              }}
            >
              <ChartPie />
              图表
            </button>
            <button
              className={log ? 'chosen' : ''}
              onClick={() => {
                setLog(true)
                setChart(false)
              }}
            >
              <Terminal />
              消息
            </button>
          </div>
        )}
        {ms !== undefined && !running && !error && (
          <span className="success">
            <CheckCircle2 size={14} />
            {ms} ms
          </span>
        )}
        {stale && <span className="muted stale">上次执行</span>}
        {limited && <span className="muted">结果已截断</span>}
        <div className="grow" />
        {visible.length > 1 && !log && !chart && !error && (
          <Icon
            className={'pinFirst ' + (pinned ? 'activePin' : '')}
            label={pinned ? '取消固定首列' : '固定首列'}
            onClick={() => pin(!pinned)}
          >
            <Pin size={14} />
          </Icon>
        )}
        {!server && !!cols.length && !log && !error && (
          <Icon label="高级筛选" className="advancedRules" onClick={() => configure(criteria)}>
            <ListFilter color={criteria.rules.length ? 'var(--tint)' : undefined} />
          </Icon>
        )}
        {draft && (
          <Dialog
            title={cached ? '高级筛选 · 仅本缓存页' : '高级筛选 · 已返回结果'}
            close={() => configure(undefined)}
          >
            <div className="body prism">
              <Conditions cols={cols} q={draft} set={configure} />
              <small>与关键词筛选同时生效。按住 Shift 点击表头可依次增加排序列。</small>
            </div>
            <footer>
              <button
                onClick={() => {
                  filterBy({ any: false, rules: [] })
                  sortBy([])
                  configure(undefined)
                }}
              >
                清除条件与排序
              </button>
              <div className="grow" />
              <button
                className="primary"
                onClick={() => {
                  filterBy(draft)
                  configure(undefined)
                }}
              >
                应用筛选
              </button>
            </footer>
          </Dialog>
        )}
        {server && <FilterButton server={server} />}
        {!!cols.length && !log && !error && (
          <>
            {!server && (
              <Icon
                label="筛选结果"
                className={find ? 'active' : ''}
                onClick={() => {
                  setFind(!find)
                  setSearch('')
                  setWhere(-1)
                }}
              >
                <Filter />
              </Icon>
            )}
            <SelectMenu
              label={
                <span title="显示或隐藏列" className="flex">
                  <Columns3 />
                </span>
              }
              items={cols.map((c, i) => [String(i), c, !hidden.includes(i)])}
              choose={(v) => {
                let i = Number(v)
                if (hidden.includes(i)) setHidden(hidden.filter((h) => h !== i))
                else if (visible.length > 1) setHidden([...hidden, i])
                else notify('请至少保留一列')
                select([])
              }}
            />
            <Icon label={sel.length ? '复制所选单元格' : '复制查询结果'} onClick={copyGrid}>
              <Copy />
            </Icon>
            <button
              className="textBtn"
              onClick={() => {
                setScope('results')
                setEx(true)
              }}
              disabled={!count}
            >
              <Download />
              {server || cached ? '导出本页' : '导出'}
            </button>
          </>
        )}
        {expand && (
          <>
            <span className="sep" />
            <Icon label={expanded ? '恢复编辑器' : '最大化结果'} onClick={expand}>
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Icon>
          </>
        )}
      </div>
      {!cols.length && !error && !log ? (
        <div className="empty blank">
          <SquareTerminal />
          {running ? feedback || '正在执行查询…' : feedback || '执行 SQL 后在此查看结果'}{' '}
          {!feedback && <kbd>⌘ / Ctrl + Enter</kbd>}
        </div>
      ) : log || error ? (
        <div className={'message ' + (error ? 'err' : '')}>
          <b>{error ? '执行失败' : running ? '正在查询…' : '执行消息'}</b>
          <pre>{error || message || '等待执行'}</pre>
          {server && (
            <button
              className="textBtn"
              disabled={server.busy}
              onClick={() =>
                server.change({ index: 0, size: 10, sort: '', desc: false, any: false, filters: [] })
              }
            >
              清除排序和筛选，加载前 10 行
            </button>
          )}
        </div>
      ) : (
        <>
          {hour && (
            <div className="hourHint flex">
              <button onClick={clearHour}>
                下单时间　{hour}:00 – {hour.slice(-2)}:59　·　{count} 行 <X />
              </button>
            </div>
          )}
          {find && (
            <div className="filters">
              <Search size={15} />
              <select value={where} onChange={(e) => setWhere(Number(e.target.value))}>
                <option value="-1">所有列</option>
                {cols.map((c, i) => (
                  <option value={i} key={i}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                autoFocus
                value={search}
                placeholder="输入关键词筛选结果…"
                onChange={(e) => setSearch(e.target.value)}
              />
              <Icon
                label="关闭筛选"
                onClick={() => {
                  setSearch('')
                  setFind(false)
                  setWhere(-1)
                }}
              >
                <X />
              </Icon>
            </div>
          )}
          {chart ? (
            <Chart key={visible.join()} {...targeted} />
          ) : (
            <>
              <div
                ref={scroll}
                className={'gridScroll' + (pinned ? ' keepFirst' : '')}
                aria-label="结果表格，方向键移动，Shift 扩展选区，回车查看"
                tabIndex={0}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'c') {
                    e.preventDefault()
                    copyGrid()
                    return
                  }
                  if (e.key === 'Escape') {
                    select([])
                    return
                  }
                  if (e.key === 'Enter' && sel.length) {
                    inspectCell(sel[0], sel[1])
                    return
                  }
                  if (
                    (!e.key.startsWith('Arrow') &&
                      !['Home', 'End', 'PageDown', 'PageUp'].includes(e.key)) ||
                    !batch.length ||
                    !visible.length ||
                    e.target !== e.currentTarget
                  )
                    return
                  e.preventDefault()
                  const r = batch.findIndex((x) => x.id === sel[0]),
                    c = visible.indexOf(sel[1])
                  const stride = Math.max(
                    1,
                    Math.floor((e.currentTarget.clientHeight - 35) / windowRows.height) - 1,
                  )
                  const i = Math.max(
                    0,
                    Math.min(
                      batch.length - 1,
                      (e.metaKey || e.ctrlKey) && e.key === 'Home'
                        ? 0
                        : (e.metaKey || e.ctrlKey) && e.key === 'End'
                          ? batch.length - 1
                          : Math.max(r, 0) +
                            Number(e.key === 'ArrowDown') -
                            Number(e.key === 'ArrowUp') +
                            stride * (Number(e.key === 'PageDown') - Number(e.key === 'PageUp')),
                    ),
                  )
                  const j = Math.max(
                    0,
                    Math.min(
                      visible.length - 1,
                      e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? visible.length - 1
                          : Math.max(0, c) +
                            Number(e.key === 'ArrowRight') -
                            Number(e.key === 'ArrowLeft'),
                    ),
                  )
                  pick(batch[i].id, visible[j], e.shiftKey)
                  const reveal = () =>
                    scroll.current
                      ?.querySelector('tr[data-index="' + i + '"]')
                      ?.children[j + 1].scrollIntoView({ block: 'nearest', inline: 'nearest' })
                  if (virtual && scroll.current && (i < start || i >= end)) {
                    scroll.current.scrollTop = i * windowRows.height
                    viewport((old) => ({ ...old, from: Math.max(0, i - 5) }))
                    requestAnimationFrame(reveal)
                  } else reveal()
                }}
              >
                <table
                  className={'dataGrid ' + (virtual ? 'virtualRows' : '')}
                  style={virtual ? { width: 54 + visible.length * 178 } : undefined}
                >
                  {virtual && (
                    <colgroup>
                      <col style={{ width: 54 }} />
                      {visible.map((i) => (
                        <col key={i} />
                      ))}
                    </colgroup>
                  )}
                  <thead>
                    <tr>
                      <th className="rowNum" onClick={() => select([])}>
                        #
                      </th>
                      {visible.map((j) => (
                        <th
                          key={j}
                          className={
                            (sel[1] === j ? 'currentColumn ' : '') + 'c_' + cols[j].replace(/\s/g, '_')
                          }
                          title={server ? undefined : 'Shift 点击追加排序'}
                          onClick={(e) => {
                            if (server) {
                              if (!server.busy)
                                server.change({
                                  ...server.page,
                                  index: 0,
                                  sort: cols[j],
                                  desc: server.page.sort === cols[j] && !server.page.desc,
                                })
                              return
                            }
                            const prev = orders.find((x) => x.column === j)
                            const item = { column: j, desc: prev ? !prev.desc : false }
                            sortBy(
                              !e.shiftKey
                                ? [item]
                                : prev
                                  ? orders.map((x) => (x === prev ? item : x))
                                  : [...orders, item],
                            )
                          }}
                        >
                          <div>
                            <FieldIcon name={cols[j]} type={data.types?.[j]} />
                            {cols[j]}
                            {orders.length > 1 && orders.some((x) => x.column === j) && (
                              <small>{orders.findIndex((x) => x.column === j) + 1}</small>
                            )}
                            {(
                              server ? server.page.sort === cols[j] : orders.some((x) => x.column === j)
                            ) ? (
                              (server ? server.page.desc : orders.find((x) => x.column === j)?.desc) ? (
                                <ArrowDown size={13} />
                              ) : (
                                <ArrowUp size={13} />
                              )
                            ) : (
                              <ArrowUpDown className="sort" size={12} />
                            )}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pad(active ? start : batch.length)}
                    {active &&
                      batch.slice(start, end).map(({ row, id }, i) => (
                        <tr data-index={start + i} key={id} className={sel[0] === id ? 'marked' : ''}>
                          <td className="rowNum">
                            {cached ? cacheOffset + id + 1 : offset + start + i + 1}
                          </td>
                          {visible.map((j, k) => (
                            <td
                              key={j}
                              onMouseEnter={(e) => {
                                if (e.buttons === 1 && sel.length) pick(id, j, true)
                              }}
                              onClick={(e) => {
                                if (e.detail === 0) pick(id, j, e.shiftKey)
                              }}
                              onMouseDown={(e) => {
                                if (e.button !== 0) return
                                e.preventDefault()
                                pick(id, j, e.shiftKey)
                                scroll.current?.focus({ preventScroll: true })
                              }}
                              onDoubleClick={() => inspectCell(id, j)}
                              className={
                                (bounds &&
                                start + i >= bounds.top &&
                                start + i <= bounds.bottom &&
                                k >= bounds.left &&
                                k <= bounds.right
                                  ? 'area '
                                  : '') +
                                (sel[0] === id && sel[1] === j ? 'selected ' : '') +
                                (/amount|price/.test(cols[j]) ? 'number ' : '') +
                                (/_at$/.test(cols[j]) ? 'timestamp' : '')
                              }
                              title={String(cell(id, j) ?? 'NULL')}
                            >
                              {display(cell(id, j), cols[j])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    {active && pad(batch.length - end)}
                  </tbody>
                </table>
                {!count && (
                  <div className="empty">
                    <Table2 />
                    没有匹配的记录
                  </div>
                )}
              </div>
              {cached ? null : server ? (
                <Pager server={server} count={count} />
              ) : (
                <div className="pager flex">
                  <span>
                    {count ? offset + 1 : 0} – {Math.min(count, offset + size)}{' '}
                    <span className="muted">/ {count} 行</span>
                  </span>
                  <span className="sep" />
                  <SelectMenu
                    align="up"
                    label={size === 10000 ? '连续滚动' : size + ' 行 / 页'}
                    items={[10, 25, 50, 100, 500, 10000].map((x) => [
                      String(x),
                      x === 10000 ? '连续滚动' : x + ' 行 / 页',
                      x === size,
                    ])}
                    choose={(s) => setSize(+s)}
                  />
                  <div className="grow" />
                  {sel.length > 0 && (
                    <span className="muted">
                      {bounds && sel.length > 2
                        ? bounds.bottom -
                          bounds.top +
                          1 +
                          ' 行 × ' +
                          (bounds.right - bounds.left + 1) +
                          ' 列'
                        : cols[sel[1]] + ' · 双击查看'}
                    </span>
                  )}
                  <Icon label="首页" disabled={!page} onClick={() => setPage(0)}>
                    <ChevronsLeft />
                  </Icon>
                  <Icon label="上一页" disabled={!page} onClick={() => setPage(page - 1)}>
                    <ChevronLeft />
                  </Icon>
                  <span className="pageIndex">{page + 1}</span>
                  <span className="muted">/ {pages}</span>
                  <Icon label="下一页" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>
                    <ChevronRight />
                  </Icon>
                  <Icon label="末页" disabled={page + 1 === pages} onClick={() => setPage(pages - 1)}>
                    <ChevronsRight />
                  </Icon>
                </div>
              )}
            </>
          )}
        </>
      )}
      {inspect && (
        <Dialog title={cols[sel[1]] + ' · 查看值'} close={() => setInspect(false)}>
          <div className="body">
            <textarea readOnly autoFocus value={val} />
          </div>
          <footer>
            <button onClick={() => copy(val, notify)}>复制</button>
            <div className="grow" />
            <button onClick={() => setInspect(false)}>关闭</button>
          </footer>
        </Dialog>
      )}
      {ex && (
        <Dialog title="导出数据" close={() => setEx(false)}>
          <div className="body">
            <p>
              {name}　·　{exported.rows.length} 行，{exported.cols.length} 列
            </p>
            {sel.length > 0 && (
              <div className="segments">
                <button className={scope === 'results' ? 'on' : ''} onClick={() => setScope('results')}>
                  当前筛选结果
                </button>
                <button className={scope === 'cell' ? 'on' : ''} onClick={() => setScope('cell')}>
                  选中单元格
                </button>
              </div>
            )}
            <p className="hint">
              仅导出当前已返回的数据。CSV 将空值留空并保护公式前缀。精确小数和超长整数按文本导出。
              {limited && '结果有截断，文件不含完整数据。'}
            </p>
            <div className="segments">
              {['CSV', 'JSON'].map((t) => (
                <button key={t} className={mode === t ? 'on' : ''} onClick={() => setMode(t)}>
                  {t}
                </button>
              ))}
            </div>
            <pre className="codeblock">
              {toFile({ ...exported, rows: exported.rows.slice(0, 3) }, mode)}
            </pre>
          </div>
          <footer>
            <button onClick={() => setEx(false)}>取消</button>
            {stream && (
              <button
                className="streamExport"
                onClick={() => {
                  setEx(false)
                  stream()
                }}
              >
                {server ? '导出全部匹配行' : '重新查询并全量导出'}
              </button>
            )}
            <button className="primary" onClick={download}>
              <Download />
              保存 {mode}
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  )
}
