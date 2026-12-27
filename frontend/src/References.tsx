import { useState, useEffect } from 'react'
import type { EditorView } from '@codemirror/view'
import { Dialog } from './ui'
import type { Profile, Column, DBObject } from './data'
import { syntax } from './dialect'
import { api, message } from './bridge'
import { ProjectRefs, type SearchWorkspace } from './ProjectRefs'
import { LineageGraph } from './LineageGraph'
import { Design } from './Design'
export function References({
  workspace,
  v,
  p,
  objects,
  close,
  done,
  definition,
}: {
  workspace: SearchWorkspace
  v: EditorView
  p: Profile
  objects: DBObject[]
  close: () => void
  done: () => void
  definition: boolean
}) {
  const [project, search] = useState(false)
  const [doc] = useState(v.state.doc),
    [symbol, set] = useState<Awaited<ReturnType<typeof syntax>>['symbol']>(),
    [error, fail] = useState(''),
    [name, change] = useState(''),
    [table, show] = useState<{ obj: DBObject; cols: Column[] }>(),
    [design, edit] = useState(false),
    [detail, toggle] = useState(definition),
    [busy, lock] = useState(false)
  useEffect(() => {
    let live = true
    syntax(doc.toString(), p.kind, v.state.selection.main.head)
      .then(async (r) => {
        if (!live) return
        if (!r.symbol) throw Error(r.error)
        const s = r.symbol
        set(s)
        if (s.local) {
          if (definition) toggle(false)
          return
        }
        const matches = objects.filter(
          (o) =>
            o.name.toLowerCase() === s.table.toLowerCase() &&
            (!s.schema || s.schema.toLowerCase() === o.schema.toLowerCase()),
        )
        if (matches.length === 1) {
          const cols = await api.columns(p.id, matches[0])
          if (live) show({ obj: matches[0], cols })
        } else fail('无法唯一确定表定义，请指定 Schema')
      })
      .catch((e) => fail(message(e)))
    return () => {
      live = false
    }
  }, [])
  const column =
    symbol?.role === '字段' &&
    table?.cols.find((c) => c.name.toLowerCase() === symbol.word.toLowerCase())
  if (design && table && column)
    return (
      <Design
        source={p}
        obj={table.obj}
        cols={table.cols}
        initialColumn={column.name}
        close={() => edit(false)}
        done={() => {
          close()
          done()
        }}
      />
    )
  async function apply() {
    if (!symbol) return
    lock(true)
    try {
      const changes = symbol.refs.map((r) => ({ ...r, insert: name }))
      const next = v.state.update({ changes }).state.doc.toString()
      const check = await syntax(next, p.kind, symbol.refs[0].from)
      if (
        !check.symbol ||
        check.symbol.refs.length !== changes.length ||
        check.symbol.role !== symbol.role
      )
        throw Error('重构后的引用未能对应，请改用其他名称或手动核对')
      if (check.error) throw Error(check.error)
      if (doc !== v.state.doc) throw Error('文本已变化，请重新查找')
      v.dispatch({ changes, userEvent: 'input.refactor' })
      close()
      v.focus()
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <Dialog wide={project || !!symbol?.graph.links.length} title="引用与重构" close={close} busy={busy}>
      <div className="body prism">
        {symbol && (
          <>
            <div className="flex">
              <strong>{symbol.word}</strong>
              <span className="grow">
                {symbol.role} · {symbol.table}
              </span>
              <div className="segments">
                <button
                  className={!detail && !project ? 'on' : ''}
                  onClick={() => {
                    search(false)
                    toggle(false)
                  }}
                >
                  引用 {symbol.refs.length}
                </button>
                {!symbol.local && (
                  <button
                    className={detail ? 'on' : ''}
                    onClick={() => {
                      search(false)
                      toggle(true)
                    }}
                  >
                    表定义
                  </button>
                )}
                {!symbol.local && (
                  <button
                    className={'across ' + (project ? 'on' : '')}
                    onClick={() => {
                      toggle(false)
                      search(true)
                    }}
                  >
                    跨文件
                  </button>
                )}
              </div>
            </div>
            {!project && symbol.local && symbol.graph.links.length > 0 && (
              <LineageGraph
                graph={symbol.graph}
                text={doc.toString()}
                jump={(range) => {
                  if (v.state.doc !== doc) return fail('文本已变化')
                  close()
                  v.dispatch({ selection: { anchor: range.from, head: range.to }, scrollIntoView: true })
                  v.focus()
                }}
              />
            )}
            {project ? (
              <ProjectRefs
                workspace={workspace}
                target={symbol.origin || { table: symbol.table, schema: symbol.schema, column: '' }}
                kind={p.kind}
                close={close}
              />
            ) : detail ? (
              table && (
                <div className="refList">
                  {table.cols.map((c) => (
                    <div className={column === c ? 'hit' : ''} key={c.name}>
                      <strong>{c.name}</strong> {c.type} {c.primary ? ' · PK' : ''} {c.comment}
                    </div>
                  ))}
                </div>
              )
            ) : (
              <>
                {symbol.unsafe && (
                  <small role="alert">
                    同名引用存在歧义或输出列缺少显式别名。请补充限定名和别名后重构。
                  </small>
                )}
                {symbol.role !== '表' && !symbol.unsafe && (
                  <input
                    autoFocus
                    placeholder="新名称 · 仅修改当前语句"
                    value={name}
                    onChange={(e) => change(e.target.value)}
                  />
                )}
                <div className="refList">
                  {symbol.refs.map((r) => {
                    const l = doc.lineAt(r.from)
                    return (
                      <button
                        key={r.from}
                        onClick={() => {
                          if (v.state.doc !== doc) return fail('文本已变化')
                          close()
                          v.dispatch({ selection: { anchor: r.from, head: r.to }, scrollIntoView: true })
                          v.focus()
                        }}
                      >
                        <small>{l.number}</small>
                        <code>
                          {doc.sliceString(Math.max(l.from, r.from - 26), r.from)}
                          <b>{name || symbol.word}</b>
                          {doc.sliceString(r.to, Math.min(l.to, r.to + 38))}
                        </code>
                      </button>
                    )
                  })}
                </div>
              </>
            )}
            {!project && (
              <small>
                当前语句 · 核对每处引用。文本修改可撤销。数据库改名需单独预览，可能影响依赖对象。
              </small>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer>
        <button onClick={close}>关闭</button>
        <div className="grow" />
        {detail && !symbol?.local && column && !table?.obj.view && (
          <button onClick={() => edit(true)}>数据库字段改名…</button>
        )}
        {symbol && !symbol.unsafe && !project && !detail && symbol.role !== '表' && (
          <button
            className="primary"
            disabled={
              busy ||
              !/^[\p{L}_][\p{N}\p{L}_]{0,62}$/u.test(name) ||
              symbol.blocked.includes(name.toLowerCase())
            }
            onClick={apply}
          >
            修改 {symbol.refs.length} 处文本
          </button>
        )}
      </footer>
    </Dialog>
  )
}
