import { useEffect, useState } from 'react'
import { call, message } from './bridge'
type Item = {
  Sequence: number
  Started: number
  Kind: string
  Duration: number
  CPU: number
  GC: number
  IOBytes: boolean
  Reads: number
  Writes: number
  WaitMS: number
  Rows: number
  State: string
}
type Snapshot = {
  Now: { Open: number; Busy: number; Waits: number; Heap: number; Routines: number }
  Running: Item[]
  Recent: Item[]
}
export function Perf() {
  const [open, setOpen] = useState(false),
    [snapshot, set] = useState<Snapshot>(),
    [error, fail] = useState('')
  useEffect(() => {
    if (!open) return
    let live = true,
      timer = 0
    async function poll() {
      try {
        const v = await call<Snapshot>('Performance')
        if (live) {
          set(v)
          fail('')
        }
      } catch (e) {
        if (live) fail(message(e))
      } finally {
        if (live) timer = window.setTimeout(poll, document.hidden ? 8000 : 2000)
      }
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [open])
  const c = snapshot?.Now
  const rows = snapshot ? [...snapshot.Running, ...snapshot.Recent] : []
  const count = (n: number) => (n < 0 ? '—' : n.toLocaleString())
  const io = (n: number, bytes: boolean) => {
    if (!bytes || n < 0) return count(n)
    if (n < 1024) return count(n) + ' B'
    return n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
  }
  return (
    <details className="perfReview" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>性能诊断　·　慢任务</summary>
      {error && <small role="alert">{error}</small>}
      {c && (
        <>
          <small>
            Go 堆 {(c.Heap / 1048576).toFixed(1)} MiB　协程 {c.Routines}　连接占用 {c.Busy} / {c.Open}
            　累计等待 {c.Waits} 次
          </small>
          <div className="perfList">
            {rows.length ? (
              <table>
                <thead>
                  <tr>
                    {[
                      '开始',
                      '操作',
                      '状态',
                      '耗时 ms',
                      'CPU ms',
                      'GC',
                      '读 / 写',
                      '池等待 ms',
                      '行数',
                    ].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <tr
                      key={t.Sequence}
                      title={
                        '任务 #' +
                        t.Sequence +
                        ' · ' +
                        new Date(t.Started).toLocaleString('zh-CN', { hour12: false })
                      }
                    >
                      <td>{new Date(t.Started).toLocaleTimeString('zh-CN', { hour12: false })}</td>
                      <td>{t.Kind}</td>
                      <td>{t.State}</td>
                      <td>{count(t.Duration)}</td>
                      <td>{count(t.CPU)}</td>
                      <td>{t.GC}</td>
                      <td>
                        {io(t.Reads, t.IOBytes)} / {io(t.Writes, t.IOBytes)}
                      </td>
                      <td>{t.WaitMS}</td>
                      <td>{t.State === '运行中' ? '—' : count(t.Rows)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <small>暂无运行中、耗时 ≥ 500 ms 或中止的操作。</small>
            )}
          </div>
          <small>
            仅在内存保留最近 64 条查询、排序和缓存导出记录。CPU、GC 和读写为同期进程总量。macOS
            显示磁盘字节，其余平台显示块计数。连接池等待按源汇总，横线表示不可用。
          </small>
        </>
      )}
    </details>
  )
}
