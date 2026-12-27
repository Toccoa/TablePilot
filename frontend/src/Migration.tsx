import { useState } from 'react'
import type { Profile } from './data'
import type { DesignReview, DesignRequest } from './Design'
import { Dialog } from './ui'
import { api, call, message } from './bridge'
export function Migration({
  p,
  request,
  done,
}: {
  p: Profile
  request: DesignRequest
  done: () => void
}) {
  const [review, set] = useState<DesignReview>(),
    [busy, lock] = useState(false),
    [proof, type] = useState(''),
    [name, check] = useState(''),
    [error, fail] = useState('')
  async function act() {
    lock(true)
    fail('')
    try {
      if (!review) {
        type('')
        check('')
        set(await call<DesignReview>('PreviewMigration', p.id, request))
        return
      }
      await api.applyDesign(review.token, proof, name)
      set(undefined)
      done()
    } catch (e) {
      set(undefined)
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <button className="reviewMigration" disabled={busy} onClick={act}>
        预览执行此项…
      </button>
      {error && <p role="alert">{error}</p>}
      {review && (
        <Dialog busy={busy} title="确认结构迁移" close={() => set(undefined)}>
          <div className="body prism">
            <b>
              {p.env} · {p.name} / {request.schema}
            </b>
            <small>
              {p.kind} · {p.kind === 'SQLite' ? p.db : p.host + ':' + p.port + '/' + p.db}
            </small>
            <pre className="codeblock">{review.sql}</pre>
            <small>
              只执行以上单条变更，未包含其他约束或索引。请确认已备份并检查依赖。
              {p.kind === 'MySQL' ? 'MySQL 隐式提交，无法事务回滚。' : '执行时将锁定相关结构。'}
              预览两分钟有效，执行结果记入本地审计。
            </small>
            <label>
              输入目标表名 {request.table}
              <input autoFocus value={proof} onChange={(e) => type(e.target.value)} />
            </label>
            {p.env === '生产' && (
              <label>
                确认生产连接名
                <input value={name} onChange={(e) => check(e.target.value)} />
              </label>
            )}
          </div>
          <footer>
            <button disabled={busy} onClick={() => set(undefined)}>
              取消
            </button>
            <div className="grow" />
            <button
              disabled={busy || proof !== request.table || (p.env === '生产' && name !== p.name)}
              className="primary"
              onClick={act}
            >
              确认执行并记录
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
