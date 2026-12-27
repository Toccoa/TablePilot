import { useState } from 'react'
import { call, message } from './bridge'
export type Entry = {
  sourceId?: string
  id: string
  label: string
  state: string
  file: string
  detail: string
  bytes: number
  at: number
  restore: boolean
  hours: number
  background: boolean
  keep: number
}
export function ToolTasks({ items, retry }: { items: Entry[]; retry: (source: string) => void }) {
  const [confirm, ask] = useState(''),
    [error, fail] = useState(''),
    [policy, edit] = useState<Entry>(),
    [proof, type] = useState(''),
    [saving, lock] = useState(false)
  async function save() {
    if (!policy || saving) return
    try {
      lock(true)
      fail('')
      await call('ConfigurePlan', policy.id, proof, policy.background, policy.keep)
      edit(undefined)
      type('')
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  async function act(t: Entry) {
    if (
      confirm !== t.id &&
      (t.hours || ['排队中', '运行中'].includes(t.state) || t.state === '待核实')
    ) {
      ask(t.id)
      return
    }
    try {
      await call('ControlNative', t.id, !!t.hours)
      ask('')
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <div className="copyTasks toolTasks">
      {items.length > 0 && <b>原生备份与恢复</b>}
      {items.map((t) => (
        <article key={t.id} data-state={t.state}>
          <div className="flex">
            <b className="grow">{t.label}</b>
            <strong>{t.hours ? '每 ' + t.hours + ' 小时' : t.state}</strong>
          </div>
          <div className="flex">
            <small className="grow">
              {t.hours ? '下次执行 · ' : ''}
              {new Date(t.at).toLocaleString()}{' '}
              {!t.hours &&
                ' · ' +
                  (t.restore ? '已核验读取 ' : '已输出 ') +
                  (t.bytes / 1048576).toFixed(2) +
                  ' MiB'}
            </small>
            {t.hours > 0 && (
              <button
                className="textBtn"
                disabled={saving}
                onClick={() => {
                  edit(t)
                  type('')
                  ask('')
                  fail('')
                }}
              >
                策略…
              </button>
            )}
            <button className="textBtn" disabled={t.state === '停止中'} onClick={() => act(t)}>
              {confirm === t.id ? '确认' : ''}
              {t.hours
                ? '移除计划'
                : t.state === '停止中'
                  ? '等待停止…'
                  : ['排队中', '运行中'].includes(t.state)
                    ? '取消任务'
                    : '移除记录'}
            </button>
          </div>
          <small>
            {t.hours > 0 && (
              <>
                {t.background ? '允许后台' : '仅在线'} ·{' '}
                {t.keep ? '保留最近 ' + t.keep + ' 份，其余归档' : '保留全部'}
                <br />
              </>
            )}
            {t.detail}
          </small>
          <details className="jobPath">
            <summary>文件位置</summary>
            <small>{t.file}</small>
          </details>
          {!t.restore &&
            t.sourceId &&
            !t.hours &&
            ['未完成', '已请求取消', '已取消'].includes(t.state) && (
              <button className="textBtn" onClick={() => retry(t.sourceId!)}>
                重新核对并备份…
              </button>
            )}
          {policy?.id === t.id && (
            <div className="commitReview">
              <label className="flex">
                <input
                  type="checkbox"
                  checked={policy.background}
                  onChange={(e) => edit({ ...policy, background: e.target.checked })}
                />
                允许后台进程使用系统凭据备份
              </label>
              <small>
                退出后执行需要另行安装用户级调度任务，调用 TablePilot
                --backup-tick。仅在登录期间运行，错过不补跑。
              </small>
              <label>
                定时副本{' '}
                <select
                  value={policy.keep}
                  onChange={(e) => edit({ ...policy, keep: Number(e.target.value) })}
                >
                  {[0, 3, 7, 14, 30].map((n) => (
                    <option value={n} key={n}>
                      {n ? '最近 ' + n + ' 份' : '保留全部'}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                下次成功后，将策略启用以来超额的定时副本移入
                TablePilot-Archive。保留手动、首次及外部改动的文件，归档仍占用空间。
              </small>
              <div className="flex">
                <input
                  value={proof}
                  onChange={(e) => type(e.target.value)}
                  placeholder={'输入连接名 · ' + t.label}
                />
                <button onClick={() => edit(undefined)}>取消</button>
                <button className="primary" disabled={saving || proof !== t.label} onClick={save}>
                  保存策略
                </button>
              </div>
            </div>
          )}
          {confirm === t.id && (
            <p>
              {t.state === '待核实'
                ? '仅移除本机记录，不中止任务。'
                : t.hours
                  ? '移除计划将保留备份文件，不中止当前任务。'
                  : t.restore
                    ? '恢复可能已部分写入，取消后请检查目标库。'
                    : '未完成的备份会停止。'}{' '}
              <button onClick={() => ask('')}>返回</button>
            </p>
          )}
        </article>
      ))}
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
