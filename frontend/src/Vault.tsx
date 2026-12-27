import { useEffect, useState } from 'react'
import { NativeTools } from './NativeTools'
import { TaskCenter } from './TaskCenter'
import { Dialog } from './ui'
import type { Profile, DBObject } from './data'
import { call, message } from './bridge'
type Audit = { at: number; source: string; object: string; operation: string; status: string }
type Ticket = {
  origin: string
  token: string
  proof: string
  report: { rows: number; tables: string[]; sql: string[] }
}
export function Vault({
  start = 0,
  dbs,
  objects,
  initial,
  close,
}: {
  start?: number
  dbs: Profile[]
  objects: Record<string, DBObject[]>
  initial?: Profile
  close: () => void
}) {
  const [retry, setRetry] = useState('')
  const [blocks, chunk] = useState(false)
  const [mode, choose] = useState(start),
    [busy, lock] = useState(false),
    [status, say] = useState(''),
    [log, list] = useState<Audit[]>([]),
    [review, set] = useState<Ticket>(),
    [proof, enter] = useState(''),
    [name, verify] = useState('')
  const [from, source] = useState(initial?.id || dbs[0]?.id),
    [to, dest] = useState(dbs.find((x) => x.id !== from)?.id || from)
  const [a, left] = useState(0),
    [b, right] = useState(0),
    [physical, format] = useState(true)
  const tables = (id: string) => (objects[id] || []).filter((x) => !x.view)
  const schemas = (id: string) => [...new Set(tables(id).map((t) => t.schema))]
  const restore = mode === 1,
    copy = mode === 2,
    tasks = mode === 3,
    native = mode === 4,
    audit = mode === 5,
    drill = mode === 6
  const id = restore ? to : from,
    db = dbs.find((x) => x.id === id),
    dst = dbs.find((x) => x.id === to)
  const file = physical && !copy && (restore || db?.kind === 'SQLite')
  const opts = dbs.map((x) => (
    <option key={x.id} value={x.id}>
      {x.env} · {x.name} / {x.kind}
    </option>
  ))
  const target = copy ? tables(to)[b] : undefined
  const schema = schemas(id)[restore ? b : a]
  const address = (p?: Profile) =>
    p?.kind === 'SQLite' ? p.db : p ? p.host + ':' + p.port + '/' + p.db : ''
  useEffect(() => {
    if (audit)
      call<Audit[]>('AuditLog')
        .then(list)
        .catch((e) => say(message(e)))
  }, [mode])
  async function act() {
    if (busy) return
    lock(true)
    say('')
    try {
      if (review) {
        set(undefined)
        await call('BeginCopy', review.token, proof, name, copy && blocks)
        choose(3)
        return
      }
      if (file || (!restore && !copy)) {
        const ok = file
          ? await call<boolean>('SQLiteCopy', from || '', restore)
          : await call<boolean>('BackupData', from, schema)
        if (ok)
          say(
            file
              ? '完整性检查通过，已创建新 SQLite 文件。'
              : '已保存数据归档。请保管好文件并在隔离库验证恢复。',
          )
        return
      }
      const t = tables(from)[a]
      const v = await call<Ticket>('PreviewArchive', {
        from: copy ? from : '',
        to,
        schema: copy ? t.schema : '',
        table: copy ? t.name : '',
        namespace: target?.schema || schema,
        target: target?.name || '',
      })
      enter('')
      verify('')
      chunk(false)
      if (v.token) set(v)
    } catch (e) {
      say(message(e))
    } finally {
      lock(false)
    }
  }
  const selector = (targetSide: boolean) => {
    const id = targetSide ? to : from
    const values = copy ? tables(id).map((t) => t.schema + '.' + t.name) : schemas(id)
    return (
      <label>
        {targetSide ? '目标' : '来源'} · {address(dbs.find((x) => x.id === id))}
        <div className="flex">
          <select
            value={id}
            onChange={(e) => {
              ;(targetSide ? dest : source)(e.target.value)
              ;(targetSide ? right : left)(0)
              say('')
            }}
          >
            {opts}
          </select>
          {(copy || !file) && (
            <select
              value={targetSide ? b : a}
              onChange={(e) => {
                ;(targetSide ? right : left)(+e.target.value)
                say('')
              }}
            >
              {values.map((v, i) => (
                <option key={i} value={i}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </div>
      </label>
    )
  }
  return (
    <Dialog title="数据保护" wide={tasks || native || drill} close={close} busy={busy}>
      <div className="body prism vault">
        <div className="segments">
          {['备份', '恢复', '表迁移', '任务', '原生工具', '变更审计', '恢复演练']
            .map((s, i) => ({ s, i }))
            .sort((a, b) => Number(a.i === 5) - Number(b.i === 5))
            .map(({ s, i }) => (
              <button
                key={i}
                disabled={busy || !!review}
                className={mode === i ? 'on' : ''}
                onClick={() => {
                  setRetry('')
                  choose(i)
                  left(0)
                  right(0)
                  say('')
                }}
              >
                {s}
              </button>
            ))}
        </div>
        {drill ? (
          <>
            <div className="drillBox">
              <b>SQLite · 临时还原</b>
              <small>
                请选择可信且已关闭的独立备份。将还原至私有临时目录，验证数据库完整性和外键后清理副本。
              </small>
              <button
                disabled={busy}
                className="textBtn sqliteDrill"
                onClick={async () => {
                  lock(true)
                  try {
                    if (await call<string>('RehearseSQLite')) choose(3)
                  } catch (e) {
                    say(message(e))
                  } finally {
                    lock(false)
                  }
                }}
              >
                选择备份并演练…
              </button>
            </div>
            <b>MySQL / PostgreSQL · 隔离库实练</b>
            <NativeTools
              key="drill"
              drill
              submitted={() => choose(3)}
              dbs={dbs}
              busy={busy}
              lock={lock}
            />
          </>
        ) : native ? (
          <NativeTools retry={retry} submitted={() => choose(3)} dbs={dbs} busy={busy} lock={lock} />
        ) : tasks ? (
          <>
            <TaskCenter
              retry={(id) => {
                setRetry(id)
                choose(4)
              }}
              drill={() => choose(6)}
            />
          </>
        ) : audit ? (
          <>
            <small>
              本机最近 200 项 · 结构设计与迁移、备份、恢复和表迁移。待核实状态请先检查数据库。
            </small>
            <div className="refList">
              {!log.length && <div>尚无变更</div>}
              {log.map((x, i) => (
                <div key={i}>
                  <small>{new Date(x.at).toLocaleString()}</small>
                  <span className="grow">
                    {x.source} · {x.operation}
                    <br />
                    {x.object}
                  </span>
                  <b>{x.status}</b>
                </div>
              ))}
            </div>
          </>
        ) : review ? (
          <>
            <small>来源 · {review.origin}</small>
            <b>
              写入 {dst?.env} · {dst?.name} / {target?.schema || schema}
            </b>
            <small>
              {address(dst)} · {review.report.tables.length} 张表 · {review.report.rows.toLocaleString()}{' '}
              行
            </small>
            <pre className="codeblock">
              {review.report.sql
                .map((sql, i) => (sql === '-- 空表' ? '空表 · ' + review.report.tables[i] : sql))
                .join('\n')}
            </pre>
            <small>
              请确认来源可信、目标已备份且停止其他写入，检查外键、触发器和自增序列。预览两分钟内有效。
            </small>
            {copy && dst?.env !== '生产' && (
              <select
                aria-label="提交模式"
                value={Number(blocks)}
                onChange={(e) => chunk(!!+e.target.value)}
              >
                <option value={0}>单事务 · 整体提交</option>
                <option value={1}>分批提交 · 可断点续传</option>
              </select>
            )}
            {blocks && (
              <small>
                每批最多 1,000 行或约 4 MiB，取消保留已提交批次。要求整数或文本主键，支持复合键，SQLite
                需不同文件。请暂停外部写入。
              </small>
            )}
            <label>
              输入目标{copy ? '表名' : ' Schema'} {review.proof}
              <input autoFocus value={proof} onChange={(e) => enter(e.target.value)} />
            </label>
            <label>
              输入目标连接名 {dst?.name}
              <input value={name} onChange={(e) => verify(e.target.value)} />
            </label>
          </>
        ) : (
          <fieldset disabled={busy}>
            {!copy && (restore || db?.kind === 'SQLite') && (
              <select
                aria-label="备份类型"
                value={+physical}
                onChange={(e) => format(!!+e.target.value)}
              >
                <option value={1}>SQLite · 整库副本</option>
                <option value={0}>逻辑数据 · .tpdata</option>
              </select>
            )}
            {!restore && selector(false)}
            {((restore && !file) || copy) && selector(true)}
            <small>
              {file
                ? restore
                  ? '选择可信的 SQLite 备份，再指定新的 .sqlite 文件。原库保持不变。'
                  : '在线备份当前 SQLite，校验后保存到新文件。请妥善保管明文副本。'
                : copy
                  ? '从普通表复制到已有空表。要求列顺序、名称、类型与主键匹配，源表保持不变。'
                  : restore
                    ? '只允许恢复到已有的同结构空表。写入前将核对归档、目标和主键。'
                    : '明文归档当前 Schema 可见普通表的数据，不含 DDL、序列、视图和权限。无主键、生成列或二进制字段将中止。'}
            </small>
          </fieldset>
        )}
        <small role="status">{busy ? '正在处理，请保持连接…' : status}</small>
      </div>
      <footer>
        <button disabled={busy} onClick={() => (review ? set(undefined) : close())}>
          {review ? '返回' : '关闭'}
        </button>
        <div className="grow" />
        {!tasks && !native && !audit && !drill && (
          <button
            className="primary"
            disabled={
              busy ||
              (review
                ? proof !== review.proof || name !== dst?.name
                : file
                  ? !restore && !from
                  : copy
                    ? !target || !tables(from)[a] || (from === to && a === b)
                    : !schema)
            }
            onClick={act}
          >
            {review
              ? '确认写入并审计'
              : copy
                ? '核对表结构与数据'
                : restore
                  ? file
                    ? '恢复到新文件…'
                    : '选择备份并预览…'
                  : '备份到新文件…'}
          </button>
        )}
      </footer>
    </Dialog>
  )
}
