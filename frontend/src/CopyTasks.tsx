import { useState } from 'react'
import { message, call } from './bridge'
export type Task = {
  id: string
  label: string
  name: string
  table: string
  blocks: boolean
  state: string
  detail: string
  rows: number
  total: number
  at: number
}
export function CopyTasks({ list }: { list: Task[] }) {
  const [selected, select] = useState(''),
    [proof, enter] = useState(''),
    [name, type] = useState(''),
    [status, say] = useState(''),
    [busy, lock] = useState(false)
  async function act(t: Task, op: string) {
    lock(true)
    say('')
    try {
      if (op === 'resume') await call('ResumeCopy', t.id, proof, name)
      else await call('ControlCopy', t.id, op === 'forget')
      select('')
    } catch (e) {
      say(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <div className="copyTasks">
      {list.length > 0 && <b>表迁移与逻辑恢复</b>}
      {list.map((t) => (
        <article key={t.id} data-state={t.state}>
          <div className="flex">
            <b className="grow">{t.label}</b>
            <strong>{t.state}</strong>
          </div>
          <progress max={Math.max(1, t.total)} value={t.rows} />
          <div className="flex">
            <small className="grow">
              {t.blocks ? '已提交' : '处理进度'} · {t.rows.toLocaleString()} / {t.total.toLocaleString()}{' '}
              行
            </small>
            {['排队中', '运行中', '停止中'].includes(t.state) ? (
              <button disabled={busy || t.state === '停止中'} onClick={() => act(t, 'cancel')}>
                {t.state === '停止中' ? '等待停止…' : '取消任务'}
              </button>
            ) : (
              <>
                {t.blocks && t.state === '暂停' && (
                  <button
                    className="textBtn"
                    onClick={() => {
                      select(t.id)
                      enter('')
                      type('')
                    }}
                  >
                    续传…
                  </button>
                )}
                <button
                  className="textBtn"
                  disabled={busy}
                  onClick={() => {
                    if (t.blocks && t.state === '暂停' && selected !== 'forget' + t.id)
                      select('forget' + t.id)
                    else void act(t, 'forget')
                  }}
                >
                  {selected === 'forget' + t.id ? '确认丢弃断点' : '移除记录'}
                </button>
              </>
            )}
          </div>
          <small>{t.detail || '恢复前会重新检查源数据与目标前缀'}</small>
          {selected === 'forget' + t.id && (
            <p>
              仅移除断点，已提交的数据会保留。<button onClick={() => select('')}>返回</button>
            </p>
          )}
          {selected === t.id && (
            <div className="copyProof">
              <input
                placeholder={'目标表名 · ' + t.table}
                value={proof}
                onChange={(e) => enter(e.target.value)}
              />
              <input
                placeholder={'连接名 · ' + t.name}
                value={name}
                onChange={(e) => type(e.target.value)}
              />
              <button
                disabled={busy || proof !== t.table || name !== t.name}
                onClick={() => act(t, 'resume')}
              >
                核验并续传
              </button>
            </div>
          )}
        </article>
      ))}
      <small role="alert">{status}</small>
    </div>
  )
}
