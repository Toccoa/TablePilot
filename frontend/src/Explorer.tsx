import { useEffect, useMemo, useState } from 'react'
import {
  Square,
  SquareCheck,
  Activity,
  Boxes,
  Network,
  Pause,
  Play,
  RefreshCw,
  Search,
  Table2,
  ArrowUpRight,
  Plus,
} from 'lucide-react'
import type { DBObject, Profile } from './data'
import { api, message } from './bridge'
import type { Attr } from './Relations'
import { ObjectEditor } from './ObjectEditor'
import { Design } from './Design'
import { Relations } from './Relations'
import type { Column } from './data'
import { MapView } from './MapView'
import { series, type Catalog, type Item, type Metrics } from './model'
import { Dialog, Icon, copy } from './ui'
import type { DesignReview } from './Design'
import { DatabaseFlow } from './DatabaseFlow'
import './horizon.css'
import { Dependencies } from './Dependencies'
const kinds: Record<string, string> = {
  table: '表',
  view: '视图',
  index: '索引',
  trigger: '触发器',
  function: '函数',
  procedure: '存储过程',
  sequence: '序列',
}
import { Versions } from './Versions'
import { GitBranch } from 'lucide-react'
export const tools = ['对象管理', 'ER 关系图', '性能监控', '结构版本', '数据库血缘']
const icons = [Boxes, Network, Activity, GitBranch, Network]
function Monitor({ p }: { p: Profile }) {
  const [list, samples] = useState<Metrics[]>([]),
    [paused, pause] = useState(false),
    [interval, period] = useState(5),
    [err, fail] = useState('')
  useEffect(() => {
    if (paused) return
    let live = true,
      timer = 0
    async function tick() {
      if (!document.hidden)
        try {
          const next = await api.metrics(p.id)
          if (live) {
            samples((l) => [...l.slice(-59), next])
            fail('')
          }
        } catch (e) {
          if (live) {
            fail(message(e))
            pause(true)
          }
        }
      if (live) timer = window.setTimeout(tick, interval * 1000)
    }
    void tick()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [p.id, interval, paused])
  return (
    <div className="observer">
      <div className="labBar">
        <i className={'dot ' + (paused ? '' : 'green')} />
        {paused ? '已暂停' : '采样中'} · {list.length} / 60 <div className="grow" />
        {list.length > 0 && new Date(list.at(-1)!.at).toLocaleTimeString()}
        <select aria-label="采样间隔" value={interval} onChange={(e) => period(+e.target.value)}>
          {[2, 5, 15, 30].map((n) => (
            <option key={n} value={n}>
              {n} 秒
            </option>
          ))}
        </select>
        <button className="textBtn toggleMonitor" onClick={() => pause(!paused)}>
          {paused ? <Play /> : <Pause />}
          {paused ? '继续' : '暂停'}
        </button>
      </div>
      {err && <div className="failure">{err}</div>}
      <div className="metricGrid">
        {series(p.kind, list).map(({ name, points, unit }) => {
          const valid = points.filter((v): v is number => v !== undefined && Number.isFinite(v))
          const max = Math.max(1, ...valid),
            last = points.at(-1)
          const path = points
            .map((v, i) =>
              v === undefined
                ? ''
                : (!i || points[i - 1] === undefined ? 'M' : 'L') +
                  (i * 290) / Math.max(10, points.length - 1) +
                  ' ' +
                  (47 - (44 * v) / max),
            )
            .join(' ')
          return (
            <div key={name} className="metric">
              <span>{name}</span>
              <b>
                {points.at(-1)?.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) ?? '—'}{' '}
                <small>{unit}</small>
              </b>
              <svg viewBox="0 0 290 50" preserveAspectRatio="none">
                <path
                  d={path}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
                {last !== undefined && (
                  <circle
                    fill="currentColor"
                    r="3"
                    cx={Math.max(
                      3,
                      Math.min(287, ((points.length - 1) * 290) / Math.max(10, points.length - 1)),
                    )}
                    cy={47 - (44 * last) / max}
                  />
                )}
              </svg>
            </div>
          )
        })}
      </div>
      <p className="hint">
        {p.kind === 'SQLite'
          ? 'SQLite 为本地文件，展示空间与客户端连接池。'
          : p.kind === 'MySQL'
            ? '全局状态计数包含监控本身的查询。'
            : '当前数据库统计，活动会话受账号可见范围限制。'}{' '}
        速率需两次采样。仅打开此页时采样，数据不落盘。
      </p>
    </div>
  )
}
export function Explorer({
  peers,
  p,
  objects,
  initial,
  close,
  open,
  create,
  refresh,
  renamed,
  notify,
}: {
  p: Profile
  peers: { p: Profile; schema: string }[]
  objects: DBObject[]
  initial: number
  close: () => void
  open: (obj: DBObject) => void
  create: () => void
  refresh: () => void
  renamed: (o: DBObject) => void
  notify: (s: string) => void
}) {
  const [editor, editing] = useState<{ item: Item; obj?: DBObject; cols: Column[]; action: string }>()
  const schemas = [...new Set(objects.map((o) => o.schema))],
    fallback = p.kind === 'SQLite' ? 'main' : p.kind === 'MySQL' ? p.db : 'public'
  if (!schemas.length) schemas.push(fallback)
  const [schema, choose] = useState(schemas.includes(fallback) ? fallback : schemas[0]),
    [tab, show] = useState(initial),
    [generation, bump] = useState(0)
  const [cat, set] = useState<Catalog>(),
    [err, fail] = useState(''),
    [search, filter] = useState(''),
    [kind, type] = useState(''),
    [index, pick] = useState(0)
  const [detail, text] = useState(''),
    [name, rename] = useState(''),
    [review, plan] = useState<DesignReview>(),
    [proof, confirm] = useState(''),
    [prod, verify] = useState(''),
    [busy, lock] = useState(false)
  const [attrs, describe] = useState<Attr[]>([]),
    [viewMode, asView] = useState(false),
    [keys, select] = useState<string[]>([])
  const tables = useMemo(() => objects.filter((o) => o.schema === schema), [objects, schema])
  const list = useMemo(() => {
    const items: Item[] = tables.map((t) => ({
      kind: t.view ? 'view' : 'table',
      name: t.name,
      owner: t.name,
      detail: t.view ? cat?.items.find((i) => i.kind === 'view' && i.name === t.name)?.detail || '' : '',
    }))
    items.push(...(cat?.items.filter((i) => i.kind !== 'view') ?? []))
    return items
  }, [tables, cat])
  const visible = list.filter(
    (i) =>
      (!kind || kind === i.kind) &&
      (i.name + ' ' + i.owner).toLowerCase().includes(search.toLowerCase()),
  )
  if (search) visible.sort((a, b) => Number(b.name === search) - Number(a.name === search))
  const current = visible[index] ?? visible[0],
    target = tables.find((t) => t.name === current?.owner)
  const production = p.env === '生产'
  function reset() {
    asView(false)
    select([])
    plan(undefined)
    confirm('')
    verify('')
    rename('')
    fail('')
  }
  useEffect(() => {
    if (tab === 2 || tab === 3) return
    let live = true
    set(undefined)
    fail('')
    api
      .catalog(p.id, schema)
      .then((c) => {
        if (live) set(c)
      })
      .catch((e) => {
        if (live) fail(message(e))
      })
    return () => {
      live = false
    }
  }, [p.id, schema, generation, tab === 2 || tab === 3])
  useEffect(() => {
    if (tab !== 0) return
    let live = true
    describe([])
    text(current?.detail ?? '')
    if (target && current?.kind === 'table') {
      text('正在读取…')
      api
        .attributes(p.id, target)
        .then((a) => {
          if (live) {
            describe(a)
            text(
              a
                .map(
                  (v) =>
                    (v.kind === 'column' ? '字段' : v.kind === 'index' ? '索引' : '外键') +
                    '  ' +
                    v.name +
                    '   ' +
                    v.detail,
                )
                .join('\n'),
            )
          }
        })
        .catch((e) => {
          if (live) text(message(e))
        })
    }
    return () => {
      live = false
    }
  }, [current, target, generation, tab])
  async function change() {
    if (!target || busy) return
    lock(true)
    fail('')
    try {
      if (!review) {
        plan(
          await api.previewDesign(p.id, {
            action: viewMode ? 'createView' : 'renameTable',
            keys,
            schema,
            table: target.name,
            name,
            column: '',
            fields: [],
          }),
        )
        return
      }
      await api.applyDesign(review.token, proof, prod)
      if (viewMode) {
        refresh()
        reset()
        bump(generation + 1)
        filter(name)
        type('view')
        pick(0)
        notify('已创建视图 ' + name)
        return
      }
      renamed(target)
      notify('已重命名为 ' + name + '，请检查引用旧表名的脚本')
    } catch (e) {
      reset()
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  async function editObject(action: string) {
    if (!current || busy) return
    lock(true)
    try {
      const cols = action !== 'source' && target ? await api.columns(p.id, target) : []
      editing({ item: current, obj: target, cols, action })
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  function exitEditor() {
    editing(undefined)
  }
  function updated() {
    exitEditor()
    refresh()
    reset()
    bump(generation + 1)
    notify('对象已更新，请刷新相关查询')
  }
  if (editor) {
    if (editor.action === 'design')
      return <Design source={p} obj={editor.obj} cols={editor.cols} close={exitEditor} done={updated} />
    if (editor.action === 'relations' && editor.obj)
      return (
        <Relations
          p={p}
          obj={editor.obj}
          objects={objects}
          cols={editor.cols}
          close={exitEditor}
          done={updated}
        />
      )
    return (
      <ObjectEditor
        p={p}
        schema={schema}
        item={editor.item}
        objects={objects}
        close={exitEditor}
        done={updated}
      />
    )
  }
  return (
    <Dialog
      title={p.name + '  ·  ' + p.env + '  /  ' + p.kind}
      wide
      close={review ? reset : close}
      busy={busy}
    >
      <div className="lab" inert={busy}>
        {!review ? (
          <>
            <div className="labBar labNav">
              <div className="segments">
                {tools.map((s, i) => {
                  const I = icons[i]
                  return (
                    <button
                      key={s}
                      className={tab === i ? 'on' : ''}
                      onClick={() => {
                        show(i)
                        reset()
                      }}
                    >
                      <I />
                      {s}
                    </button>
                  )
                })}
              </div>
              <div className="grow" />
              {tab !== 2 && (
                <>
                  <select
                    aria-label="Schema"
                    value={schema}
                    onChange={(e) => {
                      choose(e.target.value)
                      pick(0)
                      reset()
                    }}
                  >
                    {schemas.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <Icon
                    label="刷新对象目录"
                    onClick={() => {
                      refresh()
                      bump(generation + 1)
                      reset()
                    }}
                  >
                    <RefreshCw />
                  </Icon>
                </>
              )}
            </div>
            {cat?.partial && tab < 2 && <small>目录或依赖信息不完整，请检查对象数量和读取权限</small>}
            {tab === 4 ? (
              <DatabaseFlow
                key={JSON.stringify([p.id, schema, generation])}
                objects={objects}
                id={p.id}
                schema={schema}
                catalog={cat}
                items={list}
                seed={search || index ? current : undefined}
                jump={(x) => {
                  reset()
                  choose(x.schema)
                  type(x.kind)
                  filter(x.name)
                  pick(
                    Math.max(
                      0,
                      list
                        .filter((i) => i.kind === x.kind && i.name === x.name)
                        .findIndex((i) => i.owner === x.owner),
                    ),
                  )
                  show(0)
                }}
              />
            ) : tab === 3 ? (
              <Versions
                changed={refresh}
                peers={peers}
                key={JSON.stringify([p.id, schema, generation])}
                p={p}
                schema={schema}
              />
            ) : tab === 2 ? (
              <Monitor p={p} />
            ) : tab === 1 ? (
              <MapView
                key={JSON.stringify([schema, generation])}
                schema={schema}
                p={p}
                tables={tables}
                links={cat?.links ?? []}
                open={open}
              />
            ) : (
              <>
                <div className="labBar">
                  <Search />
                  <input
                    className="grow searchCatalog"
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault()
                        pick(
                          Math.max(
                            0,
                            Math.min(visible.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)),
                          ),
                        )
                        reset()
                        requestAnimationFrame(() =>
                          document
                            .querySelector('.catalogNav .chosen')
                            ?.scrollIntoView({ block: 'nearest' }),
                        )
                      }
                      if (e.key === 'Escape' && search) {
                        e.preventDefault()
                        e.stopPropagation()
                        filter('')
                        pick(0)
                      }
                    }}
                    placeholder="搜索名称或所属表"
                    value={search}
                    onChange={(e) => {
                      filter(e.target.value)
                      pick(0)
                      reset()
                    }}
                  />
                  <select
                    aria-label="对象类型"
                    value={kind}
                    onChange={(e) => {
                      type(e.target.value)
                      pick(0)
                      reset()
                    }}
                  >
                    <option value="">全部类型 · {list.length}</option>
                    {Object.keys(kinds)
                      .filter((k) => list.some((i) => i.kind === k))
                      .map((k) => (
                        <option value={k} key={k}>
                          {kinds[k]} · {list.filter((i) => i.kind === k).length}
                        </option>
                      ))}
                  </select>
                  <button className="textBtn" onClick={create}>
                    <Plus />
                    新建表
                  </button>
                </div>
                <div className="catalogBody">
                  <div className="catalogNav">
                    {visible.map((i, j) => (
                      <button
                        className={current === i ? 'chosen' : ''}
                        key={j}
                        onClick={() => {
                          pick(j)
                          reset()
                        }}
                      >
                        <span>{kinds[i.kind]}</span>
                        <b className="truncate" title={i.name}>
                          {i.name}
                        </b>
                      </button>
                    ))}
                  </div>
                  {current ? (
                    <div className="inspectObj">
                      <div className="labBar">
                        <Table2 />
                        <button
                          className="textBtn openFlow"
                          title="跟踪上游与下游"
                          onClick={() => {
                            filter(current.name)
                            type(current.kind)
                            pick(
                              Math.max(
                                0,
                                list
                                  .filter((i) => i.kind === current.kind && i.name === current.name)
                                  .indexOf(current),
                              ),
                            )
                            show(4)
                          }}
                        >
                          <Network />
                          血缘
                        </button>
                        <b className="truncate">
                          {schema}.{current.name}
                        </b>
                        <div className="grow" />
                        {current.kind === 'table' && (
                          <button className="textBtn" onClick={() => editObject('design')}>
                            编辑表
                          </button>
                        )}
                        {target && (current.kind === 'table' || current.kind === 'index') && (
                          <button className="textBtn" onClick={() => editObject('relations')}>
                            索引与外键
                          </button>
                        )}
                        {['view', 'function', 'procedure', 'trigger'].includes(current.kind) && (
                          <button
                            className="textBtn editDefinition"
                            onClick={() => editObject('source')}
                          >
                            编辑定义
                          </button>
                        )}
                        {target && (
                          <button className="textBtn openObject" onClick={() => open(target)}>
                            打开{current.owner !== current.name ? '所属表' : ''}
                            <ArrowUpRight />
                          </button>
                        )}
                      </div>
                      <small>
                        {kinds[current.kind]}{' '}
                        {current.owner && current.owner !== current.name ? ' · ' + current.owner : ''}{' '}
                        {detail ? '' : ' · 无可见定义'}
                      </small>
                      <Dependencies
                        key={JSON.stringify([schema, current.kind, current.name, current.owner])}
                        current={current}
                        items={list}
                        cat={cat}
                        jump={(item) => {
                          filter('')
                          type('')
                          pick(list.indexOf(item))
                          reset()
                        }}
                      />
                      {current.kind === 'table' && attrs.length ? (
                        <div className="attrTable">
                          {attrs
                            .filter((a) => !viewMode || a.kind === 'column')
                            .map((a) => (
                              <button
                                key={a.kind + '-' + a.name}
                                disabled={!viewMode}
                                className={keys.includes(a.name) ? 'marked' : ''}
                                onClick={() =>
                                  select(
                                    keys.includes(a.name)
                                      ? keys.filter((k) => k !== a.name)
                                      : [...keys, a.name],
                                  )
                                }
                              >
                                {viewMode ? (
                                  keys.includes(a.name) ? (
                                    <SquareCheck size={15} />
                                  ) : (
                                    <Square size={15} />
                                  )
                                ) : (
                                  <span>
                                    {a.kind === 'column' ? '字段' : a.kind === 'index' ? '索引' : '外键'}
                                  </span>
                                )}
                                <b>{a.name}</b>
                                <code>{a.detail}</code>
                              </button>
                            ))}
                        </div>
                      ) : (
                        <pre>{detail || '—'}</pre>
                      )}
                      <div className="labBar">
                        <button
                          className="textBtn"
                          disabled={!detail}
                          onClick={() => copy(detail, notify)}
                        >
                          复制详情
                        </button>
                        {target && (
                          <button className="textBtn" onClick={() => copy(target.sql, notify)}>
                            复制查询
                          </button>
                        )}
                        <div className="grow" />
                      </div>
                      {current.kind === 'table' && !(production && !p.allowProduction) && (
                        <div className="labBar renameLine">
                          <select
                            aria-label="表操作"
                            value={viewMode ? 'view' : 'rename'}
                            onChange={(e) => {
                              reset()
                              asView(e.target.value === 'view')
                            }}
                          >
                            <option value="rename">重命名表</option>
                            <option value="view">创建视图</option>
                          </select>
                          <input
                            className="grow renameObject"
                            placeholder={viewMode ? '勾选字段并输入视图名' : '输入新表名'}
                            value={name}
                            onChange={(e) => rename(e.target.value)}
                          />
                          <button
                            className="textBtn renamePreview"
                            disabled={!name || (viewMode && !keys.length)}
                            onClick={change}
                          >
                            {viewMode ? '预览视图' : '预览重命名'}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="empty">没有匹配的对象</div>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <div className="labReview">
            <h3>
              {viewMode ? '创建视图' : '重命名表'} · {schema}.{target?.name}
            </h3>
            <pre>{review.sql}</pre>
            <p className="danger">
              {viewMode
                ? '将独立创建视图，请核对可见字段和数据库默认权限。'
                : '独立提交，可能锁表并影响依赖的视图、脚本或应用。请先核对依赖并备份。'}
            </p>
            <label>
              输入原表名确认{' '}
              <input className="renameProof" value={proof} onChange={(e) => confirm(e.target.value)} />
            </label>
            {production && (
              <label>
                输入生产连接名 <input value={prod} onChange={(e) => verify(e.target.value)} />
              </label>
            )}
            <div className="labBar">
              <button onClick={reset}>返回</button>
              <div className="grow" />
              <button
                className="primary doRename"
                disabled={proof !== target?.name || (production && prod !== p.name)}
                onClick={change}
              >
                {viewMode ? '确认创建' : '确认重命名'}
              </button>
            </div>
          </div>
        )}
        {err && <div className="failure">{err}</div>}
      </div>
    </Dialog>
  )
}
