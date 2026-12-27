import { ImportDialog } from './ImportDialog'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  FileUp,
  ClipboardPaste,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileCode2,
  KeyRound,
  LockKeyhole,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { api, message } from './bridge'
import { DBIcon, Dialog, Icon } from './ui'
import {
  changes,
  setCell,
  toggleDelete,
  type Draft,
  type EditView,
  type Outcome,
  type Plan,
  type Review,
} from './changes'
import type { DBObject, Profile } from './data'

import { Pager, FilterButton } from './Paging'
import type { Page, ServerPage } from './page'
type Props = {
  page: Page
  onPage: (p: Page) => void
  view: EditView
  source: Profile
  obj: DBObject
  active: boolean
  close: () => void
  notify: (s: string) => void
  protect: (s: string) => void
}
const verbs = { insert: '新增', update: '修改', delete: '删除' }
const show = (v: string | null | undefined) =>
  v === null ? 'NULL' : v === undefined ? 'DEFAULT' : JSON.stringify(v)
function elapsed(start: number) {
  const seconds = Math.floor((Date.now() - start) / 1000)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
function Clock({ start }: { start: number }) {
  const [time, set] = useState(elapsed(start))
  useEffect(() => {
    const t = setInterval(() => set(elapsed(start)), 1000)
    return () => clearInterval(t)
  }, [start])
  return (
    <span className="flex txClock">
      <Clock3 size={14} />
      事务中 {time}
    </span>
  )
}
export function TableEditor({
  page: remote,
  onPage,
  view,
  source,
  obj,
  active,
  close,
  notify,
  protect,
}: Props) {
  const [paste, text] = useState('')
  const [snap, load] = useState(view.data),
    [draft, setDraft] = useState<Draft>({})
  const current = useRef<Draft>({}),
    past = useRef<Draft[]>([]),
    future = useRef<Draft[]>([])
  const [sel, select] = useState<[number, number]>([-1, -1]),
    [input, begin] = useState<{ row: number; col: number; initial: string }>()
  const [page, go] = useState(0),
    [filter, search] = useState(''),
    [changed, only] = useState(false)
  const [dialog, modal] = useState(''),
    [busy, working] = useState(false),
    [error, fail] = useState(''),
    [warning, warn] = useState('')
  const [manual, mode] = useState(true),
    [review, setReview] = useState<Review>(),
    [staged, stage] = useState<Plan[]>([])
  const [revision, revise] = useState(''),
    [since, start] = useState(0),
    [approval, approve] = useState(false),
    [name, confirm] = useState('')
  const [uncertain, freeze] = useState(false)
  const scroll = useRef<HTMLDivElement>(null),
    processing = useRef(false)
  const [r, c] = sel,
    cols = snap.columns,
    prod = source.env === '生产',
    tx = !!revision
  const target =
    source.env +
    ' · ' +
    source.name +
    ' / ' +
    (source.kind === 'SQLite' ? '' : source.db === obj.schema ? '' : source.db + ' / ') +
    obj.schema +
    '.' +
    obj.name
  const endpoint =
    source.kind === 'SQLite'
      ? source.db
      : source.user + '@' + source.host + ':' + source.port + ' / ' + source.db
  const list = changes(draft),
    added = list.filter((v) => v.op === 'insert').map((v) => v.row),
    count = list.length
  const rows = [...added, ...snap.rows.map((_, i) => i)].filter(
    (i) =>
      (!changed || draft[i]) &&
      (!filter ||
        snap.rows[i]?.some((v) => v?.toLowerCase().includes(filter.toLowerCase())) ||
        draft[i]?.op === 'insert'),
  )
  const chunk = count ? Math.max(50, remote.size) : remote.size,
    pages = Math.max(1, Math.ceil(rows.length / chunk)),
    index = Math.min(page, pages - 1),
    visible = rows.slice(index * chunk, index * chunk + chunk)
  const plans = dialog === 'commit' || dialog === 'history' ? staged : review?.statements || []
  const deleting = plans.some((p) => p.change.op === 'delete')
  const locked = busy || uncertain
  const canEdit = (row: number, col: number) =>
    !!cols[col] &&
    !cols[col].generated &&
    (!cols[col].primary || draft[row]?.op === 'insert') &&
    draft[row]?.op !== 'delete'
  const value = (row: number, col: number) =>
    draft[row] && col in draft[row].values ? draft[row].values[col] : snap.rows[row]?.[col]
  useEffect(() => {
    protect(uncertain ? '待复核' : tx ? '事务中' : count ? '草稿 ' + count : '编辑')
  }, [tx, count, uncertain])
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [index, filter, changed])
  useEffect(() => {
    if (!active) return
    function key(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || e.isComposing || locked) return
      if (!(e.metaKey || e.ctrlKey)) return
      const k = e.key.toLowerCase()
      if (k === 's') {
        e.preventDefault()
        ;(document.activeElement as HTMLElement)?.blur()
        void preview()
      } else if (!input && k === 'z' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        undo(e.shiftKey)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })
  function replace(next: Draft) {
    current.current = next
    setDraft(next)
    if (!Object.keys(next).length) {
      only(false)
      go(0)
    }
    fail('')
  }
  function change(next: Draft) {
    if (next === current.current || locked) return
    if (Object.keys(next).length + staged.length > 500) {
      fail('一个事务最多变更 500 行，请分批处理')
      return
    }
    past.current = [...past.current.slice(-59), current.current]
    future.current = []
    replace(next)
  }
  function undo(redo = false) {
    const from = redo ? future : past,
      to = redo ? past : future
    const next = from.current.pop()
    if (next) {
      to.current.push(current.current)
      replace(next)
      select([-1, -1])
    }
  }
  function edit(row: number, col: number) {
    if (locked) return
    select([row, col])
    if (!canEdit(row, col)) {
      notify(draft[row]?.op === 'delete' ? '请先恢复此行' : '已有主键和生成列不可修改')
      return
    }
    begin({ row, col, initial: value(row, col) ?? '' })
  }
  function add() {
    const id = Math.max(snap.rows.length - 1, ...Object.keys(current.current).map(Number)) + 1
    const col = cols.findIndex((k) => !k.generated && !k.defaulted)
    change({ ...current.current, [id]: { op: 'insert', row: id, values: {} } })
    search('')
    go(0)
    if (scroll.current) scroll.current.scrollTop = 0
    const j = col < 0 ? cols.findIndex((k) => !k.generated) : col
    select([id, j])
    if (j >= 0) begin({ row: id, col: j, initial: '' })
  }
  function save(row: number, col: number, v: string) {
    const orig = value(row, col)
    if (orig !== v && (v !== '' || orig != null)) change(setCell(snap, current.current, row, col, v))
    begin(undefined)
  }
  function focus(row: number, col: number) {
    select([row, col])
    scroll.current?.focus({ preventScroll: true })
    scroll.current
      ?.querySelector('[data-pos="' + row + '-' + col + '"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  function ask(s: string) {
    approve(false)
    confirm('')
    warn('')
    modal(s)
  }
  async function task(fn: () => Promise<void>) {
    if (processing.current) return
    processing.current = true
    working(true)
    fail('')
    warn('')
    try {
      await fn()
    } catch (e) {
      if (dialog) warn(message(e))
      else fail(message(e))
    } finally {
      processing.current = false
      working(false)
    }
  }
  const server: ServerPage = {
    page: remote,
    more: snap.more,
    columns: cols.map((c) => c.name),
    busy: locked || !!count || !!input,
    change: (p) => {
      if (locked || Object.keys(current.current).length || input) return
      void task(async () => {
        const data = await api.pageEdit(view.token, p)
        load(data)
        onPage(p)
        past.current = []
        future.current = []
        go(0)
        select([-1, -1])
        search('')
        only(false)
        if (scroll.current) scroll.current.scrollTop = 0
      })
    },
  }
  function preview() {
    const items = changes(current.current)
    if (!items.length) {
      notify('还没有待执行的变更')
      return
    }
    return task(async () => {
      const plan = await api.previewEdit(view.token, items, manual)
      setReview(plan)
      ask('preview')
    })
  }
  function outcome(out: Outcome) {
    modal('')
    if (out.state === 'failed') {
      fail(out.message)
      return
    }
    if (out.state === 'unknown' || (out.state === 'rolledback' && dialog !== 'rollback')) {
      freeze(true)
      fail(out.message)
      revise('')
      return
    }
    notify(out.message)
    if (out.state !== 'active') {
      close()
      return
    }
    if (!tx) start(Date.now())
    stage([...staged, ...review!.statements])
    revise(out.revision)
    load(out.data!)
    past.current = []
    future.current = []
    replace({})
    select([-1, -1])
    go(0)
    only(false)
    search('')
  }
  function dismiss() {
    if (dialog === 'preview' && review) void api.dismissPreview(view.token, review.id).catch(() => {})
    modal('')
  }
  function apply() {
    return task(async () => {
      const out =
        dialog === 'preview'
          ? await api.applyEdit(view.token, review!.id, name, approval)
          : await api.finishEdit(view.token, revision, dialog === 'commit', name)
      outcome(out)
    })
  }
  function leave() {
    if (tx) {
      notify('请先明确提交或回滚事务')
      return
    }
    if (Object.keys(current.current).length && dialog !== 'discard' && !uncertain) {
      ask('discard')
      return
    }
    return task(async () => {
      await api.closeEdit(view.token)
      close()
    })
  }
  const confirmAction = dialog === 'commit' ? '确认提交' : manual ? '执行到事务' : '执行并提交'
  return (
    <>
      <div className="tools flex editTitle">
        <button
          className="textBtn"
          disabled={busy || tx}
          onClick={leave}
          title={tx ? '请先提交或回滚' : '返回只读数据页'}
        >
          <ArrowLeft />
          {uncertain ? '返回复核' : '退出编辑'}
        </button>
        <span className="sep" />
        <DBIcon kind={source.kind} />
        <strong className={prod ? 'truncate failure' : 'truncate'} title={endpoint}>
          {target}
        </strong>
        <div className="grow" />
        {tx ? (
          <>
            <button
              className="inspectTx"
              title="查看事务内已执行的 SQL"
              disabled={busy}
              onClick={() => ask('history')}
            >
              <Clock start={since} />
            </button>
            <button className="textBtn danger" disabled={busy} onClick={() => ask('rollback')}>
              <RotateCcw />
              回滚
            </button>
            <button
              className="primary txCommit"
              disabled={busy || !!count || !!input}
              title={count ? '请先处理本地草稿' : '核对所有批次'}
              onClick={() => {
                if (!Object.keys(current.current).length) ask('commit')
              }}
            >
              提交事务 · {staged.length}
            </button>
          </>
        ) : (
          <div className="segments">
            <button disabled={locked} className={manual ? 'on' : ''} onClick={() => mode(true)}>
              手动事务
            </button>
            <button disabled={locked} className={!manual ? 'on' : ''} onClick={() => mode(false)}>
              直接提交
            </button>
          </div>
        )}
      </div>
      <div className="gridPanel editPanel" inert={locked}>
        <div className="gridHead flex">
          <button className="textBtn addRow" onClick={add} disabled={count + staged.length >= 500}>
            <Plus />
            新增行
          </button>
          <button
            className="textBtn removeRow"
            disabled={r < 0}
            onClick={() => {
              change(toggleDelete(current.current, r))
              if (draft[r]?.op === 'insert') select([-1, -1])
            }}
          >
            <Trash2 />
            {draft[r]?.op === 'delete' ? '恢复行' : draft[r]?.op === 'insert' ? '移除新行' : '删除行'}
          </button>
          <button
            className="textBtn bulkPaste"
            title="批量粘贴 · ⌘ / Ctrl + V"
            onClick={() => {
              text('')
              ask('paste')
            }}
          >
            <ClipboardPaste />
            粘贴
          </button>
          <button className="textBtn importCSV" title="将 CSV 作为新增行导入" onClick={() => ask('csv')}>
            <FileUp />
            导入 CSV
          </button>
          <span className="sep" />
          <Icon label="撤销" disabled={!past.current.length} onClick={() => undo()}>
            <Undo2 />
          </Icon>
          <Icon label="重做" disabled={!future.current.length} onClick={() => undo(true)}>
            <Redo2 />
          </Icon>
          <button
            className="textBtn"
            title="将选中字段设为 SQL NULL"
            disabled={r < 0 || !canEdit(r, c) || !cols[c]?.nullable}
            onClick={() => change(setCell(snap, current.current, r, c, null))}
          >
            NULL
          </button>
          <button
            className="textBtn"
            title="写入长度为零的字符串"
            disabled={r < 0 || !canEdit(r, c)}
            onClick={() => change(setCell(snap, current.current, r, c, ''))}
          >
            空串
          </button>
          <Icon
            label="恢复此单元格原值或默认值"
            disabled={r < 0 || !draft[r] || !(c in draft[r].values) || !canEdit(r, c)}
            onClick={() => change(setCell(snap, current.current, r, c, undefined))}
          >
            <RotateCcw />
          </Icon>
          <div className="grow" />
          <FilterButton server={server} />
          <label className="editFilter flex">
            <Search />
            <input
              aria-label="筛选编辑行"
              placeholder="搜索本页原值"
              value={filter}
              onChange={(e) => {
                search(e.target.value)
                go(0)
                select([-1, -1])
              }}
            />
          </label>
        </div>
        <div
          className="gridScroll"
          tabIndex={0}
          ref={scroll}
          onPaste={(e) => {
            if (input || locked || dialog || e.target instanceof HTMLTextAreaElement) return
            e.preventDefault()
            text(e.clipboardData.getData('text/plain'))
            ask('paste')
          }}
          onKeyDown={(e) => {
            if (input || e.nativeEvent.isComposing || !visible.length) return
            if ((e.key === 'Enter' || e.key === 'F2') && r >= 0) {
              e.preventDefault()
              edit(r, c)
              return
            }
            if (!e.key.startsWith('Arrow')) return
            e.preventDefault()
            const i = Math.max(
              0,
              Math.min(
                visible.length - 1,
                visible.indexOf(r) + Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'),
              ),
            )
            focus(
              visible[i],
              Math.max(
                0,
                Math.min(
                  cols.length - 1,
                  c + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'),
                ),
              ),
            )
          }}
        >
          <table className="dataGrid writeGrid">
            <thead>
              <tr>
                <th className="rowNum">#</th>
                {cols.map((col) => (
                  <th
                    key={col.name}
                    onClick={() => {
                      if (!server.busy)
                        server.change({
                          ...remote,
                          index: 0,
                          sort: col.name,
                          desc: remote.sort === col.name && !remote.desc,
                        })
                    }}
                    title={
                      col.type +
                      (col.primary ? ' · 主键' : col.generated ? ' · 自动生成' : '') +
                      (col.nullable ? ' · 可空' : ' · 非空')
                    }
                  >
                    <div>
                      {col.primary ? (
                        <KeyRound size={14} color="var(--gold)" />
                      ) : col.generated ? (
                        <LockKeyhole size={14} />
                      ) : null}
                      {col.name}
                      {remote.sort === col.name ? (remote.desc ? ' ↓' : ' ↑') : ''}
                      {!col.nullable && !col.generated && !col.defaulted && (
                        <span className="requiredMark">*</span>
                      )}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => {
                const ch = draft[i]
                return (
                  <tr key={i} className={(ch?.op || '') + (i === r ? ' marked' : '')}>
                    <td className="rowNum" onClick={() => focus(i, 0)}>
                      {ch?.op === 'insert'
                        ? '+' + (i + 1)
                        : ch?.op === 'delete'
                          ? '−'
                          : remote.index * remote.size + i + 1}
                    </td>
                    {cols.map((col, j) => {
                      const v = value(i, j),
                        editing = input?.row === i && input.col === j,
                        dirty = ch && j in ch.values
                      return (
                        <td
                          key={j}
                          data-pos={i + '-' + j}
                          className={
                            (r === i && c === j ? 'selected ' : '') +
                            (dirty ? 'modified ' : '') +
                            (editing ? 'inEdit ' : '') +
                            (!canEdit(i, j) ? 'fixed' : '')
                          }
                          title={
                            dirty
                              ? '原值 ' + show(snap.rows[i]?.[j])
                              : col.generated
                                ? '自动生成'
                                : col.primary && i < snap.rows.length
                                  ? '已有主键不可修改'
                                  : (v ?? '')
                          }
                          onClick={() => {
                            if (!editing) focus(i, j)
                          }}
                          onDoubleClick={() => {
                            if (!editing) edit(i, j)
                          }}
                        >
                          {editing ? (
                            <textarea
                              autoFocus
                              rows={1}
                              aria-label={'编辑 ' + col.name}
                              defaultValue={input.initial}
                              onFocus={(e) => {
                                e.target.select()
                                e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                              }}
                              onBlur={(e) => {
                                if (e.target.dataset.skip !== '1') save(i, j, e.target.value)
                              }}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing) return
                                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') return
                                e.stopPropagation()
                                if (
                                  e.key !== 'Escape' &&
                                  e.key !== 'Tab' &&
                                  (e.key !== 'Enter' || e.shiftKey)
                                )
                                  return
                                e.preventDefault()
                                e.currentTarget.dataset.skip = '1'
                                if (e.key === 'Escape') begin(undefined)
                                else save(i, j, e.currentTarget.value)
                                if (e.key === 'Tab') {
                                  const step = e.shiftKey ? -1 : 1
                                  for (let k = j + step; k >= 0 && k < cols.length; k += step)
                                    if (canEdit(i, k)) {
                                      edit(i, k)
                                      return
                                    }
                                }
                                focus(i, j)
                              }}
                            />
                          ) : v === undefined ? (
                            <i className="null">
                              {col.generated
                                ? '自动'
                                : col.defaulted
                                  ? 'DEFAULT'
                                  : col.nullable
                                    ? 'NULL'
                                    : '必填'}
                            </i>
                          ) : v === null ? (
                            <i className="null">NULL</i>
                          ) : v === '' ? (
                            <i className="null">空串</i>
                          ) : (
                            v
                          )}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!visible.length && (
            <div className="empty">
              {filter || changed || remote.filters.length || remote.index
                ? '无匹配记录'
                : '表中还没有数据，点击「新增行」开始'}
            </div>
          )}
        </div>
        {!count ? (
          <Pager server={server} count={snap.rows.length} />
        ) : (
          <div className="pager flex">
            <span>本地 {rows.length} 行</span>
            <span className="sep" />
            <span className="editTip">先处理草稿再切换数据库页</span>
            <div className="grow" />
            <Icon
              label="上一页"
              disabled={!index}
              onClick={() => {
                go(index - 1)
                select([-1, -1])
              }}
            >
              <ChevronLeft />
            </Icon>
            {index + 1} / {pages}
            <Icon
              label="下一页"
              disabled={index === pages - 1}
              onClick={() => {
                go(index + 1)
                select([-1, -1])
              }}
            >
              <ChevronRight />
            </Icon>
          </div>
        )}
      </div>
      {(dialog === 'csv' || dialog === 'paste') && (
        <ImportDialog
          csv={dialog === 'csv'}
          initial={paste}
          snap={snap}
          token={view.token}
          manual={manual}
          staged={staged.length}
          visible={visible}
          sel={sel}
          target={target}
          draft={draft}
          close={() => {
            text('')
            dismiss()
          }}
          accept={(next) => {
            change(next)
            select([-1, -1])
            search('')
            only(!!Object.keys(next).length)
            go(0)
            text('')
            modal('')
            notify('已更新本地草稿，可整体撤销')
          }}
        />
      )}
      {error && (
        <div role="alert" className="editProblem flex">
          <span>{error}</span>
          <div className="grow" />
          {!uncertain && (
            <Icon label="关闭错误" onClick={() => fail('')}>
              <X />
            </Icon>
          )}
        </div>
      )}
      <div className="editFooter flex">
        <button
          className={'textBtn summary ' + (changed ? 'on' : '')}
          disabled={(!count && !changed) || locked}
          onClick={() => {
            only(!changed)
            go(0)
            select([-1, -1])
          }}
          title="切换仅显示变更"
        >
          {changed ? '全部行' : '草稿'} · {count}
        </button>
        <span className="muted">
          {busy
            ? '正在处理…'
            : uncertain
              ? '请返回只读页并复核数据'
              : tx
                ? '当前显示事务内数据，其他标签不可见'
                : manual
                  ? '执行后可检查结果，再提交或回滚'
                  : '确认预览后整批提交，提交后无法撤销'}
        </span>
        <div className="grow" />
        <button className="textBtn" disabled={locked || !count} onClick={() => ask('clear')}>
          丢弃草稿
        </button>
        <button className="primary reviewBtn" disabled={locked || (!count && !input)} onClick={preview}>
          <FileCode2 size={16} />
          预览 SQL {count > 0 ? '· ' + count : ''}
        </button>
      </div>
      {(dialog === 'preview' || dialog === 'commit' || dialog === 'history') && (
        <Dialog
          wide
          busy={busy}
          title={
            dialog === 'history'
              ? '事务内已执行的 SQL'
              : dialog === 'commit'
                ? '提交事务前复核'
                : '变更预览'
          }
          close={dismiss}
        >
          <div className="body reviewBody">
            <div className={'reviewTarget ' + (prod ? 'failure' : '')} title={source.db}>
              {target}
              <small>{endpoint}</small>
            </div>
            <div className="flex counts">
              {(['insert', 'update', 'delete'] as const).map((k) => (
                <span className={k} key={k}>
                  {verbs[k]} {plans.filter((p) => p.change.op === k).length}
                </span>
              ))}
              <div className="grow" />
              {dialog !== 'preview' ? '已执行，尚未提交' : manual ? '手动事务' : '直接提交'}
            </div>
            <div className="sqlList">
              {plans.map((p, i) => (
                <section key={i}>
                  <b className={p.change.op}>
                    {verbs[p.change.op]} ·{' '}
                    {p.change.op === 'insert'
                      ? '新行 ' + (p.change.row + 1)
                      : '原页内第 ' + (p.change.row + 1) + ' 行'}
                  </b>
                  {cols.map((col, j) => {
                    const has = j in p.change.values
                    if (!has && !col.primary && p.change.op !== 'delete') return null
                    return (
                      <div className="diffLine" key={j}>
                        <span>{col.name}</span>
                        {p.before && <code>{show(p.before[j])}</code>}
                        {has && (
                          <>
                            <span>→</span>
                            <code className="newValue">{show(p.change.values[j])}</code>
                          </>
                        )}
                      </div>
                    )
                  })}
                  <pre>{p.sql};</pre>
                  <code className="params">参数　{JSON.stringify(p.args)}</code>
                </section>
              ))}
            </div>
            <p className="hint">
              {dialog === 'history'
                ? '当前事务尚未提交。'
                : dialog === 'commit'
                  ? '提交后无法通过回滚撤销。'
                  : manual
                    ? '仅执行到当前表的独立事务，可继续编辑。任一批执行失败会回滚整个事务。'
                    : '本批将直接提交。'}
              按主键核对原值，触发器或级联操作可能影响其他记录。
            </p>
            {dialog !== 'history' && deleting && (
              <label className="flex danger">
                <input type="checkbox" checked={approval} onChange={(e) => approve(e.target.checked)} />
                我已核对待删除的记录及可能的级联影响
              </label>
            )}
            {dialog !== 'history' && prod && (
              <label className="flex">
                输入生产连接名 {source.name}
                <input value={name} onChange={(e) => confirm(e.target.value)} />
              </label>
            )}
            {warning && <div className="failure">{warning}</div>}
          </div>
          <footer>
            <button disabled={busy} onClick={dismiss}>
              返回
            </button>
            <div className="grow" />
            {dialog !== 'history' && (
              <button
                className="primary applyBtn"
                disabled={busy || (deleting && !approval) || (prod && name !== source.name)}
                onClick={apply}
              >
                <Check size={16} />
                {busy ? '正在处理…' : confirmAction}
              </button>
            )}
          </footer>
        </Dialog>
      )}
      {['discard', 'clear', 'rollback'].includes(dialog) && (
        <Dialog
          busy={busy}
          title={dialog === 'rollback' ? '回滚整个事务？' : '丢弃本地草稿？'}
          close={dismiss}
        >
          <div className="body">
            <strong>{target}</strong>
            <p>
              {dialog === 'rollback' ? '将撤销事务中已执行的 ' + staged.length + ' 行。' : ''}将放弃当前
              {count} 行草稿。{dialog === 'clear' && tx ? '已执行的事务保持不变。' : ''}
            </p>
            {warning && <span className="failure">{warning}</span>}
          </div>
          <footer>
            <button disabled={busy} onClick={dismiss}>
              返回
            </button>
            <button
              className="primary confirmDiscard"
              disabled={busy}
              onClick={() => {
                if (dialog === 'rollback') void apply()
                else if (dialog === 'discard') void leave()
                else {
                  replace({})
                  past.current = []
                  future.current = []
                  only(false)
                  select([-1, -1])
                  modal('')
                }
              }}
            >
              {dialog === 'rollback' ? '确认回滚' : '确认丢弃'}
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
