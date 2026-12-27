import { useState, useRef } from 'react'
import type { DBObject, Profile } from './data'
import type { Attr } from './Relations'
import type { Plan, EditColumn } from './changes'
import type { ConsoleReview } from './bridge'
import { Dialog } from './ui'
import { api, message } from './bridge'
export type Pair = {
  from: string
  to: string
  left: DBObject
  right: DBObject
  window?: { limit: number; after: string }
}
type Row = Pick<Plan, 'before' | 'change'> & { key: string }
export type Difference = {
  columns: EditColumn[]
  revision: string
  equal: number
  rows: Row[]
  first: string
  last: string
  count: number
  more: boolean
}
const labels = { insert: '新增', update: '更新', delete: '删除' }
const names = { column: '字段', index: '索引', foreign: '外键' }
const endpoint = (p: Profile) =>
  p.kind === 'SQLite' ? p.db : p.user + '@' + p.host + ':' + p.port + '/' + p.db
function compare(a: Attr[], b: Attr[]) {
  const key = (c: Attr) => JSON.stringify([c.kind, c.name])
  const left = new Map(a.map((c) => [key(c), c.detail])),
    right = new Map(b.map((c) => [key(c), c.detail]))
  return [...new Map([...a, ...b].map((c) => [key(c), c]))].map(([k, c]) => ({
    id: k,
    title: names[c.kind] + ' · ' + c.name,
    a: left.get(k),
    b: right.get(k),
  }))
}
export function Compare({
  source,
  obj,
  live,
  objects,
  close,
  done,
}: {
  source: Profile
  obj: DBObject
  live: Profile[]
  objects: Record<string, DBObject[]>
  close: () => void
  done: (s: string) => void
}) {
  const [id, connect] = useState(source.id),
    [target, select] = useState(''),
    [data, mode] = useState(false)
  const [schema, schemaDiff] = useState<ReturnType<typeof compare>>(),
    [diff, rows] = useState<Difference>(),
    [same, show] = useState(false)
  const [selected, pick] = useState<number[]>([]),
    [review, plan] = useState<ConsoleReview>(),
    [proof, confirm] = useState(''),
    [prod, verify] = useState(''),
    [remove, approve] = useState(false)
  const [error, fail] = useState(''),
    [busy, lock] = useState(false)
  const dest = live.find((p) => p.id === id)!
  const list = (objects[id] || []).filter(
    (o) => !o.view && !(id === source.id && o.schema === obj.schema && o.name === obj.name),
  )
  const key = (o: DBObject) => JSON.stringify([o.schema, o.name])
  const right = list.find((o) => key(o) === target)
  const deletion = !!review?.statements.some((s) => s.change.op === 'delete')
  const production = dest.env === '生产'
  const blocked = production && !dest.allowProduction
  const [limit, chunk] = useState(0),
    [trail, cursors] = useState(['']),
    [report, status] = useState(''),
    [progress, scanning] = useState('')
  const stop = useRef(false)
  function restart() {
    clear()
    cursors([''])
    status('')
  }
  function back() {
    plan(undefined)
    confirm('')
    verify('')
    approve(false)
    fail('')
  }
  function clear() {
    back()
    rows(undefined)
    schemaDiff(undefined)
    pick([])
  }
  async function run(which: 'compare' | 'preview' | 'apply' | 'seek', path = trail) {
    if (!right || busy) return
    const pair = { from: source.id, to: id, left: obj, right, window: { limit, after: path.at(-1)! } }
    lock(true)
    fail('')
    try {
      if (which === 'apply' && review) {
        await api.applySync(review.id, proof, prod, remove)
        if (limit) {
          const count = review.statements.length
          clear()
          status('已提交 ' + count + ' 行。重新比较本块后可继续。')
          return
        }
        done(
          '已同步 ' +
            review.statements.length +
            ' 行至 ' +
            dest.name +
            ' / ' +
            right.name +
            '，请刷新目标页',
        )
        return
      }
      if (which === 'preview' && diff) {
        plan(await api.previewSync(pair, diff.revision, selected))
        return
      }
      clear()
      if (data) {
        stop.current = false
        let cursorPath = path
        status('')
        for (let i = 0; i < 100; i++) {
          if (which === 'seek') scanning('检查第 ' + cursorPath.length + ' 块')
          const page = await api.compareRows(pair)
          cursors(cursorPath)
          if (stop.current || which !== 'seek' || page.rows.length || !page.more || i === 99) {
            rows(page)
            break
          }
          cursorPath = [...cursorPath, page.last]
          pair.window.after = page.last
        }
      } else {
        const [a, b] = await Promise.all([api.attributes(source.id, obj), api.attributes(id, right)])
        schemaDiff(compare(a, b))
      }
    } catch (e) {
      clear()
      fail(message(e))
    } finally {
      scanning('')
      lock(false)
    }
  }
  return (
    <Dialog
      wide
      busy={busy}
      title={review ? '同步前复核' : '表对比与同步'}
      close={review ? back : close}
    >
      <div className="body studio advanced" inert={busy}>
        <div className="reviewTarget">
          源 · {source.name} / {obj.schema}.{obj.name}
          <small>{endpoint(source)}</small>
        </div>
        <div className="reviewTarget">
          目标 · {dest.env} {dest.name} {right ? ' / ' + right.schema + '.' + right.name : ''}
          <small>{endpoint(dest)}</small>
        </div>
        {!review ? (
          <>
            <div className="flex">
              <select
                aria-label="目标连接"
                value={id}
                onChange={(e) => {
                  connect(e.target.value)
                  select('')
                  restart()
                }}
              >
                {live.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.env}
                  </option>
                ))}
              </select>
              <select
                className="grow compareTarget"
                aria-label="目标表"
                value={target}
                onChange={(e) => {
                  select(e.target.value)
                  restart()
                }}
              >
                <option value="">选择目标表</option>
                {list.map((o) => (
                  <option key={key(o)} value={key(o)}>
                    {o.schema}.{o.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex">
              <div className="segments">
                {['结构对比', '数据对比'].map((v, i) => (
                  <button
                    className={data === !!i ? 'on' : ''}
                    key={v}
                    onClick={() => {
                      mode(!!i)
                      restart()
                    }}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <div className="grow" />
              <button className="textBtn compareNow" disabled={!right} onClick={() => run('compare')}>
                {diff || schema ? '重新比较' : '开始比较'}
              </button>
            </div>
            {data ? (
              <>
                <div className="labBar chunkBar">
                  <select
                    aria-label="数据比较方式"
                    className="chunkSize"
                    value={limit}
                    onChange={(e) => {
                      chunk(+e.target.value)
                      restart()
                    }}
                  >
                    <option value="0">整表 · 500 行以内</option>
                    {[50, 100, 250, 500].map((n) => (
                      <option key={n} value={n}>
                        分块 · {n} 个主键
                      </option>
                    ))}
                  </select>
                  {limit > 0 && (
                    <>
                      <span>第 {trail.length} 块</span>
                      <b>
                        {diff?.count
                          ? diff.first + ' … ' + diff.last
                          : trail.length > 1
                            ? '主键 > ' + trail.at(-1)
                            : '从头开始'}
                      </b>
                      <div className="grow" />
                      <button
                        disabled={!!selected.length || trail.length === 1}
                        onClick={() => run('compare', [''])}
                      >
                        首块
                      </button>
                      <button
                        disabled={!!selected.length || trail.length === 1}
                        onClick={() => run('compare', trail.slice(0, -1))}
                      >
                        上一块
                      </button>
                      <button
                        disabled={!!selected.length || !diff?.more}
                        className="nextChunk"
                        onClick={() => run('compare', [...trail, diff!.last])}
                      >
                        下一块
                      </button>
                      <button
                        disabled={!!selected.length || !diff?.more}
                        className="textBtn"
                        onClick={() => run('seek', [...trail, diff!.last])}
                      >
                        下一处差异
                      </button>
                    </>
                  )}
                </div>
                <small>
                  {report ||
                    (limit
                      ? '限单列有符号整数主键。两端按同一主键范围读取，每块独立提交。下一处差异最多检查 100 块。'
                      : '按主键比较整表，限每表 500 行。')}{' '}
                  忽略浏览筛选，限同引擎、相同字段，仅写目标库。
                </small>
                {blocked && <small className="danger">此生产连接未授权写入，仅可查看差异。</small>}
                {diff && (
                  <>
                    <div className="flex">
                      <b>
                        {diff.equal} 相同 · {diff.rows.length} 差异
                      </b>
                      <div className="grow" />
                      <button
                        className="textBtn"
                        onClick={() =>
                          pick(diff.rows.flatMap((v, i) => (v.change.op === 'delete' ? [] : [i])))
                        }
                      >
                        选中新增与更新
                      </button>
                      <button className="textBtn" onClick={() => pick([])}>
                        清空
                      </button>
                    </div>
                    <div className="catalogList">
                      {diff.rows.map(({ key, change: c, before }, i) => (
                        <label className="flex" key={key}>
                          <input
                            type="checkbox"
                            checked={selected.includes(i)}
                            onChange={(e) =>
                              pick(e.target.checked ? [...selected, i] : selected.filter((n) => n !== i))
                            }
                          />
                          <div className="grow">
                            <b className={c.op === 'delete' ? 'danger' : ''}>
                              {labels[c.op]} · 主键 {key}
                            </b>
                            {diff.columns.map((col, j) =>
                              c.op === 'delete' || j in c.values ? (
                                <code key={j}>
                                  {col.name}　{before ? JSON.stringify(before[j]) : '—'} →{' '}
                                  {c.op === 'delete' ? '移除' : JSON.stringify(c.values[j])}
                                </code>
                              ) : null,
                            )}
                          </div>
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </>
            ) : schema ? (
              <>
                <label className="flex">
                  <input type="checkbox" checked={same} onChange={(e) => show(e.target.checked)} />
                  显示相同项 · {schema.filter((c) => c.a !== c.b).length} 项定义差异
                </label>
                <div className="catalogList">
                  {schema
                    .filter((c) => same || c.a !== c.b)
                    .map((c) => (
                      <div key={c.id}>
                        <b>{c.title}</b>
                        <code>源　{c.a ?? '不存在'}</code>
                        <code>目标　{c.b ?? '不存在'}</code>
                      </div>
                    ))}
                </div>
              </>
            ) : (
              <small>按名称比较字段、索引和外键的数据库定义，包含命名差异。不会自动修改表结构。</small>
            )}
          </>
        ) : (
          <>
            <b>
              {limit > 0 && '第 ' + trail.length + ' 块 · ' + diff?.first + ' … ' + diff?.last + ' · '}
              将对目标表执行 {review.statements.length} 行操作
            </b>
            <div className="catalogList">
              {review.statements.map((s, i) => (
                <div key={i}>
                  <code>{s.sql}</code>
                  <code>参数 {JSON.stringify(s.args)}</code>
                  {s.before && <code>原值 {JSON.stringify(s.before)}</code>}
                </div>
              ))}
            </div>
            <small>仅在目标库单独提交事务。请核对触发器和级联操作，提交后无法撤销。</small>
            {deletion && (
              <label className="danger flex">
                <input type="checkbox" checked={remove} onChange={(e) => approve(e.target.checked)} />
                确认删除仅目标表存在的选中记录
              </label>
            )}
            <label>
              输入目标表名 {right?.name}
              <input value={proof} onChange={(e) => confirm(e.target.value)} />
            </label>
            {production && (
              <label>
                输入生产连接名 {dest.name}
                <input value={prod} onChange={(e) => verify(e.target.value)} />
              </label>
            )}
          </>
        )}
        {error && <span className="failure">{error}</span>}
      </div>
      <footer>
        <button disabled={busy} onClick={review ? back : close}>
          {review ? '返回' : '关闭'}
        </button>
        <div className="grow" />
        {busy ? (
          progress ? (
            <>
              <span>{progress}</span>
              <button
                onClick={() => {
                  stop.current = true
                }}
              >
                本块后停止
              </button>
            </>
          ) : (
            '处理中…'
          )
        ) : review ? (
          <button
            className="primary applySync"
            disabled={
              proof !== right?.name || (production && prod !== dest.name) || (deletion && !remove)
            }
            onClick={() => run('apply')}
          >
            确认同步并提交
          </button>
        ) : (
          diff && (
            <button
              className="primary previewSync"
              disabled={blocked || !selected.length || selected.length > 500}
              onClick={() => run('preview')}
            >
              预览同步 SQL · {selected.length}
            </button>
          )
        )}
      </footer>
    </Dialog>
  )
}
