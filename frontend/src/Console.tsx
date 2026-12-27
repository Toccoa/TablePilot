import { useRef, useState, useEffect } from 'react'
import { ChevronDown, LockKeyhole, UnlockKeyhole, Check, RotateCcw } from 'lucide-react'
import { Dialog } from './ui'
import type { Profile, Batch } from './data'
import { api, message } from './bridge'
import type { ConsoleReview, Session } from './bridge'

type Entry = { text: string; review: ConsoleReview }
function Timer({ start }: { start: number }) {
  const [n, set] = useState(0)
  useEffect(() => {
    const t = setInterval(() => set(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(t)
  }, [start])
  return (
    <span>
      {Math.floor(n / 60)}:{String(n % 60).padStart(2, '0')}
    </span>
  )
}
export function useConsole(
  source: Profile,
  tab: string,
  protect: (s: string) => void,
  disabled: boolean,
  report: (s: string, bad: boolean) => void,
) {
  const [session, set] = useState<Session>(),
    [manual, mode] = useState(true),
    [started, start] = useState(0)
  const [pending, review] = useState<Entry>(),
    [entries, log] = useState<Entry[]>([])
  const [dialog, modal] = useState(''),
    [error, fail] = useState(''),
    [busy, working] = useState(false)
  const [approved, approve] = useState(false),
    [name, confirm] = useState('')
  const mutex = useRef(false)
  const continuation = useRef<{ ok: (s: string) => void; bad: (e: Error) => void } | null>(null)
  const tx = !!session?.revision,
    prod = source.env === '生产'
  const batch = dialog === 'preview' && pending ? [pending] : entries
  const total = batch.reduce((n, p) => n + p.review.statements.length, 0)
  const remove = batch.some((p) => p.review.statements[0].change.op === 'delete')
  const endpoint =
    source.kind === 'SQLite'
      ? source.db
      : source.user + '@' + source.host + ':' + source.port + ' / ' + source.db
  function ask(d: string) {
    fail('')
    confirm('')
    approve(false)
    modal(d)
  }
  function back() {
    continuation.current?.bad(
      new Error('已取消本条写入，脚本已停止。此前执行到事务的变更仍需提交或回滚。'),
    )
    continuation.current = null
    if (dialog === 'preview' && session && pending)
      void api.dismissPreview(session.token, pending.review.id).catch(() => {})
    review(undefined)
    ask('')
  }
  async function perform(fn: () => Promise<void>) {
    if (mutex.current) return
    mutex.current = true
    working(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
      mutex.current = false
    }
  }
  function clear() {
    mode(true)
    set(undefined)
    protect('')
    log([])
    review(undefined)
    ask('')
  }
  function enable() {
    return perform(async () => {
      protect('开启中')
      try {
        const s = await api.openConsole(source.id, tab, name, manual)
        set(s)
        protect(manual ? '事务中' : '可写')
        start(Date.now())
        ask('')
        report(
          manual
            ? '已开启独立事务。可运行单条 SQL 或脚本，写入逐条确认。'
            : '单次写入已开启，仍需确认预览。',
          false,
        )
      } catch (e) {
        protect('')
        throw e
      }
    })
  }
  async function run(text: string, scriptRead?: boolean): Promise<Batch | true | string | undefined> {
    if (!session) return
    if (mutex.current || dialog) return true
    const read =
      scriptRead ??
      /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:SELECT|WITH|EXPLAIN|SHOW|DESC(?:RIBE)?)\b/i.test(text)
    if (read) return tx ? await api.readSQL(session.token, text) : undefined
    const plan = await api.previewSQL(session.token, text)
    review({ review: plan, text })
    ask('preview')
    if (scriptRead !== undefined)
      return new Promise<string>((ok, bad) => {
        continuation.current = { ok, bad }
      })
    return true
  }
  function finish() {
    if (!session) return
    return perform(async () => {
      if (dialog === 'exit') {
        await api.closeEdit(session.token)
        clear()
        report('已恢复只读', false)
        return
      }
      const out =
        dialog === 'preview'
          ? await api.applyEdit(session.token, pending!.review.id, name, approved)
          : await api.finishEdit(session.token, session.revision, dialog === 'commit', name)
      const failed =
        out.state === 'failed' ||
        out.state === 'unknown' ||
        (out.state === 'rolledback' && dialog !== 'rollback')
      if (out.state === 'active') {
        log([...entries, pending!])
        set({ ...session, revision: out.revision })
        review(undefined)
        ask('')
      } else if (out.state === 'failed') {
        review(undefined)
        ask('')
      } else clear()
      if (continuation.current) {
        const c = continuation.current
        continuation.current = null
        if (out.state === 'active') c.ok('已执行到事务 · ' + total + ' 行')
        else c.bad(new Error(out.message))
        return
      }
      report(out.message + (out.state === 'committed' ? ' · ' + total + ' 行操作' : ''), failed)
    })
  }
  const lock = busy || disabled
  const commit = dialog === 'commit',
    writing = dialog === 'preview' || commit
  const needsName = prod && (writing || dialog === 'enable')
  const titles: Record<string, string> = {
    enable: '开启 SQL 写入',
    preview: 'SQL 变更预览',
    commit: '提交事务前复核',
    rollback: '回滚当前事务？',
    exit: '退出写入模式？',
    history: '事务内已执行的语句',
  }
  const button =
    dialog === 'preview'
      ? tx
        ? '执行到事务'
        : '执行并提交'
      : commit
        ? '确认提交'
        : dialog === 'rollback'
          ? '确认回滚'
          : dialog === 'exit'
            ? '恢复只读'
            : manual
              ? '开始事务'
              : '开启单次写入'
  const controls = (
    <>
      {!session ? (
        <button
          disabled={lock}
          title="切换 SQL 写入模式"
          className="readonly consoleMode"
          onClick={() => ask('enable')}
        >
          <LockKeyhole size={13} />
          只读
          <ChevronDown size={12} />
        </button>
      ) : (
        <button
          disabled={lock}
          className="readonly consoleMode unlocked"
          onClick={() => ask(tx ? 'history' : 'exit')}
        >
          <UnlockKeyhole size={13} />
          {tx ? (
            <>
              事务中 <Timer start={started} />
            </>
          ) : (
            '单次写入'
          )}
        </button>
      )}
      {tx && (
        <div className="flex transactionButtons">
          <button className="textBtn cancelTx" disabled={lock} onClick={() => ask('rollback')}>
            <RotateCcw size={14} />
            回滚
          </button>
          <button
            className="textBtn commitTx"
            disabled={lock || !entries.length}
            title={entries.length ? '复核全部变更' : '暂无写入，点击回滚可结束空事务'}
            onClick={() => ask('commit')}
          >
            <Check size={14} />
            提交
          </button>
        </div>
      )}
      {dialog && (
        <Dialog wide={writing || dialog === 'history'} busy={busy} title={titles[dialog]} close={back}>
          <div className="body reviewBody consoleReview">
            <div className={'reviewTarget ' + (prod ? 'failure' : '')}>
              {source.env} · {source.name}
              <small>{endpoint}</small>
            </div>
            {dialog === 'enable' ? (
              <>
                <div className="segments">
                  <button className={manual ? 'on' : ''} onClick={() => mode(true)}>
                    手动事务
                  </button>
                  <button className={!manual ? 'on' : ''} onClick={() => mode(false)}>
                    单次提交
                  </button>
                </div>
                <p>
                  {manual
                    ? '立即开启本标签专属事务。执行后可查询、继续写入、提交或回滚。SQLite 会占用写锁，请及时结束。'
                    : '确认预览后执行并提交一条写入语句，成功后恢复只读。'}
                </p>
                <p className="hint">
                  支持单表 INSERT VALUES、UPDATE、DELETE。更新和删除必须带
                  WHERE。「运行」执行单条语句。手动事务下可用「脚本」依次执行，每条写入单独预览。
                  {manual && '事务内可用 SELECT 查询有主键的可编辑表，支持单表查询和 COUNT(*)。'}
                  {source.kind === 'PostgreSQL' && '未指定 schema 时使用 public。'}
                </p>
                {prod && !source.allowProduction && (
                  <p className="failure">此生产连接未允许写入，请检查连接配置。</p>
                )}
              </>
            ) : dialog === 'rollback' ? (
              <p>
                将撤销本标签内的 {entries.length} 条语句，共 {total} 行操作，编辑器文本保留。
              </p>
            ) : dialog === 'exit' ? (
              <p>当前没有未提交事务。</p>
            ) : (
              <>
                <div className="flex counts">
                  <b>
                    {batch.length} 条语句 · {total} 行操作
                  </b>
                  <div className="grow" />
                  {dialog === 'preview' ? (tx ? '手动事务' : '直接提交') : '尚未提交'}
                </div>
                <div className="sqlList">
                  {batch.length === 0 && <section>还没有执行写入。可点击「回滚」结束空事务。</section>}
                  {batch.map(({ text, review: r }, i) => (
                    <section key={i}>
                      <b>
                        {r.target} · {r.statements.length} 行
                      </b>
                      <pre>{text}</pre>
                      {r.statements.map((p, j) => (
                        <details key={j} open={j === 0}>
                          <summary>
                            {p.change.op.toUpperCase()}　
                            {r.columns
                              .map((col, k) =>
                                col.primary
                                  ? col.name +
                                    ' = ' +
                                    JSON.stringify(
                                      p.before ? p.before[k] : (p.change.values[k] ?? 'DEFAULT'),
                                    )
                                  : '',
                              )
                              .filter(Boolean)
                              .join(' · ')}
                          </summary>
                          {r.columns.map((col, k) => {
                            const has = k in p.change.values
                            if (!has && p.change.op !== 'delete') return null
                            return (
                              <div className="diffLine" key={k}>
                                <span>{col.name}</span>
                                {p.before && <code>{JSON.stringify(p.before[k])}</code>}
                                {has && (
                                  <code className="newValue">
                                    → {JSON.stringify(p.change.values[k])}
                                  </code>
                                )}
                              </div>
                            )
                          })}
                          <pre>{p.sql}</pre>
                          <code>绑定参数　{JSON.stringify(p.args)}</code>
                        </details>
                      ))}
                    </section>
                  ))}
                </div>
                <p className="hint">
                  仅对已预览记录逐行执行，更新和删除会按主键复核原值。触发器或级联可能影响其他行。
                  {tx && !commit ? '执行失败会回滚整个事务。' : '提交后无法撤销。'}
                </p>
                {writing && remove && (
                  <label className="flex danger">
                    <input
                      type="checkbox"
                      checked={approved}
                      onChange={(e) => approve(e.target.checked)}
                    />
                    确认删除范围及级联影响
                  </label>
                )}
              </>
            )}
            {needsName && (
              <label className="flex">
                输入生产连接名 {source.name}
                <input value={name} onChange={(e) => confirm(e.target.value)} />
              </label>
            )}
            {error && (
              <span role="alert" className="failure">
                {error}
              </span>
            )}
          </div>
          <footer>
            <button disabled={busy} onClick={back}>
              返回
            </button>
            {dialog !== 'history' && (
              <button
                className="primary consoleConfirm"
                disabled={
                  busy ||
                  (needsName && (!source.allowProduction || name !== source.name)) ||
                  (writing && remove && !approved)
                }
                onClick={dialog === 'enable' ? enable : finish}
              >
                {busy ? '处理中…' : button}
              </button>
            )}
          </footer>
        </Dialog>
      )}
    </>
  )
  return { controls, run, tx, enabled: !!session, busy }
}
