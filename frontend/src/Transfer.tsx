import { useEffect, useState } from 'react'
import { ArrowDownToLine, FileUp } from 'lucide-react'
import type { Profile, DBObject } from './data'
import type { EditColumn } from './changes'
import type { Page } from './page'
import { Dialog } from './ui'
import { api, message } from './bridge'

export type Job = { token: string; file: string; columns: EditColumn[] }
export type Options = {
  separator: string
  gbk: boolean
  header: boolean
  nulls: boolean
  mapping: number[]
}
export type Sample = { names: string[]; rows: string[][] }
export type Review = { id: string; rows: number; sql: string; sample: Sample }
type Props = {
  source: Profile
  obj?: DBObject
  page: Page
  query: string
  startImport: boolean
  close: () => void
  done: (msg: string, refresh: boolean) => void
}
const defaults: Options = { separator: ',', gbk: false, header: true, nulls: false, mapping: [] }

export function Transfer({ source: p, obj, page, query, startImport, close, done }: Props) {
  const [importing, mode] = useState(startImport)
  const [job, select] = useState<Job>(),
    [sample, show] = useState<Sample>(),
    [review, preview] = useState<Review>()
  const [opts, set] = useState(defaults),
    [format, choose] = useState('CSV')
  const [busy, work] = useState(''),
    [error, fail] = useState(''),
    [progress, count] = useState(0)
  const [proof, confirm] = useState(''),
    [production, verify] = useState(''),
    [stopping, stop] = useState(false)
  const prod = p.env === '生产'
  useEffect(() => {
    if (!job) return
    return () => {
      void api.closeTransfer(job.token).catch(() => {})
    }
  }, [job])
  useEffect(() => {
    if (!busy || !job) return
    let live = true
    const t = setInterval(
      () =>
        void api
          .transferProgress(job.token)
          .then((n) => {
            if (live) count(n)
          })
          .catch(() => {}),
      400,
    )
    return () => {
      live = false
      clearInterval(t)
    }
  }, [busy, job])
  function reset() {
    preview(undefined)
    confirm('')
    verify('')
    fail('')
  }
  async function task(label: string, action: () => Promise<void>) {
    if (busy) return
    count(0)
    work(label)
    stop(false)
    fail('')
    try {
      await action()
    } catch (e) {
      reset()
      const msg = message(e)
      fail(msg.includes('context canceled') ? '已停止任务，未收到成功提交报告。请复核目标数据。' : msg)
    } finally {
      work('')
    }
  }
  async function sampleFile(j: Job, o: Options) {
    set(o)
    show(undefined)
    const data = await api.sampleStream(j.token, o)
    show(data)
    set({
      ...o,
      mapping: data.names.map((name, i) => {
        const k = o.header ? j.columns.findIndex((c) => c.name === name) : i
        return j.columns[k] && !j.columns[k].generated ? k : -2
      }),
    })
  }
  function file() {
    void task('读取文件', async () => {
      const j = await api.pickStream(p.id, obj!)
      if (!j.token) return
      select(j)
      await sampleFile(j, { ...defaults, separator: /\.tsv$/i.test(j.file) ? '\t' : ',' })
    })
  }
  function settings(change: Partial<Options>) {
    void task('读取样本', () => sampleFile(job!, { ...opts, ...change }))
  }
  function run() {
    if (!importing) {
      void task('正在导出', async () => {
        const j = await api.newExport(p.id)
        select(j)
        const n = await api.exportStream(j.token, obj, page, query, format)
        if (n >= 0) done('已导出 ' + n.toLocaleString() + ' 行 · ' + format, false)
      })
      return
    }
    if (!job) return
    if (!review) {
      void task('正在校验', async () => {
        const r = await api.reviewStream(job.token, opts)
        preview(r)
        show(r.sample)
      })
      return
    }
    void task('正在写入', async () => {
      await api.applyStream(job.token, review.id, obj!.name, production)
      done('已提交 ' + review.rows.toLocaleString() + ' 行 · ' + obj!.name, true)
    })
  }
  const disabled =
    busy !== '' ||
    (importing &&
      (!sample ||
        opts.mapping.includes(-2) ||
        (!!review && (proof !== obj?.name || (prod && production !== p.name)))))
  const canCancel = job && busy.startsWith('正在')
  return (
    <Dialog
      wide
      title={review ? '确认整批导入' : '数据传输'}
      busy={!!busy}
      close={review ? reset : close}
    >
      <div className="body studio transfer" inert={!!busy}>
        <div className={'reviewTarget ' + (prod ? 'failure' : '')}>
          {p.env} · {p.name}
          {obj ? ' / ' + obj.schema + '.' + obj.name : ' / 查询结果'}
          <small>
            {p.kind === 'SQLite' ? p.db : p.user + '@' + p.host + ':' + p.port + ' / ' + p.db}
          </small>
        </div>
        {obj && !review && (
          <div className="segments">
            <button
              className={!importing ? 'on' : ''}
              onClick={() => {
                reset()
                mode(false)
                select(undefined)
                show(undefined)
              }}
            >
              <ArrowDownToLine size={15} /> 全量导出
            </button>
            {!obj.view && (
              <button
                className={importing ? 'on' : ''}
                disabled={prod && !p.allowProduction}
                onClick={() => {
                  reset()
                  mode(true)
                }}
              >
                <FileUp size={15} /> 大文件导入
              </button>
            )}
          </div>
        )}
        {!importing ? (
          <>
            {obj ? (
              <div className="scopeBox">
                <b>
                  {page.filters.length
                    ? '当前筛选范围 · 全部匹配行'
                    : '整张' + (obj.view ? '视图' : '表') + ' · 所有行'}
                </b>
                <div>
                  {page.filters
                    .map(
                      (f) =>
                        f.field +
                        ' ' +
                        f.op +
                        ' ' +
                        (f.op.includes('NULL') ? '' : JSON.stringify(f.value)),
                    )
                    .join(page.any ? ' 或 ' : ' 且 ')}
                </div>
                <small>
                  {page.sort ? '按 ' + page.sort + (page.desc ? ' 降序' : ' 升序') + ' · ' : ''}
                  包含所有列，不受当前页码和隐藏列影响。
                </small>
              </div>
            ) : (
              <>
                <strong>重新运行上次执行的只读 SQL</strong>
                <pre className="codeblock">{query}</pre>
                <span className="hint">
                  包含 SQL 返回的全部列和行，保留 SQL 自带的 LIMIT。结果面板中的本地筛选不会应用。
                </span>
              </>
            )}
            <div className="segments">
              {['CSV', 'JSON'].map((f) => (
                <button className={format === f ? 'on' : ''} key={f} onClick={() => choose(f)}>
                  {f}
                </button>
              ))}
            </div>
            <p className="hint">
              {format === 'CSV'
                ? 'UTF-8 BOM · NULL 留空，公式前缀添加单引号保护。'
                : '保留 NULL 和空字符串，精确小数和大整数可按文本输出。'}
              流式读取到本地新文件，已有文件保留。请核对数据范围与保存位置。
            </p>
          </>
        ) : (
          <>
            <div className="flex">
              {!review && (
                <button className="textBtn streamFile" onClick={file}>
                  <FileUp size={16} />
                  {job ? '更换文件' : '选择 CSV / TSV'}
                </button>
              )}
              <b className="truncate">{job?.file || '从本机文件追加记录'}</b>
            </div>
            {job && !review && (
              <div className="flex importSettings">
                <select
                  value={opts.gbk ? 'gbk' : 'utf8'}
                  aria-label="文件编码"
                  onChange={(e) => settings({ gbk: e.target.value === 'gbk' })}
                >
                  <option value="utf8">UTF-8</option>
                  <option value="gbk">GB18030 / GBK</option>
                </select>
                <select
                  value={opts.separator}
                  aria-label="分隔符"
                  onChange={(e) => settings({ separator: e.target.value })}
                >
                  {[
                    [',', '逗号'],
                    ['\t', '制表符'],
                    [';', '分号'],
                    ['|', '竖线'],
                  ].map(([v, l]) => (
                    <option value={v} key={v}>
                      {l}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={opts.header}
                    onChange={(e) => settings({ header: e.target.checked })}
                  />
                  首行列名
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={opts.nulls}
                    onChange={(e) => set({ ...opts, nulls: e.target.checked })}
                  />
                  将 \N 转为 NULL
                </label>
              </div>
            )}
            {review && (
              <>
                <b>将新增 {review.rows.toLocaleString()} 行 · 一个事务</b>
                <pre className="codeblock">{review.sql};</pre>
              </>
            )}
            {sample && job && (
              <>
                <small>
                  样本前 {sample.rows.length} 行 · {sample.names.length} 列 · 空字段保留为空字符串
                </small>
                <div className="importSample">
                  <table>
                    <thead>
                      <tr>
                        {sample.names.map((n, i) => (
                          <th key={i}>
                            <div>{n}</div>
                            <select
                              disabled={!!review}
                              aria-label={'字段映射 ' + (i + 1)}
                              value={opts.mapping[i]}
                              onChange={(e) => {
                                fail('')
                                set({
                                  ...opts,
                                  mapping: opts.mapping.map((k, j) => (i === j ? +e.target.value : k)),
                                })
                              }}
                            >
                              <option value={-2} disabled>
                                请选择
                              </option>
                              <option value={-1}>忽略此列</option>
                              {job.columns.map((c, j) => (
                                <option key={j} disabled={c.generated} value={j}>
                                  {c.name} · {c.type}
                                </option>
                              ))}
                            </select>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sample.rows.map((row, i) => (
                        <tr key={i}>
                          {row.map((v, j) => (
                            <td key={j} className={opts.mapping[j] === -1 ? 'ignored' : ''} title={v}>
                              {opts.nulls && v === '\\N' ? <i>NULL</i> : v === '' ? <i>空串</i> : v}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <span className="hint">
              先校验全部行，再确认
              SQL。独立事务整批提交，可能长时间持锁。取消或写入失败时尝试整批回滚。小文件可在「编辑数据」中导入草稿。
            </span>
            {review && (
              <>
                <label>
                  输入表名 {obj!.name} 确认
                  <input className="proof" value={proof} onChange={(e) => confirm(e.target.value)} />
                </label>
                {prod && (
                  <label>
                    输入生产连接名 {p.name}
                    <input value={production} onChange={(e) => verify(e.target.value)} />
                  </label>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="failure">
            {error}
          </div>
        )}
      </div>
      <footer>
        <button disabled={!!busy} onClick={review ? reset : close}>
          {review ? '返回映射' : '关闭'}
        </button>
        <div className="grow" />
        {canCancel && (
          <>
            <span role="status">{progress.toLocaleString()} 行</span>
            <button
              disabled={stopping}
              onClick={() => {
                stop(true)
                void api.closeTransfer(job.token)
              }}
            >
              {stopping ? '停止中…' : '停止任务'}
            </button>
          </>
        )}
        <button className="primary streamNext" disabled={disabled} onClick={run}>
          {busy || (!importing ? '选择位置并导出' : review ? '确认导入并提交' : '全文件校验')}
        </button>
      </footer>
    </Dialog>
  )
}
