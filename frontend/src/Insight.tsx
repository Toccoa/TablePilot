import { useState } from 'react'
import type { Profile, Result } from './data'
import { Dialog } from './ui'
import { secret } from './recovery'
import { elapsedDelta, planDelta, aggregate, analyze, type Trace } from './diagnostics'
export type PlanRecord = { partial?: boolean; result: Result; text: string; at: number }
export function Graph({
  plan,
  p,
  close,
  records,
  clear,
}: {
  records: PlanRecord[]
  clear: () => void
  plan: Result
  p: Profile
  close: () => void
}) {
  const key =
    (import.meta.env.MODE === 'smoke' ? 'tablepilot.smoke.desk' : 'tablepilot.desk') + '.plans.' + p.id
  function saved() {
    try {
      const a = JSON.parse(localStorage.getItem(key) || '[]') as PlanRecord[]
      return a
        .filter(
          (r) =>
            typeof r.text === 'string' && Array.isArray(r.result?.rows) && Array.isArray(r.result?.cols),
        )
        .slice(0, 12)
    } catch {
      return []
    }
  }
  const [confirm, ask] = useState(false),
    [status, say] = useState(''),
    [pinned, pin] = useState(saved)
  const merged = [...records, ...pinned.filter((x) => !records.some((y) => x.at === y.at))]
  const [raw, toggle] = useState(false)
  const [compare, open] = useState(false),
    [base, choose] = useState(1),
    [active, set] = useState(merged)
  const old = active[base],
    cur = active[0]
  const delta =
    old && cur && !old.partial && !cur.partial && old.text === cur.text
      ? planDelta(p.kind, old.result, cur.result)
      : undefined
  const signed = (n: number) => (n > 0 ? '+' + n : String(n))
  function keep() {
    try {
      if (!cur || cur.partial || secret.test(JSON.stringify(cur)))
        throw Error('计划含敏感标记或已截断，无法保存')
      const all = [cur, ...saved().filter((x) => x.at !== cur.at)].slice(0, 12)
      if (JSON.stringify(all).length > 524288) throw Error('计划占用超过 512K 字符，请先清理旧基线')
      localStorage.setItem(key, JSON.stringify(all))
      pin(all)
      say('基线已保存')
    } catch (e) {
      say(String(e))
    } finally {
      ask(false)
    }
  }
  const { items, scans, sorts, focus, total } = analyze(p.kind, plan)
  const costs = items.some((n) => n.cost !== undefined)
  const max = Math.max(total ?? 0, ...items.map((n) => (costs ? n.cost : n.rows) ?? 0)) || 1
  const [hot, sort] = useState(false)
  const listed = hot ? focus : items.map((n, i) => ({ n, i }))
  return (
    <Dialog title={'执行计划 · ' + p.kind} wide close={close}>
      <div className="body studio advanced">
        <div className="flex">
          <div className="segments">
            <button
              className={!raw ? 'on' : ''}
              onClick={() => {
                open(false)
                toggle(false)
              }}
            >
              执行路径
            </button>
            <button
              className={raw ? 'on' : ''}
              onClick={() => {
                open(false)
                toggle(true)
              }}
            >
              原始计划
            </button>
          </div>
          <button
            className="textBtn planHistory"
            disabled={active.length < 2}
            onClick={() => open(!compare)}
          >
            {compare ? '返回计划' : '历史对比 · ' + active.length}
          </button>
          <button
            className="textBtn keepPlan"
            disabled={!cur || pinned.some((r) => r.at === cur.at)}
            onClick={() => ask(true)}
          >
            保存基线
          </button>
          <div className="grow" />
          <b>
            {items.length} 个节点 · {items.filter((n) => n.alert).length} 处提示
          </b>
        </div>
        {confirm && (
          <div className="flex">
            <small>SQL 和计划可能含敏感条件，将明文保存在此设备，每连接最多 12 份。</small>
            <button onClick={() => ask(false)}>取消</button>
            <button className="primary confirmPlan" onClick={keep}>
              确认保存
            </button>
          </div>
        )}
        {status && <small>{status}</small>}
        <small>
          仅 EXPLAIN，未运行 ANALYZE。
          {p.kind === 'SQLite'
            ? '按数据库返回的父子关系展示。'
            : p.kind === 'MySQL'
              ? '条长表示连接前缀或排序成本，缺少成本时显示行数。'
              : '条长表示估算的累计成本，不能相加。'}
          扫描也可能是小表的合理路径。
        </small>
        {compare && active[base] && (
          <div className="graph planPair">
            <div className="flex">
              <label>
                历史基线　
                <select value={base} onChange={(e) => choose(+e.target.value)}>
                  {active.slice(1).map((r, i) => (
                    <option key={i} value={i + 1}>
                      #{active.length - i - 1} · {new Date(r.at).toLocaleTimeString()} ·{' '}
                      {pinned.some((x) => x.at === r.at) ? '已存 · ' : ''}
                      {r.text.slice(0, 28)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grow" />
              <button
                className="textBtn"
                onClick={() => {
                  localStorage.removeItem(key)
                  pin([])
                  say('本连接已保存的基线已清空')
                  clear()
                  set(active.slice(0, 1))
                  open(false)
                }}
              >
                清空本连接基线与本页历史
              </button>
            </div>
            <div className="trend">
              {delta ? (
                <>
                  <b>{delta.warning ? '可能回归' : '未触发回归提示'}</b> ·{' '}
                  {delta.pct != null ? '估算成本 ' + signed(delta.pct) + '% · ' : ''}扫描变化{' '}
                  {signed(delta.scans)} · 排序变化 {signed(delta.sorts)}
                </>
              ) : (
                '语句不同或计划截断，仅作并排参考'
              )}
            </div>
            <div className="planColumns">
              {[active[base], active[0]].map((r, i) => {
                const a = analyze(p.kind, r.result)
                return (
                  <section key={i}>
                    <b>
                      {i ? '本次' : '基线'} · {new Date(r.at).toLocaleTimeString()}
                    </b>
                    <pre>{r.text}</pre>
                    <strong>{a.total == null ? a.items.length + ' 个节点' : '成本 ' + a.total}</strong>
                    <small>
                      扫描 {a.scans} · 排序或临时结构 {a.sorts}
                    </small>
                    {a.items.map((n, j) => (
                      <div
                        key={j}
                        className={'node ' + (n.alert ? 'warn' : '')}
                        style={{ marginLeft: Math.min(n.depth, 5) * 8 }}
                      >
                        <b>{n.label}</b>
                        <small>
                          {n.cost != null ? '成本 ' + n.cost + '  ' : ''}
                          {n.rows != null ? '预计 ' + n.rows + ' 行' : ''}
                        </small>
                      </div>
                    ))}
                  </section>
                )
              })}
            </div>
            <small>
              相同 SQL 的估算成本上升 ≥ 20%、扫描或排序增加时提示。实测耗时趋势见慢查询分析。
            </small>
          </div>
        )}
        {!compare && !raw && (
          <div className="graph">
            <div className="planStats">
              <section>
                <small>{p.kind === 'SQLite' ? '访问路径' : '优化器总成本'}</small>
                <b>{p.kind === 'SQLite' ? items.length : (total?.toLocaleString() ?? '未提供')}</b>
              </section>
              <section>
                <small>扫描提示</small>
                <b>{scans}</b>
              </section>
              <section>
                <small>排序 / 临时结构</small>
                <b>{sorts}</b>
              </section>
              <button className="textBtn" disabled={!focus.length} onClick={() => sort(!hot)}>
                {hot ? '完整路径' : '优先排查'} · {focus.length}
              </button>
            </div>
            {!items.length && <p>计划格式不支持或已截断，请查看原始计划。</p>}
            {listed.map(({ n, i }) => (
              <div
                className={'node ' + (n.alert ? 'warn' : '')}
                key={i}
                style={{ marginLeft: hot ? 0 : Math.min(n.depth, 10) * 19 }}
              >
                <div className="flex">
                  <b>{n.label}</b>
                  <div className="grow" />
                  <small>
                    {n.rows !== undefined ? '预计 ' + n.rows.toLocaleString() + ' 行' : ''}
                    {n.cost !== undefined ? ' · 成本 ' + n.cost : ''}
                  </small>
                </div>
                {(costs ? n.cost : n.rows) !== undefined && (
                  <div className="track">
                    <i
                      style={{
                        width: Math.max(1, (((costs ? n.cost : n.rows) ?? 0) / max) * 100) + '%',
                      }}
                    />
                  </div>
                )}
                {n.cost !== undefined && total !== undefined && total > 0 && (
                  <small>
                    {p.kind === 'PostgreSQL' ? '累计成本' : '局部估算'}占根节点{' '}
                    {((100 * n.cost) / total).toFixed(1)}%
                    {n.startup !== undefined ? ' · 启动成本 ' + n.startup : ''}
                  </small>
                )}
                {n.note && <code>{n.note}</code>}
                {n.alert && <small className="signal">{n.alert}</small>}
              </div>
            ))}
          </div>
        )}
        <div className="plan" hidden={!raw || compare}>
          <table>
            <thead>
              <tr>
                {plan.cols.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {plan.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j}>{String(v ?? 'NULL')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Dialog>
  )
}
const thresholdKey = import.meta.env.MODE === 'smoke' ? 'tablepilot.smoke.slow' : 'slowThreshold'
export function Slow({
  list,
  dbs,
  close,
  open,
}: {
  list: Trace[]
  dbs: Profile[]
  close: () => void
  open: (r: Trace) => void
}) {
  const [threshold, change] = useState(Number(localStorage[thresholdKey] ?? 1000)),
    [source, choose] = useState('')
  const all = list.filter((r) => !source || r.source === source)
  const groups = aggregate(all, threshold)
  return (
    <Dialog title="慢查询分析" wide close={close}>
      <div className="body studio advanced">
        <div className="flex">
          <select value={source} onChange={(e) => choose(e.target.value)}>
            <option value="">全部连接</option>
            {dbs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <div className="grow" />
          <label>
            阈值 ≥{' '}
            <input
              type="number"
              min={0}
              max={3600000}
              value={threshold}
              onChange={(e) => {
                const n = Math.min(3600000, Math.max(0, +e.target.value))
                change(n)
                localStorage[thresholdKey] = String(n)
              }}
            />{' '}
            ms
          </label>
        </div>
        <b>
          {all.length} 次记录 · {all.filter((r) => r.failed).length} 次失败 · {groups.length} 组达到阈值
        </b>
        <small>
          仅统计本机控制台记录。按连接和近似 SQL 模板分组，耗时包括结果读取。成功样本计算均值与
          P95，点击最慢样本可在新标签中检查执行计划。
        </small>
        <div className="catalogList slowList">
          {groups.map(({ worst, count, slow, avg, p95 }, i) => (
            <button key={i} onClick={() => open(worst)}>
              <div className="flex">
                <b>
                  {dbs.find((p) => p.id === worst.source)?.name} · 最慢 {worst.ms} ms
                </b>
                <div className="grow" />
                <small>
                  慢 {slow}/{count} · 平均 {avg} ms · P95 {p95} ms
                </small>
              </div>
              <div className="track">
                <i
                  style={{
                    width: Math.max(1, (100 * worst.ms) / Math.max(1, groups[0].worst.ms)) + '%',
                  }}
                />
              </div>
              <code>{worst.sql}</code>
              {(() => {
                const d = elapsedDelta(all, worst)
                return (
                  d && (
                    <small>
                      {d.warning ? '可能回归 · ' : ''}同 SQL 同行数 · 前 3 次与最近 3 次中位耗时{' '}
                      {d.prior} → {d.recent} ms
                    </small>
                  )
                )
              })()}
              <small>
                {new Date(worst.at).toLocaleString()} · 已返回 {worst.rows} 行
              </small>
            </button>
          ))}
          {!groups.length && <small>没有达到阈值的查询。将阈值调到 0 可查看所有成功样本。</small>}
        </div>
      </div>
    </Dialog>
  )
}
