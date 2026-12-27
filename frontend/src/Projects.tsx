import { useState } from 'react'
import { Folder, Layers, Plus, Pencil, Trash2, ChevronRight } from 'lucide-react'
import { type Group, type ProjectState, removeGroup } from './groups'
import type { Profile } from './data'
import { DBIcon, Dialog, Icon } from './ui'
export function Projects({
  value,
  dbs,
  save,
  close,
}: {
  value: ProjectState
  dbs: Profile[]
  save: (d: ProjectState) => boolean
  close: () => void
}) {
  const [d, set] = useState(value),
    [name, text] = useState(''),
    [edit, choose] = useState<Group>(),
    [deleting, ask] = useState(false),
    [error, fail] = useState('')
  const roots = d.groups.filter((g) => !g.parent)
  function form(g: Group, del = false) {
    choose(g)
    text(g.name)
    ask(del)
    fail('')
  }
  function submit() {
    if (!edit) return
    const n = name.trim()
    if (
      !n ||
      n.length > 60 ||
      d.groups.some(
        (g) => g.id !== edit.id && g.parent === edit.parent && g.name.toLowerCase() === n.toLowerCase(),
      )
    ) {
      fail('请使用同级唯一的名称，最多 60 字符')
      return
    }
    if (!edit.id && d.groups.length >= 256) {
      fail('最多可创建 256 个项目与文件夹')
      return
    }
    const g = {
      ...edit,
      name: n,
      id: edit.id || 'g-' + crypto.getRandomValues(new Uint32Array(4)).join('-'),
    }
    set({
      ...d,
      groups: edit.id ? d.groups.map((x) => (x.id === g.id ? g : x)) : [...d.groups, g],
      selected: g.parent || g.id,
    })
    choose(undefined)
    fail('')
  }
  const line = (g: Group) => (
    <div
      className={'flex groupLine ' + (g.parent ? 'sub' : '') + (d.selected === g.id ? ' active' : '')}
      key={g.id}
    >
      <button className="flex truncate" onClick={() => set({ ...d, selected: g.parent || g.id })}>
        {g.parent ? <Folder /> : <Layers />}
        <span className="truncate">{g.name}</span>
      </button>
      <div className="grow" />
      {!g.parent && (
        <Icon label="新建文件夹" onClick={() => form({ id: '', parent: g.id, name: '' })}>
          <Plus />
        </Icon>
      )}
      <Icon label="重命名" onClick={() => form(g)}>
        <Pencil />
      </Icon>
      <Icon label="移除分组" onClick={() => form(g, true)}>
        <Trash2 />
      </Icon>
    </div>
  )
  return (
    <Dialog wide title="项目与文件夹" close={close}>
      <div className="body projectSheet">
        <section>
          <div className="flex">
            <b>项目</b>
            <div className="grow" />
            <button
              className="textBtn newProject"
              onClick={() => form({ id: '', parent: '', name: '' })}
            >
              <Plus />
              新建项目
            </button>
          </div>
          <button className="treeRow" onClick={() => set({ ...d, selected: '' })}>
            <ChevronRight />
            所有连接
          </button>
          {roots.map((g) => (
            <div key={g.id}>
              {line(g)}
              {d.groups.filter((f) => f.parent === g.id).map(line)}
            </div>
          ))}
          {!roots.length && <p>按业务或环境整理连接。项目内可添加文件夹。</p>}
        </section>
        <section>
          <b>连接归属</b>
          <p>移动或移除分组不会断开连接，也不会改动数据库和磁盘文件。</p>
          {dbs.map((p) => (
            <div className="flex projectMember" key={p.id}>
              <DBIcon kind={p.kind} />
              <span className="truncate">{p.name}</span>
              <small>{p.env}</small>
              <div className="grow" />
              <select
                aria-label={'归属 ' + p.name}
                value={d.links[p.id] || ''}
                onChange={(e) => set({ ...d, links: { ...d.links, [p.id]: e.target.value } })}
              >
                <option value="">未分组</option>
                {roots.map((g) => (
                  <optgroup key={g.id} label={g.name}>
                    <option value={g.id}>{g.name}</option>
                    {d.groups
                      .filter((f) => f.parent === g.id)
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {g.name} / {f.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </div>
          ))}
        </section>
      </div>
      {edit && (
        <form
          className="groupForm flex"
          onSubmit={(e) => {
            e.preventDefault()
            if (deleting) {
              set(removeGroup(d, edit))
              choose(undefined)
            } else submit()
          }}
        >
          {deleting ? (
            <span>
              移除「{edit.name}」
              {edit.parent
                ? '并移回上级项目'
                : '及其文件夹、目录关联、重构回滚记录和工作区快照，保留连接与文件'}
              ？
            </span>
          ) : (
            <input
              autoFocus
              maxLength={60}
              value={name}
              onChange={(e) => text(e.target.value)}
              placeholder={edit.parent ? '文件夹名称' : '项目名称'}
            />
          )}
          <div className="grow" />
          <button
            type="button"
            onClick={() => {
              choose(undefined)
              fail('')
            }}
          >
            取消
          </button>
          <button className={deleting ? 'danger' : 'textBtn'} type="submit">
            {deleting ? '确认移除' : '确定'}
          </button>
        </form>
      )}
      <footer>
        <small className="failure">{error}</small>
        <div className="grow" />
        <button onClick={close}>取消</button>
        <button
          className="primary applyProjects"
          disabled={!!edit}
          onClick={() => {
            if (save(d)) close()
            else fail('本机存储不可用，未保存')
          }}
        >
          保存分组
        </button>
      </footer>
    </Dialog>
  )
}
