import { Migration } from './Migration'
import { useEffect, useState } from 'react'
import { ArrowLeftRight, Copy, Download, Plus, Trash2 } from 'lucide-react'
import type { Profile } from './data'
import { api, message } from './bridge'
import { migration, scriptFor, undoFor, type Step, type Version } from './migrate'
import { Icon, copy } from './ui'
export function Versions({
  changed,
  p,
  schema,
  peers,
}: {
  changed: () => void
  p: Profile
  schema: string
  peers: { p: Profile; schema: string }[]
}) {
  const [peer, choose] = useState(''),
    [undo, revert] = useState(false)
  const candidates = peers.filter((x) => x.p.id !== p.id || x.schema !== schema)
  const key = (x: (typeof peers)[number]) => JSON.stringify([x.p.id, x.schema])
  const remote = candidates.find((x) => key(x) === peer)
  const labelOf = (db: Profile, ns: string) => db.env + ' · ' + db.name + ' / ' + ns
  const endpoint = (db: Profile) =>
    db.kind === 'SQLite' ? db.db : db.host + ':' + db.port + '/' + db.db
  const [list, set] = useState<Version[]>([]),
    [a, left] = useState(''),
    [b, right] = useState(''),
    [label, text] = useState(''),
    [status, say] = useState(''),
    [busy, lock] = useState(false)
  const [steps, show] = useState<Step[]>(),
    [index, select] = useState(0),
    [sql, preview] = useState(false),
    [mode, ask] = useState<'new' | 'delete' | ''>('')
  const target = list.find((v) => v.id === a)
  const name = (id: string) => list.find((v) => v.id === id)?.name ?? '当前结构'
  function reset() {
    revert(false)
    show(undefined)
    select(0)
    preview(false)
    say('')
    ask('')
    text('')
  }
  async function refresh() {
    const rows = await api.versions(p.id, schema)
    set(rows)
    left(rows[0]?.id || '')
    right('')
  }
  useEffect(() => {
    refresh().catch((e) => say(message(e)))
  }, [])
  async function perform() {
    if (busy) return
    lock(true)
    say('')
    try {
      if (mode) {
        if (mode === 'new') await api.saveVersion(p.id, schema, label)
        else await api.deleteVersion(p.id, schema, a, label)
        reset()
        await refresh()
        say(mode === 'new' ? '已保存结构快照' : '已移除本地版本')
      } else {
        const base = await api.version(p.id, schema, peer ? '' : a)
        const next = remote
          ? await api.version(remote.p.id, remote.schema, '')
          : await api.version(p.id, schema, b)
        if ([...base, ...next].some((t) => t.partial)) say('依赖信息不完整，请复核顺序')
        revert(false)
        select(0)
        show(migration(p.kind, schema, base, next))
        preview(false)
      }
    } catch (e) {
      show(undefined)
      say(message(e))
    } finally {
      lock(false)
    }
  }
  const script = steps
    ? '-- 应用连接 · ' +
      labelOf(p, schema).replace(/[^\p{L}\p{N}_. -]/gu, '_') +
      '\n' +
      (undo ? undoFor : scriptFor)(
        steps,
        p.kind,
        schema,
        labelOf(p, schema) + ' · ' + name(peer ? '' : a),
        remote ? labelOf(remote.p, remote.schema) : name(b),
      )
    : ''
  const item = steps?.[index]
  return (
    <div className="versionLab">
      <div className="labBar compareScope" inert={busy}>
        <label>
          结构来源
          <select
            aria-label="结构来源"
            value={peer}
            onChange={(e) => {
              reset()
              choose(e.target.value)
            }}
          >
            <option value="">本地版本与当前结构</option>
            {candidates.map((x) => (
              <option key={key(x)} value={key(x)}>
                {labelOf(x.p, x.schema)}
              </option>
            ))}
          </select>
        </label>
        <div className="grow" />
        <small title={endpoint(p)}>脚本应用于　{labelOf(p, schema)}</small>
      </div>
      <div className="labBar" inert={busy}>
        {peer ? (
          <small>
            来源　{remote && endpoint(remote.p)}　→　应用到　{endpoint(p)}
          </small>
        ) : (
          [a, b].map((v, i) => (
            <div className="flex" key={i}>
              {i === 1 && (
                <Icon
                  label="交换迁移方向"
                  onClick={() => {
                    reset()
                    left(b)
                    right(a)
                  }}
                >
                  <ArrowLeftRight />
                </Icon>
              )}
              <label>
                {i ? '目标' : '基线'}
                <select
                  value={v}
                  onChange={(e) => {
                    reset()
                    ;(i ? right : left)(e.target.value)
                  }}
                >
                  <option value="">当前结构</option>
                  {list.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} · {x.count} 项
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ))
        )}
        <button
          className="primary diffVersion"
          disabled={(peer ? !remote : a === b) || !!mode}
          onClick={perform}
        >
          比较
        </button>
        <div className="grow" />
        {!peer && target && (
          <Icon
            label="删除基线版本"
            onClick={() => {
              reset()
              ask('delete')
            }}
          >
            <Trash2 />
          </Icon>
        )}
        <button
          hidden={!!peer}
          className="textBtn newVersion"
          onClick={() => {
            reset()
            ask('new')
          }}
        >
          <Plus />
          保存版本
        </button>
      </div>
      {mode ? (
        <div className="versionPrompt">
          <b>
            {mode === 'new'
              ? '将可见表结构、索引、外键和视图定义保存至本机'
              : '移除本地版本 ' + target?.name + '？'}
          </b>
          <p>
            {mode === 'new'
              ? '不保存数据行。默认值、注释及视图 SQL 可能包含敏感常量，快照以明文保存在本机。'
              : '不会删除数据库对象。请准确输入版本名。'}
          </p>
          <div className="flex">
            <input
              autoFocus
              className="versionName"
              value={label}
              placeholder="版本名称"
              onChange={(e) => text(e.target.value)}
            />
            <button disabled={busy} onClick={reset}>
              取消
            </button>
            <button
              className="primary commitVersion"
              disabled={busy || !label.trim() || (mode === 'delete' && label !== target?.name)}
              onClick={perform}
            >
              {mode === 'new' ? '确认保存' : '确认删除'}
            </button>
          </div>
        </div>
      ) : steps?.length ? (
        <>
          <div className="labBar">
            <div className="segments">
              <button className={!sql ? 'on' : ''} onClick={() => preview(false)}>
                差异 {steps.length}
              </button>
              <button
                className={sql && !undo ? 'on migrationSQL' : 'migrationSQL'}
                onClick={() => {
                  revert(false)
                  preview(true)
                }}
              >
                迁移脚本
              </button>
              <button
                className={sql && undo ? 'on undoSQL' : 'undoSQL'}
                onClick={() => {
                  revert(true)
                  preview(true)
                }}
              >
                回滚草稿
              </button>
            </div>
            <small>
              {undo ? '仅注释 · 不恢复数据' : steps.filter((s) => !s.sql).length + ' 项需手动复核'}
            </small>
            <div className="grow" />
            <button className="textBtn" onClick={() => copy(script, say)}>
              <Copy />
              复制 SQL
            </button>
            <button
              className="textBtn"
              onClick={() =>
                api
                  .save('SQL', script)
                  .then((ok) => ok && say('脚本已导出'))
                  .catch((e) => say(message(e)))
              }
            >
              <Download />
              导出 SQL
            </button>
          </div>
          {sql ? (
            <pre className="migrationText">{script}</pre>
          ) : (
            <div className="changeset">
              <section>
                {steps.map((s, i) => (
                  <button key={i} className={index === i ? 'chosen' : ''} onClick={() => select(i)}>
                    <small>{s.change}</small>
                    <b className="truncate">{s.object}</b>
                  </button>
                ))}
              </section>
              {item && (
                <div>
                  <b>{item.object}</b>
                  <small>基线 · {name(peer ? '' : a)}</small>
                  <pre>{item.before || '—'}</pre>
                  <small>目标 · {remote ? labelOf(remote.p, remote.schema) : name(b)}</small>
                  <pre>{item.after || '—'}</pre>
                  <small>{item.sql ? '脚本预览' : '需要手动编写，脚本仅记录提示'}</small>
                  {item.sql && <pre>{item.sql}</pre>}
                  {item.sql &&
                    item.request &&
                    (!a || remote) &&
                    (!remote || remote.p.kind === p.kind) && (
                      <Migration
                        key={index}
                        p={p}
                        request={item.request}
                        done={() => {
                          reset()
                          changed()
                          void perform()
                        }}
                      />
                    )}
                </div>
              )}
            </div>
          )}
        </>
      ) : steps ? (
        <div className="empty">可见结构一致</div>
      ) : (
        <section className="versionTimeline" hidden={!!peer}>
          {!list.length ? (
            <div className="empty">保存首个版本后，可对比实时结构或任意两个版本。</div>
          ) : (
            list.map((x) => (
              <button
                key={x.id}
                className={x.id === a ? 'chosen' : ''}
                onClick={() => {
                  reset()
                  left(x.id)
                }}
              >
                <b>{x.name}</b>
                <small>{x.count} 项</small>
                <div className="grow" />
                {new Date(x.at).toLocaleString()}
              </button>
            ))
          )}
        </section>
      )}
      <small role="status">
        {busy
          ? '正在读取元数据…'
          : status || '基线 → 目标 · 以当前结构为基线可逐项预览执行。请核对可见范围、特殊约束与权限。'}
      </small>
    </div>
  )
}
