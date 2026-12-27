import { useState } from 'react'
import { call, message } from './bridge'
import type { Profile } from './data'
type Review = { token: string; file: string; program: string; digest: string }
export function NativeTools({
  drill = false,
  retry = '',
  dbs,
  submitted,
  busy,
  lock,
}: {
  drill?: boolean
  retry?: string
  submitted: () => void
  dbs: Profile[]
  busy: boolean
  lock: (v: boolean) => void
}) {
  const [hours, schedule] = useState(0)
  const [proof, confirm] = useState('')
  const direct = dbs.filter(
    (x) => x.kind !== 'SQLite' && !x.ssh && (!drill || (x.env !== '生产' && /^tp_drill_.+/.test(x.db))),
  )
  const [id, pick] = useState(retry || direct[0]?.id || ''),
    [restore, mode] = useState(drill),
    [manual, choose] = useState(false),
    [plan, review] = useState<Review>(),
    [name, type] = useState(''),
    [db, enter] = useState(''),
    [password, auth] = useState(''),
    [status, say] = useState('')
  const p = direct.find((x) => x.id === id)
  if (!p && retry) return <small>请先重新连接原数据库，再从任务中心核对。</small>
  if (!p && drill)
    return (
      <small>请先直连名称以 tp_drill_ 开头的非生产空库。演练会实际写入并保留隔离库，供人工复核。</small>
    )
  if (!p) return <p>请先直连 MySQL 或 PostgreSQL。SSH 隧道连接可使用逻辑数据备份。</p>
  const mysql = p.kind === 'MySQL'
  const tool = mysql ? (restore ? 'mysql' : 'mysqldump') : restore ? 'pg_restore' : 'pg_dump'
  async function act() {
    lock(true)
    say('')
    try {
      if (!plan) {
        const r = await call<Review>('PreviewNative', id, restore, manual)
        if (r.token) {
          schedule(0)
          review(r)
          type('')
          enter('')
        }
      } else {
        const request = drill
          ? call('BeginRehearsal', plan.token, db, name, password, proof)
          : call('BeginNative', plan.token, db, name, password, hours)
        auth('')
        await request
        submitted()
        review(undefined)
      }
    } catch (e) {
      say(message(e))
      auth('')
      review(undefined)
    } finally {
      lock(false)
    }
  }
  return (
    <fieldset className="nativeTool" disabled={busy}>
      {!plan && (
        <div className="flex">
          {!drill && (
            <select
              value={+restore}
              onChange={(e) => {
                mode(!!+e.target.value)
                say('')
              }}
            >
              <option value={0}>备份</option>
              <option value={1}>恢复</option>
            </select>
          )}
          <select
            value={id}
            onChange={(e) => {
              pick(e.target.value)
              say('')
            }}
          >
            {direct.map((x) => (
              <option key={x.id} value={x.id}>
                {x.env} · {x.name} / {x.kind}
              </option>
            ))}
          </select>
        </div>
      )}
      <b>
        {restore ? '写入' : '导出'} · {p.env} · {p.name} / {p.db}
      </b>
      <small>
        {p.host}:{p.port} · {p.user} · {p.tls ? '校验证书' : '未启用 TLS'}
      </small>
      {plan ? (
        <>
          <small>
            程序 · {plan.program}
            <br />
            文件 · {plan.file}
            {plan.digest && (
              <>
                <br />
                SHA-256 · {plan.digest}
              </>
            )}
          </small>
          <div className="flex">
            <input
              placeholder={'连接名 · ' + p.name}
              value={name}
              onChange={(e) => type(e.target.value)}
            />
            <input placeholder={'数据库 · ' + p.db} value={db} onChange={(e) => enter(e.target.value)} />
          </div>
          {!restore && (
            <label className="schedule">
              备份频率
              <select
                value={hours}
                onChange={(e) => schedule(Number(e.target.value))}
                disabled={!p.remember}
              >
                <option value={0}>仅本次</option>
                <option value={6}>每 6 小时</option>
                <option value={24}>每 24 小时</option>
                <option value={168}>每周</option>
              </select>
              <small>
                {!p.remember
                  ? '定时备份需要先在连接中启用系统凭据保存。'
                  : hours
                    ? '首次成功后启用。后续使用系统凭据，保存到同一目录，自动追加时间戳。默认仅应用运行且连接在线时执行。可在任务页配置后台授权和保留策略。'
                    : '可选定时备份，在任务页管理。'}
              </small>
            </label>
          )}
          {drill && (
            <label>
              将实际写入隔离库并保留结果。请输入「演练」确认
              <input value={proof} onChange={(e) => confirm(e.target.value)} />
            </label>
          )}
          <input
            type="password"
            autoComplete="off"
            placeholder="本次工具连接密码，执行后清除"
            value={password}
            onChange={(e) => auth(e.target.value)}
          />
        </>
      ) : (
        <label className="nativePath">
          <input type="checkbox" checked={manual} onChange={(e) => choose(e.target.checked)} />
          手动选择可信的 {tool} 程序
        </label>
      )}
      <small>
        {restore
          ? '仅限本机带校验清单的可信备份及独立非生产空库。恢复后比对普通表字段与行数，差异需人工处理。备份可包含可执行代码，请使用最小权限账号，暂停其他写入。' +
            (mysql ? 'MySQL 错误时可能部分写入，切勿直接重试。' : 'PostgreSQL 在单个事务中恢复。')
          : '备份前将统计普通表行数，可能耗时。请暂停写入，将敏感文件保存至受控目录。' +
            (mysql
              ? '生成 SQL，跳过触发器、事件和存储例程。'
              : '生成自定义归档，恢复时跳过所有者和权限。')}
      </small>
      <div className="flex">
        {plan && (
          <button
            onClick={() => {
              auth('')
              review(undefined)
            }}
          >
            返回
          </button>
        )}
        <div className="grow" />
        <button
          className="primary"
          disabled={
            busy ||
            (drill && !!plan && proof !== '演练') ||
            (restore && p.env === '生产') ||
            (!!plan && (name !== p.name || db !== p.db))
          }
          onClick={act}
        >
          {busy
            ? '正在处理…'
            : plan
              ? '确认' + (drill ? '演练' : restore ? '恢复' : '备份')
              : '选择文件并核对'}
        </button>
      </div>
      {status && <small role="status">{status}</small>}
    </fieldset>
  )
}
