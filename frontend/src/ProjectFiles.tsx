import { useState, useEffect } from 'react'
import { api, message } from './bridge'
import type { Profile, Tab } from './data'
import { Dialog } from './ui'
import { snapshot, restore, type Desk } from './recovery'
export function ProjectFiles({
  root,
  profiles,
  desk,
  open,
  resume,
  close,
}: {
  root: string
  profiles: Profile[]
  desk: Desk
  open: (t: Tab) => void
  resume: (d: Desk) => void
  close: () => void
}) {
  const [dir, setDir] = useState(localStorage.getItem(root + '.dir') || ''),
    [listing, list] = useState<Awaited<ReturnType<typeof api.directory>>>(),
    [filter, search] = useState(''),
    [status, say] = useState(''),
    [stamp, save] = useState(localStorage.getItem(root + '.desk')),
    [pending, ask] = useState(''),
    [busy, lock] = useState(false),
    [source, pick] = useState(profiles[0]?.id || '')
  const previous = restore(stamp),
    saved = snapshot(desk),
    accepted = restore(saved)
  const missing = previous.tabs.filter((t) => !profiles.some((p) => p.id === t.source))
  async function act(task: () => Promise<void>) {
    if (busy) return
    lock(true)
    say('')
    try {
      await task()
    } catch (e) {
      say(message(e))
    } finally {
      lock(false)
    }
  }
  async function refresh(key = dir) {
    list(undefined)
    if (key) list(await api.directory(key))
  }
  useEffect(() => {
    void act(() => refresh())
  }, [])
  async function attach(key: string) {
    try {
      if (key) localStorage.setItem(root + '.dir', key)
      else localStorage.removeItem(root + '.dir')
    } catch (e) {
      if (key) await api.releaseDir(key)
      throw e
    }
    setDir(key)
    ask('')
    if (dir) await api.releaseDir(dir)
    await refresh(key)
  }
  return (
    <Dialog
      title="项目脚本与工作区"
      wide
      close={() => {
        if (!busy) close()
      }}
      busy={busy}
    >
      <div className="body projectHub" inert={busy}>
        <section>
          <div className="flex">
            <b>SQL 目录</b>
            <div className="grow" />
            {dir && (
              <>
                <button onClick={() => act(() => refresh())}>刷新</button>
                <button onClick={() => ask('unlink')}>解除</button>
              </>
            )}
            <button
              className="textBtn bindDir"
              disabled={!!dir}
              title={dir ? '请先解除当前目录，再关联新目录' : undefined}
              onClick={() =>
                act(async () => {
                  const key = await api.pickDir()
                  if (key) await attach(key)
                })
              }
            >
              {dir ? '已关联' : '关联目录…'}
            </button>
          </div>
          <p className="truncate" title={listing?.path}>
            {listing?.path || '选择本机文件夹后，将记住路径，仅打开 SQL 副本。'}
          </p>
          <div className="flex">
            <input placeholder="筛选文件名" value={filter} onChange={(e) => search(e.target.value)} />
            <select aria-label="脚本目标连接" value={source} onChange={(e) => pick(e.target.value)}>
              {!profiles.length && <option value="">请先连接项目数据库</option>}
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.env} · {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="fileListing">
            {listing?.files
              .filter((f) => f.toLowerCase().includes(filter.toLowerCase()))
              .map((f) => (
                <button
                  className="truncate"
                  title={f}
                  key={f}
                  disabled={!source}
                  onClick={() =>
                    act(async () => {
                      const text = await api.projectSQL(dir, f)
                      open({
                        source,
                        text,
                        title: f.split('/').at(-1)! + ' · 副本',
                        id: '',
                        restored: true,
                      })
                    })
                  }
                >
                  {f}
                </button>
              ))}
          </div>
          <small>
            {listing?.partial ? '仅列出部分文件 · ' : ''}
            {listing?.files.length || 0} 个脚本 · 不自动执行，不写回源文件
          </small>
        </section>
        <section>
          <b>工作区快照</b>
          <p>
            手动保存本项目主窗口中的标签、SQL 和分屏。恢复时追加副本，保留现有草稿。SQL
            明文保存在本机，不含凭证配置和结果。
          </p>
          <button
            disabled={!accepted.tabs.length}
            className="primary keepProject"
            onClick={() => ask('save')}
          >
            保存当前工作区 · {accepted.tabs.length}
          </button>
          {desk.tabs.length !== accepted.tabs.length && <p>已排除敏感、超长或超限的标签。</p>}
          {stamp && (
            <>
              <div className="fileListing">
                {previous.tabs.map((t) => (
                  <p key={t.id}>
                    {t.title} · {profiles.find((p) => p.id === t.source)?.name || '未连接或已移出项目'}
                  </p>
                ))}
              </div>
              <div className="flex">
                <button
                  disabled={!!missing.length}
                  className="textBtn restoreProject"
                  onClick={() => resume(previous)}
                >
                  恢复工作区
                </button>
                <button onClick={() => ask('delete')}>清除快照</button>
              </div>
            </>
          )}
        </section>
      </div>
      <footer>
        <small className="failure">{status}</small>
        {pending && (
          <>
            <small>
              {pending === 'save'
                ? '确认保存到本机并替换旧快照？'
                : pending === 'unlink'
                  ? '解除后将清除路径和该目录的重构回滚记录，保留磁盘文件。继续？'
                  : '删除工作区快照？'}
            </small>
            <button onClick={() => ask('')}>返回</button>
            <button
              className="primary confirmProject"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  if (pending === 'unlink') return attach('')
                  if (pending === 'save') {
                    localStorage.setItem(root + '.desk', saved)
                    save(saved)
                  } else {
                    localStorage.removeItem(root + '.desk')
                    save(null)
                  }
                  ask('')
                })
              }
            >
              确认
            </button>
          </>
        )}
        <div className="grow" />
        <button onClick={close} disabled={busy}>
          关闭
        </button>
      </footer>
    </Dialog>
  )
}
