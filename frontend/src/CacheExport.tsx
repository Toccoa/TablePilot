import { useState, useRef, useEffect } from 'react'
import { Dialog } from './ui'
import type { DiskPage } from './Cache'
import { api, message, call } from './bridge'
export function CacheExport({
  page,
  token,
  source,
  busy,
}: {
  page: DiskPage
  token: string
  source: string
  busy: boolean
}) {
  const [open, show] = useState(false),
    [format, pick] = useState('CSV'),
    [status, say] = useState(''),
    [rows, count] = useState(0),
    [running, lock] = useState(false),
    [stopping, setStopping] = useState(false)
  const current = useRef('')
  const canceled = useRef(false)
  async function stop() {
    canceled.current = true
    setStopping(true)
    if (!current.current) return
    try {
      await api.closeTransfer(current.current)
    } catch (e) {
      setStopping(false)
      say(message(e))
    }
  }
  useEffect(
    () => () => {
      if (current.current) void api.closeTransfer(current.current)
    },
    [],
  )
  async function save() {
    canceled.current = false
    setStopping(false)
    lock(true)
    say('')
    count(0)
    let timer = 0
    try {
      const job = await api.newExport(source)
      current.current = job.token
      if (canceled.current) {
        say('已取消导出')
        return
      }
      timer = window.setInterval(() => {
        api
          .transferProgress(job.token)
          .then((n) => {
            if (current.current === job.token) count(n)
          })
          .catch(() => {})
      }, 400)
      const n = await call<number>('ExportCached', job.token, token, format, page.total)
      if (n >= 0) {
        count(n)
        say('已导出 ' + n.toLocaleString() + ' 行')
      }
    } catch (e) {
      say(message(e).includes('context canceled') ? '已取消导出' : message(e))
    } finally {
      clearInterval(timer)
      const job = current.current
      current.current = ''
      if (job) await api.closeTransfer(job).catch(() => {})
      setStopping(false)
      lock(false)
    }
  }
  return (
    <>
      <button
        className="textBtn exportCache"
        disabled={busy}
        onClick={() => {
          show(true)
          say('')
          count(0)
        }}
      >
        导出缓存…
      </button>
      {open && (
        <Dialog title="流式导出缓存" busy={running} close={() => show(false)}>
          <div className="body prism">
            <b>
              {page.total.toLocaleString()} 行 · {page.data.cols.length} 列
            </b>
            <small>
              包含所有缓存页，保留全局筛选与排序。忽略本页临时条件，不重新查询。文件为明文，请选择安全的新位置。
            </small>
            {(page.data.truncated || !!page.data.clipped) && (
              <small role="alert">源结果已截断或含截短字段，仅导出实际缓存内容。</small>
            )}
            <div className="segments">
              {['CSV', 'JSON'].map((x) => (
                <button
                  disabled={running}
                  key={x}
                  className={x === format ? 'on' : ''}
                  onClick={() => pick(x)}
                >
                  {x}
                </button>
              ))}
            </div>
            <small>
              {format === 'CSV'
                ? 'UTF-8，含表头。空值输出 NULL，公式前缀添加单引号。'
                : 'columns 为列名，rows 为按列顺序排列的数组，保留重复列名和 null。'}
            </small>
            {running && (
              <>
                <progress value={rows} max={page.total || 1} />
                <small>已处理 {rows.toLocaleString()} 行</small>
              </>
            )}
            {status && <small role="status">{status}</small>}
          </div>
          <footer>
            <button disabled={stopping} onClick={() => (running ? void stop() : show(false))}>
              {stopping ? '正在取消…' : running ? '取消导出' : '关闭'}
            </button>
            <div className="grow" />
            <button className="primary writeExport" onClick={save} disabled={running}>
              选择文件并导出…
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
