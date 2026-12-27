import { References } from './References'
import { ScanSearch } from 'lucide-react'
import { locate } from './Editor'
import { preference } from './Preferences'
import { Snippets, formatSQL } from './Snippets'
import { openSearchPanel } from '@codemirror/search'
import { Search, Braces } from 'lucide-react'
import { useConsole } from './Console'
import { initialPage, type Page } from './page'
import { TableEditor } from './TableEditor'
import type { EditView } from './changes'
import { Transfer } from './Transfer'
import { PlayCircle, ArrowLeftRight, PencilLine } from 'lucide-react'
import { useState, useRef, useEffect, useMemo } from 'react'
import type { EditorView } from '@codemirror/view'
import {
  AlignLeft,
  Play,
  Square,
  Workflow,
  ClipboardList,
  CodeXml,
  Table2,
  ChartSpline,
  LockKeyhole,
  KeyRound,
  RefreshCw,
} from 'lucide-react'
import { api, message } from './bridge'
import { Design } from './Design'
import { Compare } from './Compare'
import { Relations } from './Relations'
import { Graph, type PlanRecord } from './Insight'
import { HardDrive } from 'lucide-react'
import { emptyFilter, type Filter, CacheNav, type DiskPage } from './Cache'
import { Grid } from './Grid'
import { Editor } from './Editor'
import { Pulse } from './Pulse'
import { DBIcon, Dialog, SelectMenu, Icon } from './ui'
import { seriesByHour, type DBObject, type Tab, type Profile, type Result, type Column } from './data'

type Output = {
  sql: string
  line: number
  data: Result
  ms: number
  limited: boolean
  error?: string
  feedback?: string
}
type Props = {
  searchWorkspace: import('./ProjectRefs').SearchWorkspace
  captures: Map<string, import('./diffRows').Captured>
  protect: (state: string) => void
  tab: Tab
  source: Profile
  active: boolean
  connected: Profile[]
  allObjects: Record<string, DBObject[]>
  objects: DBObject[]
  notify: (s: string) => void
  update: (text: string) => void
  open: (id: string, text: string) => void
  position: (s: string) => void
  history: (sql: string, ms: number, rows: number, failed?: boolean) => void
  refreshObjects: () => Promise<void>
}
export function Workspace({
  searchWorkspace,
  captures,
  protect,
  tab,
  source,
  connected,
  allObjects,
  objects,
  active,
  notify,
  update,
  position,
  history,
  open,
  refreshObjects,
}: Props) {
  const [references, refs] = useState<boolean>()
  const [result, setResult] = useState<Result>({ cols: [], rows: [] }),
    [executed, setExecuted] = useState(''),
    [last, setLast] = useState(''),
    [error, fail] = useState(''),
    [ms, setTime] = useState<number>()
  const [busy, setBusy] = useState(false),
    [plan, setPlan] = useState<Result | null>(null),
    [limited, limit] = useState(false),
    [clipped, clip] = useState(0),
    [gen, reset] = useState(0)
  const [structure, showStructure] = useState(false),
    [cols, columns] = useState<Column[]>([]),
    [metaError, metaFail] = useState('')
  const [full, expand] = useState(false),
    [ratio, height] = useState(39),
    [hour, chooseHour] = useState(''),
    [pulse, setPulse] = useState(true)
  const view = useRef<EditorView | null>(null),
    panel = useRef<HTMLDivElement>(null)
  const task = useRef<{ token?: string } | null>(null)
  const preview = tab.object,
    available = useMemo(
      () => source.id === 'sample' && !error && !busy && seriesByHour(result).length > 1,
      [source.id, error, busy, result],
    )
  const [edit, editing] = useState<EditView>(),
    [unlock, ask] = useState(false),
    [confirmation, confirm] = useState(''),
    [opening, openingEdit] = useState(false),
    [editError, editFail] = useState('')
  const [transfer, transferring] = useState(false)
  const [dialogTable, showTable] = useState('')
  const [design, designing] = useState(false)
  const [page, setPage] = useState(initialPage),
    [more, hasMore] = useState(false)
  const [outputs, results] = useState<Output[]>([]),
    [picked, pick] = useState(0),
    [scriptStep, step] = useState('')
  const [feedback, feedbackText] = useState('')
  const [disk, displayPage] = useState<DiskPage>(),
    [extended, setExtended] = useState(false),
    [confirmCache, promptCache] = useState(false),
    [loadingPage, paging] = useState(false)
  const [filter, setFilter] = useState(emptyFilter),
    [streaming, stream] = useState(false)
  const plans = useRef<PlanRecord[]>([])
  const diskToken = useRef(''),
    pageRef = useRef(0)
  async function applyFilter(q: Filter) {
    const token = diskToken.current
    if (!token || busy || loadingPage) return
    paging(true)
    try {
      const b = await api.filterCache(token, q)
      if (token !== diskToken.current) return
      setFilter(q)
      pageRef.current = 0
      displayPage(b)
      setResult(b.data)
      reset((n) => n + 1)
      chooseHour('')
    } catch (e) {
      if (token === diskToken.current) notify(message(e))
    } finally {
      if (token === diskToken.current) paging(false)
    }
  }
  function release(clear = true) {
    const token = diskToken.current
    diskToken.current = ''
    pageRef.current = 0
    if (clear) {
      setFilter(emptyFilter)
      stream(false)
    }
    if (token) void api.cancel(token).catch(() => {})
    if (clear && token) {
      displayPage(undefined)
      setResult({ cols: [], rows: [] })
      setLast('')
      setTime(undefined)
      limit(false)
      clip(0)
      reset((n) => n + 1)
      paging(false)
    }
  }
  async function pageTo(index: number) {
    const token = diskToken.current
    if (!token || loadingPage || (busy && !streaming)) return
    paging(true)
    try {
      const b = await api.cachePage(token, index)
      if (diskToken.current !== token) return
      pageRef.current = b.index
      displayPage((old) =>
        old?.data.done && !b.data.done
          ? { ...old, index: b.index, offset: b.offset, data: { ...old.data, rows: b.data.rows } }
          : b,
      )
      setResult(b.data)
      reset((n) => n + 1)
      chooseHour('')
    } catch (e) {
      if (diskToken.current === token) {
        release()
        notify(message(e))
      }
    } finally {
      if (diskToken.current === token) paging(false)
    }
  }
  const consoleWrite = useConsole(source, tab.id, protect, busy, (s, bad) => {
    release()
    chooseHour('')
    results([])
    setResult({ cols: [], rows: [] })
    setLast('')
    setTime(undefined)
    limit(false)
    clip(0)
    reset((n) => n + 1)
    fail(bad ? s : '')
    feedbackText(bad ? '' : s)
  })
  useEffect(() => {
    if (!busy && !error && !edit && last && result.cols.length) {
      const note = [
        disk
          ? '缓存 · 第 ' + (disk.index + 1) + ' 页'
          : preview
            ? '表数据 · 第 ' + (page.index + 1) + ' 页'
            : '',
        limited || clipped ? '已截断' : '',
        executed !== tab.text ? '上次执行' : '',
        consoleWrite.tx ? '事务中' : '',
      ]
        .filter(Boolean)
        .join(' · ')
      captures.set(tab.id, {
        data: result,
        label: source.name + ' / ' + tab.title + (outputs.length ? ' #' + (picked + 1) : ''),
        note,
      })
    }
    return () => {
      captures.delete(tab.id)
    }
  }, [
    busy,
    error,
    edit,
    last,
    result,
    limited,
    clipped,
    executed,
    tab.text,
    tab.title,
    picked,
    page.index,
    consoleWrite.tx,
  ])
  const production = source.env === '生产'
  const blocked = preview?.view
    ? '视图只读'
    : production && !source.allowProduction
      ? '此生产连接禁止写入。请通过复制连接显式允许生产编辑。'
      : cols.length && !cols.some((c) => c.primary)
        ? '无主键，无法安全编辑'
        : ''
  async function openEditor() {
    if (!preview || opening || busy) return
    if (blocked) {
      notify(blocked)
      return
    }
    if (production && !unlock) {
      confirm('')
      editFail('')
      ask(true)
      return
    }
    protect('正在打开')
    openingEdit(true)
    try {
      const view = await api.openEdit(source.id, tab.id, preview, confirmation, page)
      editing(view)
      ask(false)
      confirm('')
      protect('编辑')
    } catch (e) {
      protect('')
      if (production) editFail(message(e))
      else notify(message(e))
    } finally {
      openingEdit(false)
    }
  }
  const db = source.kind === 'SQLite' ? 'main' : source.db
  function stop(silent = false) {
    const running = task.current
    task.current = null
    if (running?.token) void api.cancel(running.token).catch(() => {})
    if (!silent) {
      if (running?.token && running.token === diskToken.current) release()
      setBusy(false)
      step('')
      feedbackText('')
      fail('已停止读取。远端服务是否已结束执行，请以服务端状态为准。')
    }
  }
  function present(item: Output, i: number) {
    pick(i)
    setResult(item.data)
    setTime(item.error ? undefined : item.ms)
    setLast(item.error || item.feedback ? '' : item.sql)
    feedbackText(item.feedback || '')
    fail(item.error || '')
    limit(item.limited)
    clip(0)
    chooseHour('')
    reset((n) => n + 1)
  }
  async function script() {
    if (task.current || consoleWrite.busy || preview || (consoleWrite.enabled && !consoleWrite.tx))
      return
    const v = view.current,
      doc = v?.state.doc.toString() ?? tab.text,
      sel = v?.state.selection.main
    if (v && v.state.selection.ranges.length > 1) {
      notify('请按 Esc 保留一个选区后执行脚本')
      return
    }
    release()
    const code = sel && !sel.empty ? doc.slice(sel.from, sel.to) : doc
    const offset = sel && !sel.empty ? doc.slice(0, sel.from).split('\n').length - 1 : 0
    const request: { token?: string } = {}
    task.current = request
    setBusy(true)
    step('校验中')
    setTime(undefined)
    clip(0)
    limit(false)
    chooseHour('')
    results([])
    fail('')
    setExecuted(doc)
    setLast('')
    setResult({ cols: [], rows: [] })
    feedbackText('')
    const list: Output[] = []
    try {
      const parts = await api.script(source.id, code, consoleWrite.tx)
      let size = 0
      for (const [i, part] of parts.entries()) {
        if (task.current !== request) return
        const { sql } = part,
          line = part.line + offset
        step(i + 1 + ' / ' + parts.length)
        const at = performance.now()
        let data: Result = { cols: [], rows: [] },
          ms = 0,
          limited = false,
          feedback = ''
        try {
          if (consoleWrite.tx) {
            const b = await consoleWrite.run(sql, !part.write)
            if (typeof b === 'string') feedback = b
            else if (b && b !== true) {
              data = b
              ms = b.ms
              limited = b.truncated || b.clipped > 0
            } else throw Error('事务状态已变化，脚本已停止')
          } else {
            const token = await api.start(source.id, tab.id, sql, false)
            if (task.current !== request) {
              await api.cancel(token)
              return
            }
            request.token = token
            for (let sequence = 0; ; sequence++) {
              const b = await api.pull(token, sequence, () => task.current === request)
              if (!b || task.current !== request) return
              if (b.cols) {
                data.cols = b.cols
                data.types = b.types
              }
              data.rows.push(...b.rows)
              if (b.done) {
                ms = b.ms
                limited = b.truncated || b.clipped > 0
                break
              }
            }
            void api.cancel(token).catch(() => {})
            request.token = undefined
          }
          // Account for JSON without materialising a second complete result.
          const encoder = new TextEncoder()
          size += encoder.encode(JSON.stringify({ ...data, rows: [] })).length
          for (let j = 0; j < data.rows.length; j += 64) {
            size += encoder.encode(JSON.stringify(data.rows.slice(j, j + 64))).length
            if (size > 32 << 20) break
          }
          if (size > 32 << 20) throw Error('累计结果超过 32 MiB，请缩小查询范围')
          if (!part.write) history(sql, ms, data.rows.length)
          list.push({ sql, line, data, ms, limited, feedback })
        } catch (e) {
          if (task.current !== request) return
          const elapsed = Math.round(performance.now() - at)
          if (request.token) void api.cancel(request.token).catch(() => {})
          if (v && !part.write)
            locate(v, doc, sql, doc.split('\n').slice(0, line).join('\n').length, message(e))
          if (!part.write) history(sql, elapsed, 0, true)
          list.push({
            sql,
            line,
            data: { cols: [], rows: [] },
            ms: elapsed,
            limited: false,
            error: '语句 ' + (i + 1) + ' · 第 ' + line + ' 行 · ' + message(e) + ' · 后续语句未执行',
          })
        }
        if (task.current !== request) return
        results([...list])
        present(list[i], i)
        if (list[i].error) break
      }
    } catch (e) {
      if (task.current === request) fail(message(e))
    } finally {
      if (task.current === request) {
        task.current = null
        step('')
        setBusy(false)
      }
    }
  }
  useEffect(() => {
    if (outputs.length && active)
      panel.current?.querySelector('.sets .on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [outputs.length, picked, active])
  async function run(explain = false, nextPage = page, cache = false) {
    if ((explain || cache) && (consoleWrite.enabled || preview)) return
    if (task.current || consoleWrite.busy || opening) return
    const v = view.current
    const doc = v?.state.doc.toString() ?? tab.text
    if (!preview && v && v.state.selection.ranges.length > 1) {
      notify('请按 Esc 保留一个光标或选区后执行')
      return
    }
    const selection = v?.state.selection.main
    let text =
      selection && !selection.empty ? doc.slice(selection.from, selection.to).trim() : doc.trim()
    if (!text) {
      notify('请先输入 SQL')
      return
    }
    const request: { token?: string } = {}
    task.current = request
    setBusy(true)
    if (!explain) {
      release()
      results([])
    }
    if (cache) {
      setResult({ cols: [], rows: [] })
      setLast('')
      setTime(undefined)
      limit(false)
      clip(0)
    }
    const started = performance.now()
    feedbackText(cache ? '正在分块写入加密缓存…' : '')
    fail('')
    try {
      if (preview) {
        const b = await api.browse(source.id, preview, nextPage)
        if (task.current !== request) return
        metaFail('')
        columns(b.metadata)

        setPage(nextPage)
        hasMore(b.more)
        setResult(b)
        reset((n) => n + 1)
        setTime(b.ms)
        clip(b.clipped)
        setLast(b.sql)
        setExecuted(doc)
        return
      }
      if (consoleWrite.enabled) {
        const b = await consoleWrite.run(text)
        if (task.current !== request || b === true || typeof b === 'string') return
        if (b) {
          chooseHour('')
          setResult(b)
          reset((n) => n + 1)
          setTime(b.ms)
          history(text, b.ms, b.rows.length)
          clip(b.clipped)
          limit(b.truncated)
          setLast(text)
          setExecuted(doc)
          return
        }
      } else if (/^(update|delete|insert)\b/i.test(text)) {
        throw new Error('只读模式已拦截写入。点击工具栏「只读」开启手动事务或单次写入。')
      }
      if (selection?.empty && text.includes(';')) {
        text = await api.statement(
          source.id,
          doc,
          new TextEncoder().encode(doc.slice(0, selection.head)).length,
        )
        if (task.current !== request) return
      }
      const token = cache
        ? await api.startCached(source.id, tab.id, text, extended)
        : await api.start(source.id, tab.id, text, explain)
      if (task.current !== request) {
        await api.cancel(token)
        return
      }
      request.token = token
      if (cache) {
        stream(true)
        diskToken.current = token
        let done = false,
          seen = false
        const progress = async () => {
          while (!done && task.current === request) {
            await new Promise((r) => setTimeout(r, 150))
            if (done || task.current !== request) return
            try {
              const info = await api.cacheProgress(token)
              if (!info.pages || done || task.current !== request) continue
              if (!seen) {
                const b = await api.cachePage(token, 0)
                if (done || task.current !== request) return
                displayPage(b)
                setResult(b.data)
                reset((n) => n + 1)
                seen = true
              } else
                displayPage(
                  (old) =>
                    old && {
                      ...old,
                      pages: info.pages,
                      original: info.count,
                      total: info.count,
                      bytes: info.bytes,
                    },
                )
            } catch {
              return
            }
          }
        }
        void progress()
        try {
          await api.next(token)
        } finally {
          done = true
        }
        if (task.current !== request) {
          void api.cancel(token)
          return
        }
        const first = await api.cachePage(token, pageRef.current)
        if (task.current !== request) {
          void api.cancel(token)
          return
        }
        stream(false)
        if (!seen) {
          displayPage(first)
          setResult(first.data)
          reset((n) => n + 1)
        } else {
          // Preserve whichever page is visible and its scroll position when the stream finishes.
          displayPage((old) =>
            old
              ? {
                  ...first,
                  index: old.index,
                  offset: old.offset,
                  data: { ...first.data, rows: old.data.rows },
                }
              : first,
          )
        }
        setLast(text)
        setExecuted(doc)
        setTime(first.data.ms)
        limit(first.data.truncated)
        clip(first.data.clipped)
        chooseHour('')
        history(text, first.data.ms, first.total)
        return
      }
      const all: Result = { cols: [], rows: [] }
      for (let sequence = 0; task.current === request; sequence++) {
        const batch = await api.pull(token, sequence, () => task.current === request)
        if (!batch || task.current !== request) return
        if (batch.cols) {
          all.cols = batch.cols
          all.types = batch.types
        }
        all.rows.push(...batch.rows)
        if (!batch.done) continue
        void api.cancel(token).catch(() => {})
        request.token = undefined
        if (explain) {
          const recent = [
            {
              result: all,
              at: Date.now(),
              text: text.slice(0, 4096),
              partial: text.length > 4096 || batch.truncated || !!batch.clipped,
            },
            ...plans.current,
          ].slice(0, 8)
          let budget = 2 << 20
          plans.current = recent.filter((r, i) => {
            budget -= JSON.stringify(r).length
            return !i || budget >= 0
          })
          setPlan(all)
          return
        }
        setResult(all)
        reset((n) => n + 1)
        chooseHour('')
        setTime(batch.ms)
        setLast(text)
        setExecuted(doc)
        limit(batch.truncated)
        clip(batch.clipped)
        if (!preview) history(text, batch.ms, all.rows.length)
        break
      }
    } catch (e) {
      if (task.current === request) {
        if (cache) release()
        if (request.token && !preview && !explain)
          history(text, Math.round(performance.now() - started), 0, true)
        fail(message(e))
        if (!preview && v)
          locate(
            v,
            doc,
            text,
            selection?.empty
              ? Math.max(doc.indexOf(text), selection.head)
              : (selection?.from || 0) + doc.slice(selection?.from || 0).indexOf(text),
            message(e),
          )
        if (preview) void describe()
        if (request.token) void api.cancel(request.token).catch(() => {})
      }
    } finally {
      if (task.current === request) {
        if (cache) feedbackText('')
        task.current = null
        setBusy(false)
      }
    }
  }
  async function describe() {
    if (!preview) return
    metaFail('')
    try {
      const info = await api.columns(source.id, preview)
      columns(info)

      return info
    } catch (e) {
      metaFail(message(e))
    }
  }
  useEffect(() => {
    if (!tab.restored && (tab.auto || preview)) void run()
    else if (tab.restored && preview) {
      feedbackText('已恢复表标签，点击刷新读取当前数据')
      void describe()
    }

    return () => {
      stop(true)
      release(false)
    }
  }, [])
  useEffect(() => {
    if (active) {
      view.current?.requestMeasure()
      if (!tab.text && !full) view.current?.focus()
    }
  }, [active, full])
  const [snippets, library] = useState(false)
  async function pretty() {
    const v = view.current
    if (!v) return
    try {
      const { doc, selection } = v.state,
        sel = selection.main,
        from = sel.empty ? 0 : sel.from,
        to = sel.empty ? doc.length : sel.to
      if (to - from > 262144) return notify('请选中小于 256K 字符的片段再格式化')
      const text = await formatSQL(doc.sliceString(from, to), source.kind)
      if (v !== view.current || v.state.doc !== doc || !v.state.selection.eq(selection))
        return notify('编辑内容或选区已改变，未覆盖')
      v.dispatch({
        changes: { from, to, insert: text },
        selection: sel.empty
          ? { anchor: Math.min(text.length, sel.head) }
          : { anchor: from, head: from + text.length },
        scrollIntoView: true,
      })
      v.focus()
    } catch {
      notify('格式化失败，请检查 SQL 语法')
    }
  }
  const target = (
    <>
      <DBIcon kind={source.kind} size={18} />
      <span className="targetName">
        {source.ssh ? 'SSH · ' : ''}
        {source.name}
      </span>
      <span className="slash">/</span>
      <span className="truncate">{preview?.schema || db}</span>
    </>
  )
  if (edit && preview)
    return (
      <section className="workspace browser" hidden={!active}>
        <TableEditor
          view={edit}
          page={page}
          onPage={setPage}
          obj={preview}
          source={source}
          active={active}
          protect={protect}
          notify={notify}
          close={() => {
            setResult({ cols: [], rows: [] })
            setLast('')
            setTime(undefined)
            editing(undefined)
            protect('')
            showStructure(false)
            void run()
          }}
        />
      </section>
    )
  const grid = (
    <Grid
      cacheOffset={disk?.offset}
      active={active}
      key={gen}
      feedback={feedback}
      stream={!disk && !busy && !consoleWrite.enabled && !!last ? () => transferring(true) : undefined}
      server={
        preview
          ? {
              page,
              more,
              columns: cols.map((c) => c.name),
              busy: busy || opening,
              change: (p) => {
                void run(false, p)
              },
            }
          : undefined
      }
      name={tab.title}
      data={result}
      notify={notify}
      running={busy}
      ms={ms}
      error={error}
      limited={limited || clipped > 0}
      hour={hour}
      clearHour={() => chooseHour('')}
      expanded={full}
      expand={preview ? undefined : () => expand(!full)}
      refresh={
        preview
          ? () => {
              void run()
            }
          : undefined
      }
      stale={!!last && executed !== tab.text}
      message={
        last
          ? '执行成功 · ' +
            result.rows.length +
            ' 行 · ' +
            ms +
            ' ms' +
            (limited ? ' · 达到行数或大小限制' : '') +
            (clipped ? ' · ' + clipped + ' 个长字段被截断' : '') +
            '\n\n' +
            last
          : undefined
      }
    />
  )
  return (
    <section
      className={
        'workspace ' + (preview ? 'browser' : consoleWrite.tx ? 'console inTransaction' : 'console')
      }
      hidden={!active}
    >
      {transfer && (
        <Transfer
          source={source}
          obj={preview}
          query={preview ? '' : last}
          page={page}
          startImport={false}
          close={() => transferring(false)}
          done={(msg, reload) => {
            transferring(false)
            notify(msg)
            if (reload) {
              setResult({ cols: [], rows: [] })
              setLast('')
              setTime(undefined)
              void run()
            }
          }}
        />
      )}
      <div className="tools flex">
        {preview ? (
          <>
            <div className="segments">
              <button className={!structure ? 'on' : ''} onClick={() => showStructure(false)}>
                <Table2 />
                数据
              </button>
              <button className={structure ? 'on' : ''} onClick={() => showStructure(true)}>
                <ClipboardList />
                结构
              </button>
            </div>
            <button
              className="textBtn"
              disabled={busy || !last || !!error}
              title={last || '当前条件无法安全生成可执行 SQL'}
              onClick={() => open(source.id, last)}
            >
              <CodeXml />
              生成 SQL
            </button>
            <button
              className="textBtn editStart"
              disabled={busy || opening || !!error}
              title={blocked || '按当前排序和条件打开可编辑快照'}
              aria-disabled={!!blocked}
              onClick={openEditor}
            >
              <PencilLine />
              {opening ? '加载中…' : '编辑数据'}
            </button>
            <button
              className="textBtn transferOpen"
              disabled={busy || opening}
              onClick={() => transferring(true)}
            >
              <ArrowLeftRight />
              数据传输
            </button>
            {unlock && (
              <Dialog title="临时解锁生产写入" busy={opening} close={() => ask(false)}>
                <div className="body form">
                  <strong className="failure">
                    生产 · {source.name} / {preview.schema}.{preview.name}
                  </strong>
                  <span>仅当前表页可写。10 分钟内未预览或执行变更将自动锁定。</span>
                  <label>
                    输入连接名 {source.name}
                    <input autoFocus value={confirmation} onChange={(e) => confirm(e.target.value)} />
                  </label>
                  {editError && <div className="failure">{editError}</div>}
                </div>
                <footer>
                  <button disabled={opening} onClick={() => ask(false)}>
                    取消
                  </button>
                  <button
                    disabled={opening || confirmation !== source.name}
                    className="primary"
                    onClick={openEditor}
                  >
                    进入编辑
                  </button>
                </footer>
              </Dialog>
            )}
            {busy && (
              <button className="textBtn" onClick={() => stop()}>
                <Square />
                停止
              </button>
            )}
          </>
        ) : (
          <>
            {available && !pulse && (
              <Icon label="显示趋势" className="restorePulse" onClick={() => setPulse(true)}>
                <ChartSpline />
              </Icon>
            )}
            <button
              title="运行选区或光标所在语句"
              className={'primary run ' + (busy ? 'stop' : '')}
              disabled={consoleWrite.busy || (busy && consoleWrite.enabled)}
              onClick={() => (busy ? stop() : run())}
            >
              {busy ? (
                <>
                  <Square fill="currentColor" />
                  {consoleWrite.enabled ? '处理中' : '停止'}
                </>
              ) : (
                <>
                  <Play fill="currentColor" />
                  运行
                  <span className="accelerator">
                    {preference().run === 'Mod-Enter'
                      ? /Mac/.test(navigator.platform)
                        ? '⌘ ↵'
                        : 'Ctrl ↵'
                      : preference().run.replace('Mod', '⌘ / Ctrl')}
                  </span>
                </>
              )}
            </button>
            <button
              title="顺序运行选区或整个脚本 · ⌘ / Ctrl + Shift + Enter"
              className="textBtn scriptRun"
              disabled={busy || consoleWrite.busy || (consoleWrite.enabled && !consoleWrite.tx)}
              onClick={script}
            >
              <PlayCircle />
              {scriptStep || '脚本'}
            </button>
            <button
              title="格式化选区或全文 · ⌘ / Ctrl + Shift + F"
              className="textBtn formatBtn"
              onClick={pretty}
            >
              <AlignLeft />
              格式化
            </button>
            <Icon
              label="查找与替换 · ⌘ / Ctrl + F"
              className="findSQL"
              onClick={() => {
                if (view.current) openSearchPanel(view.current)
              }}
            >
              <Search />
            </Icon>
            <Icon
              label="引用与重构 · F2 / 表定义 · Alt F12"
              className="refactor"
              onClick={() => refs(false)}
            >
              <ScanSearch />
            </Icon>
            {references !== undefined && view.current && (
              <References
                workspace={searchWorkspace}
                definition={references}
                v={view.current}
                p={source}
                objects={objects}
                close={() => refs(undefined)}
                done={() => {
                  void refreshObjects()
                  notify('字段已改名，请核对 SQL 引用')
                }}
              />
            )}
            <Icon
              className="openSnippets"
              label="代码片段与格式偏好 · ⌘ / Ctrl + Shift + J"
              onClick={() => library(true)}
            >
              <Braces />
            </Icon>
            {snippets && view.current && <Snippets editor={view.current} close={() => library(false)} />}
            <Icon
              label="大结果模式 · 磁盘缓存"
              className="diskMode"
              disabled={busy || consoleWrite.enabled}
              onClick={() => {
                setExtended(false)
                promptCache(true)
              }}
            >
              <HardDrive />
            </Icon>
            <button
              title="执行计划"
              className="textBtn"
              disabled={busy || consoleWrite.enabled}
              onClick={() => run(true)}
            >
              <Workflow />
              执行计划
            </button>
          </>
        )}
        <div className="grow" />
        {preview ? (
          <span className="target flex">{target}</span>
        ) : (
          <SelectMenu
            align="left"
            label={target}
            items={connected.map((p) => [
              p.id,
              <>
                <DBIcon kind={p.kind} />
                {p.name} · {p.env}
              </>,
              p.id === source.id,
            ])}
            choose={(id) => id !== source.id && open(id, tab.text)}
          />
        )}
        {source.env === '生产' && <span className="production">生产</span>}
        {!preview ? (
          consoleWrite.controls
        ) : (
          <span className="readonly">
            <LockKeyhole size={13} />
            只读
          </span>
        )}
      </div>
      {preview ? (
        structure ? (
          <div className="structure">
            <div className="flex">
              <h3>
                {preview.schema}.{preview.name} · {cols.length} 个字段
              </h3>
              <div className="grow" />
              {!preview.view && (
                <>
                  <button
                    className="textBtn relations"
                    disabled={busy}
                    onClick={() => showTable('relations')}
                  >
                    索引与外键
                  </button>
                  <button
                    className="textBtn compare"
                    disabled={busy}
                    onClick={() => showTable('compare')}
                  >
                    对比与同步
                  </button>
                  {dialogTable === 'relations' && (
                    <Relations
                      p={source}
                      obj={preview}
                      objects={objects}
                      cols={cols}
                      close={() => showTable('')}
                      done={() => {
                        showTable('')
                        notify('结构已更新')
                        void refreshObjects()
                        void run(false, initialPage)
                      }}
                    />
                  )}
                  {dialogTable === 'compare' && (
                    <Compare
                      source={source}
                      obj={preview}
                      live={connected}
                      objects={allObjects}
                      close={() => showTable('')}
                      done={(msg) => {
                        showTable('')
                        notify(msg)
                      }}
                    />
                  )}
                </>
              )}
              {!preview.view && (
                <button
                  className="textBtn designTable"
                  disabled={busy || !cols.length}
                  onClick={() => designing(true)}
                >
                  <PencilLine />
                  修改结构
                </button>
              )}
              {design && (
                <Design
                  source={source}
                  obj={preview}
                  cols={cols}
                  close={() => designing(false)}
                  done={() => {
                    designing(false)
                    notify('表结构已更新')
                    void refreshObjects()
                    void run(false, initialPage)
                  }}
                />
              )}
              <Icon label="刷新结构" onClick={describe}>
                <RefreshCw />
              </Icon>
            </div>
            {metaError ? (
              <div className="hint failure">{metaError}</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    {['字段名称', '数据类型', '允许空值', '主键', '注释'].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cols.map((c) => (
                    <tr key={c.name}>
                      <td>{c.name}</td>
                      <td className="sqlType">{c.type || '—'}</td>
                      <td>{c.nullable ? '是' : '否'}</td>
                      <td>{c.primary ? <KeyRound color="var(--gold)" /> : '—'}</td>
                      <td>{c.comment || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ) : (
          grid
        )
      ) : (
        <div className="queryPanel" ref={panel}>
          <div className="editorWrap" hidden={full} style={{ height: ratio + '%' }}>
            <Editor
              view={view}
              refs={refs}
              trace={notify}
              explain={() => void run(true)}
              text={tab.text}
              objects={objects}
              source={source.id}
              kind={source.kind}
              run={() => run()}
              script={script}
              pretty={pretty}
              snippets={() => library(true)}
              onText={update}
              pos={(l, c) => position('行 ' + l + '，列 ' + c)}
            />
            {pulse && available && (
              <Pulse
                key={gen}
                data={result}
                hour={hour}
                chooseHour={chooseHour}
                close={() => setPulse(false)}
              />
            )}
          </div>
          {!full && (
            <div
              className="handle"
              onDoubleClick={() => height(39)}
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  const rect = panel.current!.getBoundingClientRect()
                  height(Math.min(75, Math.max(15, ((e.clientY - rect.top) / rect.height) * 100)))
                }
              }}
            />
          )}
          {!!outputs.length && (
            <div className="sets flex" aria-label="脚本结果">
              {outputs.map((o, i) => (
                <button
                  key={i}
                  disabled={busy}
                  title={'第 ' + o.line + ' 行 · ' + o.sql}
                  className={(picked === i ? 'on ' : '') + (o.error ? 'failure' : '')}
                  onClick={() => present(o, i)}
                >
                  {o.error ? '失败' : o.feedback ? '写入' : '结果'} {i + 1}
                  <small>
                    {o.error
                      ? '行 ' + o.line
                      : o.feedback
                        ? '事务内'
                        : o.data.rows.length + ' 行 · ' + o.ms + ' ms'}
                  </small>
                </button>
              ))}
            </div>
          )}
          {disk && (
            <CacheNav
              token={diskToken.current}
              source={source.id}
              key={disk.index}
              loadingPage={loadingPage}
              page={disk}
              filter={filter}
              apply={applyFilter}
              streaming={streaming}
              busy={(busy && !streaming) || loadingPage}
              change={pageTo}
              release={() => release()}
            />
          )}
          {grid}
          {confirmCache && (
            <Dialog title="以大结果模式运行？" close={() => promptCache(false)}>
              <div className="body">
                <b>
                  {source.env} · {source.name}
                </b>
                <p>
                  执行当前单条只读查询，将结果加密写入本机临时文件。最多{' '}
                  {extended ? '1,000 万行或 1 GiB' : '100 万行或 128 MiB'}，达到上限会截断。20
                  分钟未读取新页将释放缓存。
                </p>
                <p>
                  <label className="flex">
                    <input
                      type="checkbox"
                      checked={extended}
                      onChange={(e) => setExtended(e.target.checked)}
                    />
                    扩展至千万行
                  </label>
                  {extended && (
                    <small>
                      建议预留 3.5 GiB
                      临时空间。全局条件覆盖已缓存的千万行，使用加密磁盘排序。查询仍遵守连接超时。
                    </small>
                  )}
                  后台写入时可浏览已完成的页。结束后可全局筛选和排序。表头操作、普通导出与对比只针对本页。
                </p>
              </div>
              <footer>
                <button onClick={() => promptCache(false)}>取消</button>
                <div className="grow" />
                <button
                  className="primary confirmCache"
                  onClick={() => {
                    promptCache(false)
                    void run(false, page, true)
                  }}
                >
                  执行并缓存
                </button>
              </footer>
            </Dialog>
          )}
          {plan && (
            <Graph
              records={plans.current}
              clear={() => {
                plans.current = plans.current.slice(0, 1)
              }}
              plan={plan}
              p={source}
              close={() => setPlan(null)}
            />
          )}
        </div>
      )}
    </section>
  )
}
