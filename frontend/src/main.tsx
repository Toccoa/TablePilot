import { ProjectFiles } from './ProjectFiles'
import { Preferences, preference } from './Preferences'
import './spark.css'
import { Events, Call } from '@wailsio/runtime'
import {
  ChevronRight,
  ChevronsDownUp,
  CircleHelp,
  Database,
  Eye,
  FileCode2,
  Folder,
  FolderOpen,
  HardDrive,
  History,
  Layers,
  LockKeyhole,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Star,
  Sun,
  Table2,
  X,
} from 'lucide-react'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Ellipsis, Unplug, RefreshCw, Trash2, CopyPlus } from 'lucide-react'
import { Connections, Login } from './Connections'
import { Workspace } from './Workspace'
import { query, type Tab, type Profile, type Connection, type DBObject } from './data'
import { api, message } from './bridge'
import './styles.css'
import './flight.css'
import './native.css'
import './editing.css'
import './studio.css'
import './advanced.css'
import './workbench.css'
import './panes.css'
import { Columns2, Rows2, AppWindow, ArrowLeftRight } from 'lucide-react'
const windowID = new URLSearchParams(location.search).get('queryWindow') || ''
const prefix = windowID ? windowID + ':' : ''
import { Explorer, tools } from './Explorer'
import { Boxes, Network, Activity } from 'lucide-react'
import { dirtyFile, useFiles } from './files'
import './atelier.css'
import './orbit.css'
import './prism.css'
import './harbor.css'
import './welcome.css'
import { Vault } from './Vault'
import { ConfigDialog } from './Bundle'
import { Projects } from './Projects'
import { loadProjects, type ProjectState, projectOf } from './groups'
import { ResultDiff } from './ResultDiff'
import { Columns3 } from 'lucide-react'
import type { Captured } from './diffRows'
import { restore, snapshot, windowKeys } from './recovery'
import type { Trace } from './diagnostics'
import { Slow } from './Insight'
let deskKey = import.meta.env.MODE === 'smoke' ? 'tablepilot.smoke.desk' : 'tablepilot.desk'
import { Design } from './Design'
import { Current } from './Wing'
import { Brand, DBIcon, Dialog, Icon, SelectMenu } from './ui'

const panels = ['数据库', '打开的脚本', '查询历史', '收藏']
const sideIcons = [Database, FileCode2, History, Star]
const objectKey = (id: string, obj: DBObject) => JSON.stringify([id, obj.schema, obj.name])
const emptyObjects: DBObject[] = []
const mac = /Mac/.test(navigator.platform)
const mod = mac ? '⌘' : 'Ctrl'
function App({ skipInitialQuery = false }: { skipInitialQuery?: boolean }) {
  const slot = new URLSearchParams(location.search).get('slot') || windowID
  const storage = windowID ? deskKey + '.window.' + slot : deskKey
  const [saved] = useState(() =>
    restore(localStorage.getItem(deskKey) ? localStorage.getItem(storage) : null),
  )
  const [keep, retain] = useState(true)
  const skipSave = useRef(false)
  const pendingPair = useRef(saved.split)
  const [windows] = useState(() =>
    !windowID && localStorage.getItem(deskKey) ? windowKeys(deskKey) : [],
  )
  function resume(items: Tab[]) {
    const part = pendingPair.current
    const fix = (v: string) => prefix + v
    setTabs((list) => [...list, ...items.map((x) => ({ ...x, id: fix(x.id) }))])
    activate(fix(items.find((t) => t.id === saved.current)?.id ?? items[0].id))
    if (part && part.ids.every((i) => items.some((t) => t.id === i) || tabs.some((t) => t.id === i))) {
      pendingPair.current = undefined
      activate(fix(saved.current))
      pairWith(part.ids.map(fix))
      orient(part.vertical)
      divide(part.ratio)
    }
  }
  useEffect(() => {
    if (!windowID) return
    const changed = (e: StorageEvent) => {
      if (e.key === deskKey) remember(e.newValue !== null)
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [])
  const [rememberDesk, remember] = useState(() => localStorage.getItem(deskKey) !== null)
  const parked = useRef(saved.tabs)
  const [storageError, storageFail] = useState(false)
  const [dark, theme] = useState(localStorage.theme === 'dark'),
    [dense, density] = useState(localStorage.density === 'compact')
  const [side, show] = useState(!windowID),
    [panel, setPage] = useState(0),
    [width, W] = useState(saved.width)
  const [dialog, modal] = useState(''),
    [toast, say] = useState(''),
    [search, Q] = useState(''),
    [filter, F] = useState(''),
    [filterOpen, toggleFilter] = useState(false)
  const [dbs, setProfiles] = useState<Profile[]>([]),
    [live, setLive] = useState<Record<string, Connection>>({})
  const [objects, cache] = useState<Record<string, DBObject[]>>({})
  const [treeErrors, setErrors] = useState<Record<string, string>>({})
  const [tabs, setTabs] = useState<Tab[]>([]),
    [current, activate] = useState(''),
    [positions, position] = useState<Record<string, string>>({})
  const [expanded, expand] = useState<string[]>([]),
    [folded, fold] = useState<string[]>([])
  const [recent, record] = useState<Trace[]>(saved.history),
    [stars, star] = useState<string[]>(saved.stars)
  const [selected, pick] = useState<Profile>(),
    [reason, setReason] = useState('')
  const [pending, wait] = useState(''),
    [closing, setClosing] = useState<Tab>()
  const serial = useRef(
      saved.tabs.reduce((n, t) => Math.max(n, Number(t.id.match(/^query-(\d+)$/)?.[1]) || 0), 0),
    ),
    timer = useRef(0),
    tabBar = useRef<HTMLDivElement>(null),
    loads = useRef<Record<string, number>>({})
  const [editing, markEdit] = useState<Record<string, string>>({})
  const captures = useRef(new Map<string, Captured>())
  const [comparison, compare] = useState<Captured[]>([])
  function openDiff() {
    const list = [...tabs]
      .sort((a, b) => Number(b.id === active?.id) - Number(a.id === active?.id))
      .flatMap((t) => captures.current.get(t.id) ?? [])
    if (list.length < 2) {
      notify('请在当前窗口至少运行两个查询，或打开两张表的数据页')
      return
    }
    compare(list)
  }
  const files = useFiles(tabs, setTabs, !!windowID, activate, notify)
  async function openSQL() {
    const id = active?.source ?? connected[0]?.id
    if (!id) {
      notify('请先连接数据库')
      return
    }
    try {
      const f = await api.openSQL()
      if (!f.token) return
      openTab({
        source: id,
        file: f,
        text: f.text,
        title: f.name,
        id: prefix + 'query-' + ++serial.current,
      })
    } catch (e) {
      notify(message(e))
    }
  }
  const guards = useRef(new Map<string, string>())
  function protect(t: Tab, state: string) {
    if (state) guards.current.set(t.id, t.source)
    else guards.current.delete(t.id)
    markEdit((prev) => ({ ...prev, [t.id]: state }))
  }
  function showGuard(id: string) {
    if (windowID ? !id.startsWith(prefix) : id.startsWith('win-')) return
    modal('')
    if (guards.current.has(id)) activate(id)
    notify('请先处理当前草稿或事务，并退出写入模式')
  }
  useEffect(
    () => Events.On('edit-close-blocked', (e) => showGuard(Array.isArray(e.data) ? e.data[0] : e.data)),
    [],
  )
  const active = tabs.find((t) => t.id === current) ?? tabs.at(-1)
  const source = active && live[active.source]?.profile
  const [pair, pairWith] = useState<string[]>([]),
    [vertical, orient] = useState(false),
    [ratio, divide] = useState(50)
  const split =
    pair.length === 2 &&
    pair.includes(active?.id ?? '') &&
    pair.every((id) => tabs.some((t) => t.id === id && !t.object))
  const deck = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (pair.length && !split) pairWith([])
  }, [split, pair])
  function toggleSplit() {
    if (split) {
      pairWith([])
      return
    }
    if (!active || active.object) {
      notify('请先打开一个 SQL 标签')
      return
    }
    const other = tabs.find((t) => !t.object && t.id !== active.id)
    let id = other?.id
    if (!id) {
      id = prefix + 'query-' + ++serial.current
      openTab({ id, source: active.source, title: '查询 ' + serial.current + '.sql', text: active.text })
    }
    orient((deck.current?.clientWidth ?? 0) < 900)
    divide(50)
    pairWith([active.id, id])
  }
  function popOut() {
    if (!active) return
    void Call.ByName('main.QueryWindows.Open', active.source, active.text, '').catch((e) =>
      notify(message(e)),
    )
  }
  function finishWindow() {
    if (files.writing.length) {
      notify('保存中，请稍候')
      return
    }
    const guard = guards.current.keys().next().value
    if (guard) {
      showGuard(guard)
      return
    }
    modal('关闭独立窗口')
  }
  useEffect(
    () =>
      Events.On('confirm-window-close', (e) => {
        if (
          windowID &&
          (Array.isArray(e.data) ? e.data[0] : e.data) === windowID &&
          !document.querySelector('dialog[open]')
        )
          finishWindow()
      }),
    [],
  )
  const connected = dbs.filter((p) => live[p.id])
  const [tool, selectTool] = useState(0)
  function explore(i: number, p = source ?? connected[0]) {
    if (!p) {
      notify('请先连接数据库')
      return
    }
    pick(p)
    selectTool(i)
    modal('数据库工具')
  }
  function notify(s: string) {
    say(s)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => say(''), 5200)
  }
  useEffect(() => {
    if (!rememberDesk) {
      localStorage.removeItem(storage)
      if (!windowID) for (const k of windowKeys(deskKey)) localStorage.removeItem(k)
      storageFail(false)
      return
    }
    function save() {
      if (skipSave.current || (windowID && (!tabs.length || !localStorage.getItem(deskKey)))) return
      const strip = (id: string) => id.slice(prefix.length)
      try {
        const value = snapshot({
          tabs: [...tabs, ...parked.current].map((t) => ({ ...t, id: strip(t.id) })),
          current: strip(current),
          split: split ? { ids: pair.map(strip), vertical, ratio } : pendingPair.current,
          stars,
          width,
          history: recent,
        })
        if (value.length > 1800000) throw Error()
        localStorage.setItem(storage, value)
        storageFail(false)
      } catch {
        storageFail(true)
      }
    }
    const id = window.setTimeout(save, 180)
    window.addEventListener('pagehide', save)
    return () => {
      clearTimeout(id)
      window.removeEventListener('pagehide', save)
    }
  }, [tabs, current, stars, width, recent, rememberDesk, pair, vertical, ratio, split])
  function openTrace(r: Trace) {
    if (!live[r.source]) {
      notify('请先连接对应的数据库')
      return
    }
    modal('')
    newQuery(r.source, r.sql)
  }
  function openTab(t: Tab) {
    setTabs((list) => (list.some((x) => x.id === t.id) ? list : [...list, t]))
    activate(t.id)
  }
  function newQuery(id = source?.id || connected[0]?.id, text = '', initial = false) {
    if (!id) {
      modal('连接')
      return
    }
    openTab({
      source: id,
      id: prefix + 'query-' + ++serial.current,
      title: initial ? '订单明细.sql' : '查询 ' + serial.current + '.sql',
      text,
      auto: initial && !skipInitialQuery,
    })
  }
  function table(id: string, obj: DBObject) {
    if (windowID) {
      newQuery(id, obj.sql)
      return
    }
    openTab({ source: id, id: objectKey(id, obj), text: obj.sql, object: obj, title: obj.name })
  }
  function closeTab(t: Tab, confirmed = false) {
    if (guards.current.has(t.id)) {
      showGuard(t.id)
      return
    }
    if (files.writing.includes(t.id)) {
      notify('正在保存，请稍候')
      return
    }
    if (
      !confirmed &&
      (t.file ? dirtyFile(t) : !t.object && t.text.trim() && !(t.auto && t.text === query))
    ) {
      setClosing(t)
      modal('关闭脚本')
      return
    }
    if (t.file) void api.releaseSQL(t.file.token)
    setTabs((list) => list.filter((x) => x.id !== t.id))
    if (t.id === active?.id) activate(tabs[tabs.indexOf(t) - 1]?.id || tabs[1]?.id || '')
  }
  async function refresh(id: string) {
    const token = (loads.current[id] = (loads.current[id] || 0) + 1)
    setErrors((prev) => ({ ...prev, [id]: '' }))
    try {
      const items = await api.objects(id)
      if (token !== loads.current[id]) return
      if (items.length > 5000) notify('对象较多，仅显示前 5,000 个')
      const list = items.slice(0, 5000)
      cache((prev) => ({ ...prev, [id]: list }))
    } catch (e) {
      if (token === loads.current[id]) setErrors((prev) => ({ ...prev, [id]: message(e) }))
    }
  }
  function ready(c: Connection, initial = false) {
    const p = c.profile,
      id = p.id
    setProfiles((list) => (list.some((d) => d.id === id) ? list : [...list, p]))
    setLive((prev) => ({ ...prev, [id]: c }))
    expand((list) => [...new Set([...list, id])])
    modal('')
    setPage(0)
    show(true)
    F('')
    void refresh(id)
    const recovered = parked.current.filter((t) => t.source === id)
    parked.current = parked.current.filter((t) => t.source !== id)
    if (project && !initial && !dbs.some((x) => x.id === id))
      saveProjects({ ...projects, links: { ...projects.links, [id]: project.id } })
    if (recovered.length) {
      resume(recovered)
      notify('已恢复 ' + recovered.length + ' 个标签，未执行 SQL')
    } else newQuery(id, initial ? query : '', initial)
    if (localStorage.getItem(deskKey))
      for (const k of windows) {
        const d = restore(localStorage.getItem(k))
        if (d.tabs.length && d.tabs.every((t) => !t.object && t.source === id))
          void Call.ByName('main.QueryWindows.Open', id, '', k.slice(deskKey.length + 8)).catch((e) =>
            notify(message(e)),
          )
      }
  }
  async function connect(p: Profile, initial = false) {
    if (pending) return
    if (live[p.id]) {
      expand((l) => (l.includes(p.id) ? l.filter((x) => x !== p.id) : [...l, p.id]))
      return
    }
    const login = (s: string) => {
      pick(p)
      setReason(s)
      modal('登录')
    }
    if (p.kind !== 'SQLite' && !p.remember) {
      login('')
      return
    }
    wait(p.id)
    try {
      ready(await api.connect(p.id), initial)
    } catch (e) {
      if (p.kind === 'SQLite') notify(message(e))
      else login(message(e))
    } finally {
      wait('')
    }
  }
  async function disconnect(p: Profile, remove: boolean) {
    const id = p.id
    const dirty = tabs.find((t) => t.source === id && (dirtyFile(t) || files.writing.includes(t.id)))
    if (dirty) {
      modal('')
      activate(dirty.id)
      notify('请先保存或关闭修改过的文件')
      return
    }
    for (const [tab, src] of guards.current)
      if (src === id) {
        modal('')
        showGuard(tab)
        return
      }
    try {
      if (remove) {
        await api.remove(id)
        localStorage.removeItem(deskKey + '.plans.' + id)
        const links = { ...projects.links }
        delete links[id]
        saveProjects({ ...projects, links })
        for (const k of windowKeys(deskKey))
          if (restore(localStorage.getItem(k)).tabs.some((t) => t.source === id))
            localStorage.removeItem(k)
        star((prev) => prev.filter((x) => JSON.parse(x)[0] !== id))
        setProfiles((list) => list.filter((d) => d.id !== id))
      } else await api.disconnect(id)
      loads.current[id] = (loads.current[id] || 0) + 1
      setLive((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      cache((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      for (const t of tabs) if (t.source === id && t.file) void api.releaseSQL(t.file.token)
      setTabs((list) => list.filter((t) => t.source !== id))
      parked.current = parked.current.filter((t) => t.source !== id)
      if (remove || !rememberDesk) record((list) => list.filter((t) => t.source !== id))
      else
        parked.current.push(
          ...tabs
            .filter((t) => t.source === id)
            .map((t) => ({ ...t, file: undefined, restored: true, auto: false })),
        )
      expand((list) => list.filter((x) => x !== id))
      notify(remove ? '连接配置已移除' : '已断开 ' + p.name)
    } catch (e) {
      notify(message(e))
    } finally {
      modal('')
    }
  }
  useEffect(() => {
    if (windowID) {
      void Call.ByName('main.QueryWindows.Seed', windowID)
        .then((seed: { connection: Connection; sql: string }) => {
          const c = seed.connection
          setProfiles([c.profile])
          setLive({ [c.profile.id]: c })
          void refresh(c.profile.id)
          const recovered = saved.tabs.filter((t) => t.source === c.profile.id && !t.object)
          parked.current = []
          if (recovered.length) resume(recovered)
          else newQuery(c.profile.id, seed.sql)
        })
        .catch((e) => notify(message(e)))
      return
    }
    void api
      .profiles()
      .then((list) => {
        setProfiles(list)
        if (import.meta.env.MODE === 'smoke') {
          const sample = list.find((p) => p.id === 'sample')
          if (sample) void connect(sample, true)
        }
      })
      .catch((e) => notify(message(e)))
  }, [])
  useEffect(() => {
    tabBar.current?.querySelector('.current')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active?.id])
  useEffect(() => {
    localStorage.theme = dark ? 'dark' : 'light'
    localStorage.density = dense ? 'compact' : 'normal'
  }, [dark, dense])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        comparison.length ||
        dialog ||
        document.querySelector('dialog[open]') ||
        !(e.ctrlKey || e.metaKey) ||
        e.isComposing
      )
        return
      switch (e.key.toLowerCase()) {
        case 'd':
          if (!e.shiftKey) return
          openDiff()
          break
        case 'o':
          void openSQL()
          break
        case 's':
          if (e.shiftKey) toggleSplit()
          else if (active && !active.object) void files.save(active)
          else return
          break
        case 'n':
          popOut()
          break

        case 'e':
          if (windowID) return
          explore(1)
          break
        case 'k':
          Q('')
          modal('搜索')
          break
        case 'b':
          if (windowID) return
          show(!side)
          break
        case 't':
          newQuery()
          break
        default:
          return
      }
      e.preventDefault()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })
  const matches = (s: string) => s.toLowerCase().includes(filter.trim().toLowerCase())
  const all = useMemo(
    () =>
      dbs
        .filter((p) => live[p.id])
        .flatMap((p) => (objects[p.id] || []).map((obj) => ({ p, obj, id: objectKey(p.id, obj) }))),
    [dbs, objects, live],
  )
  const projectKey = deskKey + '.projects'
  const [projects, group] = useState(() => loadProjects(localStorage.getItem(projectKey)))
  const actions =
    dialog !== '搜索'
      ? []
      : [
          { label: '编辑器与快捷键', go: () => modal('编辑设置'), icon: <Settings /> },
          ...(!windowID && projects.selected
            ? [{ label: '项目脚本与工作区', go: () => modal('脚本目录'), icon: <FolderOpen /> }]
            : []),
          { label: '新建查询', go: () => newQuery(), icon: <FileCode2 /> },
          { label: '查询结果对比', go: openDiff, icon: <Columns3 /> },
          { label: '打开 SQL 文件', go: openSQL, icon: <FolderOpen /> },
          { label: '分屏查询', go: toggleSplit, icon: <Columns2 /> },
          { label: '独立查询窗口', go: popOut, icon: <AppWindow /> },
          ...(windowID
            ? []
            : [
                {
                  label: '数据保护 · 备份、恢复、表迁移、变更审计',
                  go: () => modal('数据保护'),
                  icon: <Boxes />,
                },
                {
                  label: '任务中心 · 后台进度与断点续传',
                  go: () => modal('任务中心'),
                  icon: <Layers />,
                },
                { label: '恢复演练', go: () => modal('恢复演练'), icon: <Boxes /> },
                { label: '连接与项目配置导入导出', go: () => modal('配置包'), icon: <FolderOpen /> },
                { label: '项目与文件夹', go: () => modal('项目'), icon: <Folder /> },
                { label: '新建连接', go: () => modal('连接'), icon: <Plus /> },
                ...tools.map((label, i) => ({ label, go: () => explore(i), icon: <Boxes /> })),
              ]),
          ...tabs.map((t) => ({
            label: t.title + ' · ' + live[t.source].profile.name,
            go: () => activate(t.id),
            icon: <Layers />,
          })),
          ...dbs.map((p) => ({
            label: (live[p.id] ? '查询 · ' : '连接 · ') + p.name,
            go: () => (live[p.id] ? newQuery(p.id) : connect(p)),
            icon: <DBIcon kind={p.kind} />,
          })),
          ...all.map(({ p, obj }) => ({
            label: obj.schema + '.' + obj.name + ' · ' + p.name + ' · ' + p.env,
            go: () => table(p.id, obj),
            icon: <Table2 />,
          })),
        ]
          .filter((a) => a.label.toLowerCase().includes(search.trim().toLowerCase()))
          .slice(0, 12)
  const toggle = (xs: string[], key: string) =>
    xs.includes(key) ? xs.filter((x) => x !== key) : [...xs, key]
  function branch(key: string, kind: string, label: string, children: React.ReactNode, count?: number) {
    const open = !!filter || !folded.includes(key)
    return (
      <div key={key} className="branch">
        <button className={'treeRow ' + kind} onClick={() => fold(toggle(folded, key))}>
          <ChevronRight className={open ? 'down' : ''} />
          {kind === 'dbName' ? <Database /> : open ? <FolderOpen /> : <Folder />}
          <span className="truncate">{label}</span>
          {count !== undefined && <small>{count}</small>}
        </button>
        {open && children}
      </div>
    )
  }
  function tree(p: Profile) {
    const id = p.id,
      online = !!live[id],
      open = online && (!!filter || expanded.includes(id))
    const list = objects[id]?.filter((o) => matches(p.name) || matches(o.schema + '.' + o.name))
    if (!matches(p.name) && !list?.length) return null
    const groups = new Map<string, DBObject[]>()
    if (open)
      for (const o of list || []) {
        if (!groups.has(o.schema)) groups.set(o.schema, [])
        groups.get(o.schema)!.push(o)
      }
    return (
      <div key={id} className="treeSource">
        <div className="flex sourceHead">
          <button
            title={p.kind + ' · ' + p.db + ' · ' + p.env}
            disabled={!!pending}
            onClick={() => connect(p)}
            className="treeRow dbsource"
          >
            <span className="sourceGlyph">
              <DBIcon kind={p.kind} />
            </span>
            <span className="truncate">{p.name}</span>
            <div className="grow" />
            {pending === id ? '…' : online ? <i className="dot green" /> : <Unplug size={13} />}
            <ChevronRight className={open ? 'down' : ''} />
          </button>
          <Icon
            label={'管理连接 ' + p.name}
            disabled={!!pending}
            onClick={() => {
              pick(p)
              modal('管理连接')
            }}
          >
            <Ellipsis />
          </Icon>
        </div>
        {open &&
          (treeErrors[id] ? (
            <button className="treeError" onClick={() => refresh(id)}>
              {treeErrors[id]} · 重试
            </button>
          ) : !list?.length ? (
            <small className="objectInfo">{list ? '没有匹配的表或视图' : '正在读取对象…'}</small>
          ) : (
            [...groups].map(([schema, items]) => {
              const k = JSON.stringify([id, schema])
              return branch(
                k,
                'dbName',
                schema,
                [false, true].map((view) => {
                  const subset = items.filter((o) => o.view === view)
                  return subset.length
                    ? branch(
                        k + view,
                        'folder',
                        view ? '视图' : '表',
                        <div className="branch tables">
                          {subset.map((o) => {
                            const key = objectKey(id, o),
                              fav = stars.includes(key)
                            return (
                              <div
                                key={key}
                                className={'treeRow tableLink ' + (active?.id === key ? 'active' : '')}
                              >
                                <button title={schema + '.' + o.name} onClick={() => table(id, o)}>
                                  {view ? <Eye /> : <Table2 />}
                                  <span className="truncate">{o.name}</span>
                                </button>
                                <Icon
                                  label={fav ? '取消收藏' : '收藏'}
                                  onClick={() => star(toggle(stars, key))}
                                >
                                  <Star fill={fav ? 'currentColor' : 'none'} />
                                </Icon>
                              </div>
                            )
                          })}
                        </div>,
                        subset.length,
                      )
                    : null
                }),
              )
            })
          ))}
      </div>
    )
  }

  function saveProjects(d: ProjectState) {
    try {
      localStorage.setItem(projectKey, JSON.stringify(d))
      for (const g of projects.groups)
        if (!g.parent && !d.groups.some((x) => x.id === g.id)) {
          const root = projectKey + '.' + g.id
          const key = localStorage.getItem(root + '.dir')
          if (key) void api.releaseDir(key).catch((e) => notify(message(e)))
          localStorage.removeItem(root + '.desk')
          localStorage.removeItem(root + '.dir')
        }
      group(d)
      return true
    } catch {
      return false
    }
  }
  const project = projects.groups.find((g) => g.id === projects.selected)
  const treeNodes = useMemo(() => {
    const visible = dbs.filter((p) => !project || projectOf(projects, p.id) === project.id)
    const sections = projects.groups.filter((g) => g.parent && (!project || g.parent === project.id))
    const content = (list: Profile[]) => list.map(tree).filter(Boolean)
    const groupNodes = sections.flatMap((g) => {
      const list = content(visible.filter((p) => projects.links[p.id] === g.id))
      if (!list.length) return []
      return [
        <details className="treeFolder" key={g.id} open>
          <summary>
            <Folder />
            {!project ? projects.groups.find((x) => x.id === g.parent)?.name + ' / ' : ''}
            {g.name}
            <small>{list.length}</small>
          </summary>
          {list}
        </details>,
      ]
    })
    return [
      ...content(visible.filter((p) => !sections.some((g) => projects.links[p.id] === g.id))),
      ...groupNodes,
    ]
  }, [projects, dbs, filter, active?.id, objects, live, expanded, folded, pending, treeErrors, stars])
  return (
    <main
      className={[dark && 'dark', dense && 'compact', mac && 'macChrome'].filter(Boolean).join(' ')}
      style={{ '--sidebar': width + 'px' } as React.CSSProperties}
    >
      <Current />
      <div className="layout">
        {side && (
          <aside className="sidebar">
            <div className="sideBrand">
              <div className="brand">
                <Brand />
                TablePilot
              </div>
              <div className="grow windowDrag" />
              <Icon label={'收起侧边栏 ' + mod + ' B'} onClick={() => show(false)}>
                <PanelLeft />
              </Icon>
            </div>
            <nav className="modeNav">
              {sideIcons.map((I, i) => (
                <button
                  key={i}
                  title={panels[i]}
                  aria-label={panels[i]}
                  className={i === panel ? 'isMode' : ''}
                  onClick={() => {
                    setPage(i)
                    F('')
                  }}
                >
                  <I />
                  {i === panel && <span>{['连接', '脚本', '历史', '收藏'][i]}</span>}
                </button>
              ))}
            </nav>
            <header>
              <SelectMenu
                align="left"
                label={
                  <b className="truncate projectLabel">
                    {panel ? panels[panel] : project?.name || '本地工作区'}
                  </b>
                }
                items={[
                  ['space', '本地工作区', !project],
                  ...projects.groups
                    .filter((g) => !g.parent)
                    .map((g) => [g.id, g.name, project?.id === g.id] as [string, string, boolean]),
                  ['vault', '数据保护与迁移…'],
                  ['bundle', '连接与项目配置…'],
                  ...(project ? [['hub', '项目脚本与工作区…'] as [string, string]] : []),
                  ['manage', '项目与文件夹…'],
                  ['settings', '工作区设置'],
                ]}
                choose={(v) => {
                  if (v === 'vault') modal('数据保护')
                  else if (v === 'bundle') modal('配置包')
                  else if (v === 'settings') modal('偏好设置')
                  else if (v === 'hub') modal('脚本目录')
                  else if (v === 'manage') modal('项目')
                  else {
                    setPage(0)
                    F('')
                    if (!saveProjects({ ...projects, selected: v === 'space' ? '' : v }))
                      notify('项目设置保存失败')
                  }
                }}
              />
              <div className="grow" />
              <Icon
                label="筛选对象"
                className={filterOpen ? 'active' : ''}
                onClick={() => {
                  toggleFilter(!filterOpen)
                  F('')
                }}
              >
                <Search />
              </Icon>
              {!panel && (
                <Icon
                  label="折叠全部"
                  onClick={() => {
                    expand([])
                    F('')
                  }}
                >
                  <ChevronsDownUp />
                </Icon>
              )}
              <Icon
                label={panel ? '新建 SQL 脚本' : '新建连接'}
                onClick={() => (panel ? newQuery() : modal('连接'))}
              >
                <Plus />
              </Icon>
            </header>
            {filterOpen && (
              <div className="search">
                <Search />
                <input
                  aria-label="搜索对象"
                  autoFocus
                  placeholder="筛选对象"
                  value={filter}
                  onChange={(e) => F(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      F('')
                      toggleFilter(false)
                    }
                  }}
                />
                <Icon
                  label="关闭筛选"
                  onClick={() => {
                    F('')
                    toggleFilter(false)
                  }}
                >
                  <X />
                </Icon>
              </div>
            )}{' '}
            <div className="scrollTree">
              {project && panel === 1 && (
                <button className="treeRow" onClick={() => modal('脚本目录')}>
                  <FolderOpen />
                  项目脚本与工作区
                </button>
              )}
              {!panel ? (
                treeNodes.length ? (
                  treeNodes
                ) : (
                  <div className="empty">{filter ? '没有匹配的对象' : '暂无连接'}</div>
                )
              ) : panel === 1 ? (
                tabs
                  .filter((t) => !t.object && matches(t.title))
                  .map((t) => (
                    <button className="treeRow" key={t.id} onClick={() => activate(t.id)}>
                      <FileCode2 />
                      {t.title}
                      <small className="truncate">{live[t.source].profile.name}</small>
                    </button>
                  ))
              ) : panel === 2 ? (
                <>
                  <div className="historyTools flex">
                    <button className="textBtn slowOpen" onClick={() => modal('慢查询分析')}>
                      慢查询分析
                    </button>
                    <div className="grow" />
                    <button disabled={!recent.length} onClick={() => modal('清空历史')}>
                      清空
                    </button>
                  </div>
                  {recent.length ? (
                    recent
                      .filter((r) => matches(r.sql))
                      .map((r, i) => (
                        <button
                          className="history"
                          key={i}
                          title={new Date(r.at).toLocaleString()}
                          onClick={() => openTrace(r)}
                        >
                          <small>
                            {dbs.find((p) => p.id === r.source)?.name} · {r.failed ? '失败 · ' : ''}
                            {r.ms} ms
                          </small>
                          <code>{r.sql}</code>
                        </button>
                      ))
                  ) : (
                    <div className="empty">还没有查询记录</div>
                  )}
                </>
              ) : stars.length ? (
                all
                  .filter((a) => stars.includes(a.id) && matches(a.obj.name))
                  .map(({ id, p, obj }) => (
                    <button className="treeRow" key={id} onClick={() => table(p.id, obj)}>
                      <Table2 />
                      {obj.name}
                      <small>{p.name}</small>
                    </button>
                  ))
              ) : (
                <div className="empty">鼠标移到表名上可收藏</div>
              )}
            </div>
            {!panel && connected.length > 0 && (
              <div className="labDock">
                {[Boxes, Network, Activity].map((I, i) => (
                  <button
                    key={i}
                    title={tools[i] + ' · ' + (source ?? connected[0]).name}
                    onClick={() => explore(i)}
                  >
                    <I />
                    {['对象', 'ER 图', '监控'][i]}
                  </button>
                ))}
              </div>
            )}
            <div className="sideFoot">
              <button className="preferences" onClick={() => modal('偏好设置')}>
                <Settings />
                偏好设置
              </button>
              <div className="grow" />
              <Icon label="快捷键与帮助" onClick={() => modal('快捷键与帮助')}>
                <CircleHelp />
              </Icon>
              <Icon label={dark ? '浅色模式' : '深色模式'} onClick={() => theme(!dark)}>
                {dark ? <Sun /> : <Moon />}
              </Icon>
            </div>
            <div
              className="sideHandle"
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  W(Math.min(400, Math.max(222, e.clientX)))
              }}
            />
          </aside>
        )}
        <div className="mainArea">
          <div className="tabBar">
            {!side && !windowID && (
              <Icon label={'展开侧边栏 ' + mod + ' B'} onClick={() => show(true)}>
                <PanelLeft />
              </Icon>
            )}
            <div ref={tabBar} className="tabs">
              {tabs.map((t) => (
                <div key={t.id} className={'tab ' + (active?.id === t.id ? 'current' : '')}>
                  <button
                    title={t.file?.path || dbs.find((d) => d.id === t.source)?.name + ' / ' + t.title}
                    onClick={() => activate(t.id)}
                  >
                    {t.object ? <Table2 /> : <FileCode2 />}
                    {t.title}
                    {dirtyFile(t) && <i className="unsaved" title="未保存" />}
                    {editing[t.id] && <small className="editingFlag">{editing[t.id]}</small>}
                  </button>
                  <Icon label={'关闭 ' + t.title} onClick={() => closeTab(t)}>
                    <X />
                  </Icon>
                </div>
              ))}
            </div>
            {connected.length > 0 && (
              <Icon label="新建查询" onClick={() => newQuery()}>
                <Plus />
              </Icon>
            )}
            <div className="grow windowDrag" />
            <Icon className="resultDiff" label={'查询结果对比 · ' + mod + ' Shift D'} onClick={openDiff}>
              <Columns3 />
            </Icon>
            <SelectMenu
              label={
                <span className="flex fileMenu" title="SQL 文件">
                  <FolderOpen />
                </span>
              }
              items={[
                ['open', '打开 SQL…　' + mod + ' O'],
                ['save', '保存　' + mod + ' S'],
                ['as', '另存为新文件…'],
                ['auto', '自动保存当前文件', !!active?.file?.auto],
              ]}
              choose={(cmd) => {
                if (cmd === 'open') void openSQL()
                else if (!active || active.object) notify('请先选择 SQL 标签')
                else if (cmd === 'auto') {
                  if (!active.file) notify('请先保存为 SQL 文件')
                  else if (active.file.auto) files.automatic(active, false)
                  else modal('自动保存')
                } else void files.save(active, cmd === 'as')
              }}
            />
            {active && (
              <>
                {split && (
                  <>
                    <Icon label="交换位置" onClick={() => pairWith([...pair].reverse())}>
                      <ArrowLeftRight />
                    </Icon>
                    <Icon
                      label={vertical ? '左右排列' : '上下排列'}
                      className="rotateSplit"
                      onClick={() => {
                        orient(!vertical)
                        divide(50)
                      }}
                    >
                      {vertical ? <Columns2 /> : <Rows2 />}
                    </Icon>
                  </>
                )}
                {!active.object && (
                  <Icon
                    className={'toggleSplit ' + (split ? 'on' : '')}
                    label={(split ? '退出分屏' : '分屏查询') + ' · ' + mod + ' Shift S'}
                    onClick={toggleSplit}
                  >
                    <Columns2 />
                  </Icon>
                )}
                <Icon
                  label={'在独立窗口打开 SQL 副本 · ' + mod + ' N'}
                  className="popOut"
                  onClick={popOut}
                >
                  <AppWindow />
                </Icon>
              </>
            )}
            {windowID && (
              <Icon label="关闭独立窗口" className="exitWindow" onClick={finishWindow}>
                <X />
              </Icon>
            )}
            <button
              className="omni"
              onClick={() => {
                Q('')
                modal('搜索')
              }}
            >
              <Search />
              快速查找<kbd>{mod} K</kbd>
            </button>

            {!!tabs.length && (
              <SelectMenu
                label={
                  <span title="所有标签页" className="flex">
                    <Layers />
                  </span>
                }
                items={tabs.map((t) => [t.id, t.title, active?.id === t.id])}
                choose={(id) => activate(id)}
              />
            )}
          </div>
          <div
            ref={deck}
            className={'deck ' + (split ? (vertical ? 'split stacked' : 'split') : '')}
            style={{ '--portion': ratio + '%' } as React.CSSProperties}
          >
            {tabs.map((t) => (
              <div
                key={t.id}
                data-slot={pair.indexOf(t.id)}
                className={'pane ' + (active?.id === t.id ? 'focused' : '')}
                hidden={active?.id !== t.id && !(split && pair.includes(t.id))}
                style={{ order: pair.indexOf(t.id) * 2 }}
                onFocusCapture={() => {
                  if (split && active?.id !== t.id) activate(t.id)
                }}
                onPointerDownCapture={() => {
                  if (split && active?.id !== t.id) activate(t.id)
                }}
              >
                {split && pair.includes(t.id) && (
                  <div className="paneLabel">
                    <FileCode2 />
                    <b className="truncate">{t.title}</b>
                    <span className="truncate">{live[t.source].profile.name}</span>
                    <div className="grow" />
                    <SelectMenu
                      label="选择脚本"
                      items={tabs
                        .filter((o) => !o.object && (!pair.includes(o.id) || o.id === t.id))
                        .map((o) => [
                          o.id,
                          o.title + ' · ' + live[o.source].profile.name,
                          t.id === o.id,
                        ])}
                      choose={(id) => {
                        pairWith(pair.map((x) => (x === t.id ? id : x)))
                        activate(id)
                      }}
                    />
                  </div>
                )}
                <Workspace
                  searchWorkspace={{
                    directory:
                      localStorage.getItem(projectKey + '.' + projectOf(projects, t.source) + '.dir') ||
                      '',
                    open: tabs
                      .filter((x) => x.source === t.source && !x.object)
                      .map((x) => ({ title: x.title, text: x.text })),
                    draft: (copies) => {
                      const created = copies.map((x) => ({
                        title: x.title,
                        text: x.text,
                        source: t.source,
                        id: prefix + 'query-' + ++serial.current,
                      }))
                      setTabs((old) => [...old, ...created])
                      activate(created[0].id)
                    },
                  }}
                  captures={captures.current}
                  tab={t}
                  protect={(state) => protect(t, state)}
                  active={active?.id === t.id || (split && pair.includes(t.id))}
                  source={live[t.source].profile}
                  connected={connected}
                  allObjects={objects}
                  objects={objects[t.source] || emptyObjects}
                  refreshObjects={() => refresh(t.source)}
                  notify={notify}
                  open={newQuery}
                  update={(text) =>
                    setTabs((list) => list.map((x) => (x.id === t.id ? { ...x, text } : x)))
                  }
                  position={(s) => position((prev) => ({ ...prev, [t.id]: s }))}
                  history={(sql, ms, rows, failed = false) =>
                    record((list) =>
                      [{ source: t.source, sql, ms, rows, at: Date.now(), failed }, ...list].slice(
                        0,
                        200,
                      ),
                    )
                  }
                />
              </div>
            ))}
            {split && (
              <div
                className="paneResize"
                title="拖动调节尺寸，双击均分"
                onDoubleClick={() => divide(50)}
                onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                onPointerMove={(e) => {
                  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                  const rect = deck.current!.getBoundingClientRect()
                  const fraction = vertical
                    ? (e.clientY - rect.top) / rect.height
                    : (e.clientX - rect.left) / rect.width
                  divide(Math.min(62, Math.max(38, 100 * fraction)))
                }}
              />
            )}
          </div>
          {!active && (
            <section className="welcome" aria-labelledby="welcome-title">
              <div className="welcomeMark">
                <Brand />
              </div>
              <h1 id="welcome-title">{connected.length ? '打开一个查询' : '连接你的数据库'}</h1>
              <p>
                {connected.length
                  ? '给已连接的数据源新建一个 SQL 标签。'
                  : dbs.length
                    ? '从侧边栏打开已有连接，或添加一个新的数据源。'
                    : '添加 MySQL、PostgreSQL 连接，或打开一个 SQLite 文件。'}
              </p>
              <div className="welcomeActions">
                {connected.length > 0 && (
                  <button className="primary" onClick={() => newQuery()}>
                    <Plus />
                    新建查询
                  </button>
                )}
                {!windowID && (
                  <button
                    className={connected.length ? 'outline' : 'primary'}
                    onClick={() => modal('连接')}
                  >
                    <Database />
                    新建连接
                  </button>
                )}
              </div>
            </section>
          )}
          <footer className="statusbar flex">
            {source ? (
              <>
                <span className="flex truncate">
                  <i className="dot green" />
                  {source.kind} {live[source.id].version} · {source.name}
                </span>
                <span className="sep" />
                <span>{source.env}环境</span>
              </>
            ) : (
              <span>本地工作区</span>
            )}
            <div className="grow" />
            {active && !active.object && (
              <>
                {active.file && (
                  <span className="fileStatus truncate" title={active.file.path}>
                    {files.writing.includes(active.id)
                      ? '保存中…'
                      : dirtyFile(active)
                        ? '未保存'
                        : active.file.auto
                          ? '已自动保存'
                          : '已保存'}{' '}
                    · {active.title}
                  </span>
                )}
                <span>{positions[active.id] || '行 1，列 1'}</span>
                <span className="sep" />
                <span>UTF-8</span>
                <span className="sep" />
              </>
            )}
            <span className="flex">
              {source?.kind === 'SQLite' ? (
                <>
                  <HardDrive />
                  本地文件
                </>
              ) : source ? (
                <>
                  <LockKeyhole />
                  {source.tls ? 'TLS' : '未加密'}
                </>
              ) : (
                '个人版'
              )}
            </span>
          </footer>
        </div>
      </div>
      {(dialog === '连接' || dialog === '复制连接') && (
        <Connections
          close={() => modal('')}
          onReady={(c) => ready(c)}
          copy={dialog === '复制连接' ? selected : undefined}
        />
      )}
      {dialog === '登录' && selected && (
        <Login profile={selected} close={() => modal('')} reason={reason} onReady={(c) => ready(c)} />
      )}
      {dialog === '新建表' && selected && (
        <Design
          source={selected}
          close={() => modal('')}
          done={(o) => {
            modal('')
            notify('已创建 ' + o.name)
            void refresh(selected.id)
            expand((list) => (list.includes(selected.id) ? list : [...list, selected.id]))
            F('')
          }}
        />
      )}
      {dialog === '数据库工具' && selected && (
        <Explorer
          peers={connected
            .filter((c) => c.kind === selected.kind)
            .flatMap((c) =>
              Array.from(new Set((objects[c.id] || []).map((o) => o.schema))).map((schema) => ({
                p: c,
                schema,
              })),
            )}
          p={selected}
          initial={tool}
          objects={objects[selected.id] ?? emptyObjects}
          close={() => modal('')}
          open={(o) => {
            modal('')
            table(selected.id, o)
          }}
          create={() => modal('新建表')}
          refresh={() => void refresh(selected.id)}
          notify={notify}
          renamed={(o) => {
            const old = objectKey(selected.id, o)
            setTabs((list) => list.filter((t) => t.id !== old))
            star((list) => list.filter((k) => k !== old))
            void refresh(selected.id)
            modal('')
          }}
        />
      )}
      {dialog === '管理连接' && selected && (
        <Dialog title={selected.name} close={() => modal('')}>
          <div className="body manage">
            <p className="hint">
              {selected.ssh && 'SSH ' + selected.ssh.host + ' → '}
              {selected.kind} · {selected.env} ·{' '}
              {selected.kind === 'SQLite'
                ? selected.db
                : selected.user + '@' + selected.host + ':' + selected.port + ' / ' + selected.db}
            </p>
            {live[selected.id] ? (
              <>
                <button
                  onClick={() => {
                    modal('')
                    newQuery(selected.id)
                  }}
                >
                  <FileCode2 />
                  新建查询
                </button>
                <button
                  className="refreshObjects"
                  onClick={() => {
                    modal('')
                    void refresh(selected.id)
                  }}
                >
                  <RefreshCw />
                  刷新对象
                </button>
                <button onClick={() => explore(0, selected)}>
                  <Boxes />
                  对象管理与 ER 图
                </button>
                <button onClick={() => explore(2, selected)}>
                  <Activity />
                  性能监控
                </button>
                <button className="createTable" onClick={() => modal('新建表')}>
                  <Table2 />
                  新建表
                </button>
                <button onClick={() => modal('断开连接')}>
                  <Unplug />
                  断开连接
                </button>
              </>
            ) : (
              <button
                onClick={() => {
                  modal('')
                  void connect(selected)
                }}
              >
                <Database />
                连接
              </button>
            )}
            <button onClick={() => modal('复制连接')}>
              <CopyPlus />
              复制连接
            </button>
            <button className="failure" onClick={() => modal('移除连接')}>
              <Trash2 />
              移除连接
            </button>
          </div>
        </Dialog>
      )}
      {(dialog === '断开连接' || dialog === '移除连接') && selected && (
        <Dialog title={dialog + ' · ' + selected.name} close={() => modal('')}>
          <div className="body">
            请先结束事务并退出写入模式。断开后，查询会停止，打开的脚本与历史将被清除。
            {dialog === '移除连接' &&
              '同时删除本地连接配置、结构版本和已保存的凭证，数据库文件和数据保持不变。'}
          </div>
          <footer>
            <button onClick={() => modal('')}>取消</button>
            <button className="primary" onClick={() => disconnect(selected, dialog === '移除连接')}>
              {dialog}
            </button>
          </footer>
        </Dialog>
      )}
      {comparison.length > 1 && <ResultDiff list={comparison} close={() => compare([])} />}
      {dialog === '自动保存' && active?.file && (
        <Dialog title="开启文件自动保存？" close={() => modal('')}>
          <div className="body">
            停止输入 1.2 秒后将直接写入以下文件，包括 SQL 中的敏感值。磁盘内容变化时会暂停。
            <pre className="wrapPath">{active.file.path}</pre>
          </div>
          <footer>
            <button onClick={() => modal('')}>取消</button>
            <div className="grow" />
            <button
              className="primary"
              onClick={() => {
                files.automatic(active, true)
                modal('')
              }}
            >
              开启自动保存
            </button>
          </footer>
        </Dialog>
      )}
      {dialog === '关闭脚本' && closing && (
        <Dialog title={'关闭 ' + closing.title} close={() => modal('')}>
          <div className="body">
            {closing.file
              ? '文件有未保存的更改。关闭后将放弃本次修改。'
              : '关闭后将丢弃编辑器中的 SQL。'}
          </div>
          <footer>
            <button onClick={() => modal('')}>取消</button>
            <button
              onClick={() => {
                modal('')
                void files.save(closing)
              }}
            >
              保存并返回
            </button>
            <button
              className="primary"
              onClick={() => {
                closeTab(closing, true)
                setClosing(undefined)
                modal('')
              }}
            >
              关闭脚本
            </button>
          </footer>
        </Dialog>
      )}
      {dialog === '搜索' && (
        <Dialog title="" wide close={() => modal('')}>
          <div className="launcher">
            <div className="flex">
              <Search />
              <input
                autoFocus
                placeholder="搜索表、查询或命令…"
                value={search}
                onChange={(e) => Q(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && actions[0]) {
                    modal('')
                    actions[0].go()
                  }
                }}
              />
              <kbd>esc</kbd>
            </div>
            {actions.map((a, i) => (
              <button
                key={i}
                onClick={() => {
                  modal('')
                  a.go()
                }}
              >
                {a.icon}
                {a.label}
              </button>
            ))}
            {!actions.length && <p className="muted">没有匹配项</p>}
          </div>
        </Dialog>
      )}
      {storageError && (
        <button className="saveError" onClick={() => modal('偏好设置')}>
          工作区保存失败，请减少脚本或清空历史
        </button>
      )}
      {dialog === '慢查询分析' && (
        <Slow list={recent} dbs={dbs} close={() => modal('')} open={openTrace} />
      )}
      {dialog === '清空历史' && (
        <Dialog title="清空所有连接的查询历史？" close={() => modal('')}>
          <footer>
            <button onClick={() => modal('')}>取消</button>
            <div className="grow" />
            <button
              className="primary"
              onClick={() => {
                record([])
                modal('')
              }}
            >
              确认清空
            </button>
          </footer>
        </Dialog>
      )}
      {dialog === '脚本目录' && project && (
        <ProjectFiles
          root={projectKey + '.' + project.id}
          profiles={connected.filter((p) => projectOf(projects, p.id) === project.id)}
          desk={{
            tabs: tabs.filter((t) => projectOf(projects, t.source) === project.id),
            current,
            stars: [],
            width,
            history: [],
            split: split ? { ids: pair, vertical, ratio } : undefined,
          }}
          close={() => modal('')}
          open={(t) => {
            modal('')
            openTab({ ...t, id: 'query-' + ++serial.current })
          }}
          resume={(d) => {
            const ids = new Map<string, string>(),
              next: Tab[] = []
            for (const t of d.tabs) {
              const existing = tabs.find(
                (x) =>
                  x.source === t.source &&
                  (t.object
                    ? t.id === x.id
                    : !x.object && !x.file && x.text === t.text && x.title === t.title) &&
                  ![...ids.values()].includes(x.id),
              )
              const id = existing?.id ?? (t.object ? t.id : 'query-' + ++serial.current)
              ids.set(t.id, id)
              if (!existing) next.push({ ...t, id, auto: false, restored: true })
            }
            setTabs((list) => [...list, ...next])
            activate(ids.get(d.current) || ids.values().next().value || current)
            if (d.split) {
              pairWith(d.split.ids.map((x) => ids.get(x)!))
              orient(d.split.vertical)
              divide(d.split.ratio)
            }
            W(d.width)
            modal('')
            notify('已恢复项目工作区 · 未执行 SQL')
          }}
        />
      )}
      {dialog === '项目' && (
        <Projects value={projects} dbs={dbs} save={saveProjects} close={() => modal('')} />
      )}
      {['数据保护', '任务中心', '恢复演练'].includes(dialog) && (
        <Vault
          start={dialog === '任务中心' ? 3 : dialog === '恢复演练' ? 6 : 0}
          dbs={connected}
          initial={source}
          objects={objects}
          close={() => modal('')}
        />
      )}
      {dialog === '配置包' && (
        <ConfigDialog
          profiles={dbs}
          projects={projects}
          close={() => modal('')}
          append={(list) => setProfiles((old) => [...old, ...list])}
          save={saveProjects}
        />
      )}
      {dialog === '编辑设置' && <Preferences close={() => modal('')} />}
      {dialog === '偏好设置' && (
        <Dialog title={dialog} close={() => modal('')}>
          <div className="body settings">
            <button className="textBtn editorPrefs" onClick={() => modal('编辑设置')}>
              编辑器与快捷键…
            </button>
            {['外观', '显示密度'].map((label, i) => (
              <div key={i} className="flex">
                {label}
                <div className="grow" />
                <div className="segments">
                  {(i ? ['标准', '紧凑'] : ['浅色', '深色']).map((x, j) => (
                    <button
                      key={j}
                      onClick={() => (i ? density(!!j) : theme(!!j))}
                      className={!!j === (i ? dense : dark) ? 'on' : ''}
                    >
                      {x}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <label className="flex">
              <input
                type="checkbox"
                className="rememberDesk"
                checked={rememberDesk}
                onChange={(e) => {
                  remember(e.target.checked)
                  if (!e.target.checked) parked.current = []
                }}
              />
              在此设备保存工作区与查询历史
            </label>
            <p className="hint">
              SQL
              文本及参数值会明文保存在本机，敏感环境请勿开启。重新连接后恢复分屏和保留的独立窗口，不自动执行。文件仅恢复为未绑定的副本。关闭此项会移除本地快照。
            </p>
            <p className="hint">
              TablePilot · 个人版 0.5.1 · 最多保留 200 条查询。疑似凭据或超长文本不写入快照。
            </p>
          </div>
        </Dialog>
      )}
      {dialog === '快捷键与帮助' && (
        <Dialog title={dialog} close={() => modal('')}>
          <div className="body settings">
            {[
              ['搜索表和命令', '⌘ / Ctrl + K'],
              ['显示或隐藏侧边栏', '⌘ / Ctrl + B'],
              ['新建查询', '⌘ / Ctrl + T'],
              ['选中当前 SQL', 'Alt + Shift + S'],
              ['结果首末列 / 上下翻屏', 'Home、End / Page Up、Page Down'],
              ['重构 / 查找引用', 'F2 / Shift + F12'],
              ['跳转到表定义', 'Alt + F12'],
              ['选区扩展 / 追加排序', 'Shift + 方向键 / 单击表头'],
              ['字段来源', preference().trace],
              ['下一个诊断', preference().issues],
              ['语法检查列表', '⌘ / Ctrl + Alt + M'],
              ['执行计划', preference().plan],
              ['查找与替换', '⌘ / Ctrl + F'],
              ['选中下一个匹配项', '⌘ / Ctrl + D'],
              ['增加光标', 'Alt + 单击'],
              ['打开 SQL 文件', '⌘ / Ctrl + O'],
              ['保存 SQL 文件', '⌘ / Ctrl + S'],
              ['查询结果对比', '⌘ / Ctrl + Shift + D'],
              ['独立查询窗口', '⌘ / Ctrl + N'],
              ['分屏查询', '⌘ / Ctrl + Shift + S'],
              ['ER 关系图', '⌘ / Ctrl + E'],
              ['格式化选区或全文', '⌘ / Ctrl + Shift + F'],
              ['代码片段', '⌘ / Ctrl + Shift + J'],
              ['智能 SQL 补全', 'Ctrl + Space / Alt + /'],
              ['接受补全', 'Tab / Enter'],
              ['运行脚本或选区', '⌘ / Ctrl + Shift + Enter'],
              ['执行光标语句或选区', preference().run],
              ['查看或编辑单元格', '双击 / Enter'],
              ['预览表格变更', '⌘ / Ctrl + S'],
              ['批量粘贴到表格', '⌘ / Ctrl + V'],
              ['撤销表格草稿', '⌘ / Ctrl + Z'],
              ['复制单元格', '⌘ / Ctrl + C'],
            ].map(([label, key]) => (
              <div key={key} className="flex">
                {label}
                <div className="grow" />
                <kbd>{key}</kbd>
              </div>
            ))}
            <p className="hint">
              选中文本后只运行选区。默认运行光标所在的只读语句。点击「只读」可开启写入，每次预览一条。最多返回
              10,000 行或 16 MiB，超过 64 KiB 的字段会截断。
            </p>
          </div>
        </Dialog>
      )}
      {dialog === '关闭独立窗口' && (
        <Dialog title="关闭独立查询窗口？" close={() => modal('')}>
          <div className="body">
            此窗口的查询将停止。
            {tabs.some(dirtyFile) && (
              <b className="danger">本地文件有未保存的更改，确认关闭将放弃这些更改。</b>
            )}
            {rememberDesk ? (
              <label className="flex">
                <input type="checkbox" checked={keep} onChange={(e) => retain(e.target.checked)} />
                下次连接时恢复此窗口的脚本与分屏
              </label>
            ) : (
              '窗口内容不会保留。'
            )}
          </div>
          <footer>
            <button onClick={() => modal('')}>返回</button>
            <div className="grow" />
            <button
              className="primary closeWindow"
              disabled={!!files.writing.length}
              onClick={() => {
                window.dispatchEvent(new Event('pagehide'))
                if (!keep || !tabs.length) {
                  skipSave.current = true
                  localStorage.removeItem(storage)
                }
                void Call.ByName('main.QueryWindows.Finish', windowID)
                  .then(() => {
                    for (const t of tabs) if (t.file) void api.releaseSQL(t.file.token)
                  })
                  .catch((e) => {
                    skipSave.current = false
                    modal('')
                    notify(message(e))
                  })
              }}
            >
              确认关闭
            </button>
          </footer>
        </Dialog>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  )
}
const mount = (skipInitialQuery = false) =>
  createRoot(document.getElementById('root')!).render(<App skipInitialQuery={skipInitialQuery} />)

if (import.meta.env.MODE === 'smoke') {
  window.addEventListener('error', (e) => void Call.ByName('main.Probe.Step', 'error ' + e.message))
  void Call.ByName('main.Probe.Stage')
    .then((stage) => {
      if (!windowID) localStorage.removeItem(deskKey + '.projects')
      if (stage === 'wingSave' || stage === 'wingRestore') deskKey += '.wing'
      if (stage === 'save' || stage === 'recover') deskKey += '.recovery'
      if (windowID) {
        mount()
        return import('../tests/window')
      }
      if (stage !== 'recover' && stage !== 'wingRestore') {
        localStorage.removeItem(deskKey)
        for (const k of windowKeys(deskKey)) localStorage.removeItem(k)
      }
      mount(stage === 'mixed')
      return import('../tests/smoke')
    })
    .catch((e) => Call.ByName('main.Probe.Done', 'Smoke module ' + String(e)))
} else mount()
