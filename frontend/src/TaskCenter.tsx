import { Perf } from './Perf'
import { useEffect, useState } from 'react'
import { Search, RefreshCw, ShieldCheck } from 'lucide-react'
import { ToolTasks, type Entry } from './ToolTasks'
import { CopyTasks, type Task } from './CopyTasks'
import { message, call } from './bridge'
export function TaskCenter({ drill, retry }: { drill: () => void; retry: (source: string) => void }) {
  const [tools, setTools] = useState<Entry[]>([]),
    [copies, setCopies] = useState<Task[]>([]),
    [loading, load] = useState(true),
    [error, fail] = useState(''),
    [search, query] = useState(''),
    [filter, choose] = useState('全部'),
    [tick, bump] = useState(0)
  useEffect(() => {
    let active = true,
      timer = 0
    let pending = false
    async function poll() {
      if (pending) return
      pending = true
      clearTimeout(timer)
      try {
        const [a, b] = await Promise.all([call<Entry[]>('NativeTasks'), call<Task[]>('Copies')])
        if (active) {
          setTools(a)
          setCopies(b)
          fail('')
        }
      } catch (e) {
        if (active) fail(message(e))
      } finally {
        pending = false
        if (active) {
          load(false)
          timer = window.setTimeout(poll, document.hidden ? 5000 : 900)
        }
      }
    }
    const refresh = () => {
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    void poll()
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
      active = false
      clearTimeout(timer)
    }
  }, [tick])
  const group = (s: string) =>
    s === '停止中' ? '运行中' : ['排队中', '运行中', '定时', '完成', '已取消'].includes(s) ? s : '需处理'
  const rows = [...tools, ...copies].filter((x) =>
    (x.label + ' ' + x.detail).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const counts = (v: string) => rows.filter((x) => v === '全部' || group(x.state) === v)
  const selected = counts(filter)
  return (
    <section className="taskCenter">
      <div className="flex">
        <b>任务中心</b>
        <div className="grow" />
        <label>
          <Search size={14} />
          <input placeholder="搜索任务或连接" value={search} onChange={(e) => query(e.target.value)} />
        </label>
        <button className="textBtn" onClick={() => bump(tick + 1)} aria-label="刷新任务">
          <RefreshCw size={14} />
        </button>
        <button onClick={drill} className="textBtn">
          <ShieldCheck size={14} />
          恢复演练
        </button>
      </div>
      <nav>
        {['全部', '排队中', '运行中', '需处理', '定时', '完成', '已取消'].map((v) => (
          <button key={v} className={v === filter ? 'here' : ''} onClick={() => choose(v)}>
            {v} <span>{counts(v).length}</span>
          </button>
        ))}
      </nav>
      <Perf />
      <small>分批迁移支持重连后续传。其他未确认结果请核对审计与实际数据，重启不会自动重放写入。</small>
      {error && <small role="alert">{error}</small>}
      {loading ? (
        <small>正在同步…</small>
      ) : selected.length === 0 ? (
        <div className="taskEmpty">暂无匹配任务</div>
      ) : (
        <>
          <ToolTasks retry={retry} items={tools.filter((x) => selected.includes(x))} />
          <CopyTasks list={copies.filter((x) => selected.includes(x))} />
        </>
      )}
    </section>
  )
}
