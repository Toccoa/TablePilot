import { useState } from 'react'
import { Dialog } from './ui'
import { call, message } from './bridge'
import type { Profile } from './data'
import type { ProjectState } from './groups'
type Bundle = Omit<ProjectState, 'selected'> & { version: number; profiles: Profile[] }
export function ConfigDialog({
  profiles,
  projects,
  save,
  close,
  append,
}: {
  profiles: Profile[]
  projects: ProjectState
  save: (p: ProjectState) => boolean
  close: () => void
  append: (p: Profile[]) => void
}) {
  const [incoming, review] = useState<Bundle>(),
    [status, say] = useState(''),
    [busy, lock] = useState(false)
  const outgoing: Bundle = {
    version: 1,
    profiles: profiles.filter((p) => p.id !== 'sample'),
    groups: projects.groups,
    links: Object.fromEntries(
      Object.entries(projects.links).filter(([k]) => k !== 'sample' && profiles.some((x) => x.id === k)),
    ),
  }
  async function act(mode: string) {
    lock(true)
    say('')
    try {
      if (mode === 'save') {
        if (await call<boolean>('ExportBundle', outgoing)) say('已导出配置')
        return
      }
      if (!incoming) {
        const v = await call<Bundle | null>('PickBundle')
        if (v) review({ ...v, groups: v.groups || [], profiles: v.profiles || [] })
        return
      }
      if (incoming.groups.length + projects.groups.length > 256) throw Error('项目和文件夹总数超出 256')
      const ids = new Map(
        incoming.groups.map((g) => [g.id, 'g-' + crypto.getRandomValues(new Uint32Array(4)).join('-')]),
      )
      const groups = [
        ...projects.groups,
        ...incoming.groups.map((g) => ({ ...g, id: ids.get(g.id)!, parent: ids.get(g.parent) || '' })),
      ]
      const result = await call<Bundle>('ImportBundle', incoming)
      append(result.profiles || [])
      review(undefined)
      const links = { ...projects.links }
      for (const [id, g] of Object.entries(result.links)) links[id] = ids.get(g)!
      if (!save({ ...projects, groups, links })) throw Error('连接已导入，项目保存失败，请手动归组')
      say('已作为独立副本导入，尚未连接')
    } catch (e) {
      say(message(e))
    } finally {
      lock(false)
    }
  }
  const d = incoming || outgoing
  return (
    <Dialog title="连接与项目配置" close={close} busy={busy}>
      <div className="body prism">
        <b>
          {incoming ? '即将追加' : '可导出'} · {d.profiles.length} 个连接 / {d.groups.length}{' '}
          个项目与文件夹
        </b>
        <small>
          明文 JSON 包含主机、用户名、SSH
          地址和文件路径。排除示例库、凭据、生产写入授权、工作区和目录授权。只导入可信配置，连接前请核对地址。
        </small>
        <div className="refList">
          {d.profiles.map((p) => (
            <div key={p.id}>
              <b>{p.name}</b> · {p.env} · {p.kind} ·{' '}
              {p.kind === 'SQLite' ? p.db : p.user + '@' + p.host + ':' + p.port + '/' + p.db}{' '}
              {p.ssh && '经 ' + p.ssh.host}
            </div>
          ))}
          {d.groups.map((g) => (
            <div key={g.id}>
              {g.parent ? '文件夹' : '项目'} · {g.name}
            </div>
          ))}
        </div>
        <small role="status">{status}</small>
      </div>
      <footer>
        <button onClick={close}>关闭</button>
        <div className="grow" />
        {!incoming && (
          <button disabled={busy} onClick={() => act('save')}>
            导出 JSON
          </button>
        )}
        <button className="primary" disabled={busy} onClick={() => act('load')}>
          {incoming ? '确认追加副本' : '选择配置包…'}
        </button>
      </footer>
    </Dialog>
  )
}
