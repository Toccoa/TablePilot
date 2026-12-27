import { Fragment, useMemo, useEffect, useRef, useState } from 'react'
import type { Kind } from './data'
import { syntax } from './dialect'
import { api, message, call } from './bridge'
import type { Identity, projectRefs } from './symbols'
type Script = { title: string; text: string; file?: string }
export type SearchWorkspace = { directory: string; open: Script[]; draft: (copies: Script[]) => void }
type Hit = Script & ReturnType<typeof projectRefs> & { selected: boolean }
export function ProjectRefs({
  workspace,
  target,
  kind,
  close,
}: {
  workspace: SearchWorkspace
  target: Identity
  kind: Kind
  close: () => void
}) {
  const [hits, set] = useState<Hit[]>([]),
    [status, say] = useState('正在读取项目…'),
    [name, type] = useState(''),
    [busy, lock] = useState(true),
    [view, show] = useState(0)
  type RecordRow = { id: string; names: string[]; stamp: number }
  const [history, setHistory] = useState<RecordRow[]>([]),
    [proof, confirm] = useState(''),
    [action, arm] = useState(''),
    [revision, reload] = useState(0)
  const root = workspace.directory
  const active = history.find((r) => r.id === action)
  const reset = () => {
    arm('')
    confirm('')
  }
  const run = useRef(0)
  useEffect(() => {
    const id = ++run.current
    async function scan() {
      if (root) setHistory(await call<RecordRow[]>('RewriteHistory', root))
      const files = workspace.directory ? await api.directory(workspace.directory) : undefined
      const inputs: Script[] = [
        ...workspace.open,
        ...(files?.files || []).map((file) => ({ file, title: file, text: '' })),
      ]
      const found: Hit[] = []
      let skipped = 0,
        bytes = 0
      for (let i = 0; i < inputs.length; i++) {
        if (run.current !== id) return
        if (bytes > 8 << 20) {
          skipped += inputs.length - i
          break
        }
        const x = inputs[i]
        if (i % 10 === 0) say('检查脚本 ' + (i + 1) + ' / ' + inputs.length)
        try {
          const text = x.file ? await api.projectSQL(workspace.directory, x.file) : x.text
          bytes += text.length
          if (!text.toLowerCase().includes(target.table.toLowerCase())) continue
          const { found: r } = await syntax(text, kind, undefined, target)
          if (!r) {
            skipped++
            continue
          }
          skipped += r.skipped
          if (r.refs.length) found.push({ ...x, text, ...r, selected: false })
        } catch {
          skipped++
        }
      }
      if (run.current !== id) return
      set(found)
      say(
        found.length +
          ' 个脚本 · ' +
          found.reduce((n, x) => n + x.refs.length, 0) +
          ' 处引用' +
          (skipped ? ' · 跳过 ' + skipped + ' 个文件或语句' : '') +
          (files?.partial ? ' · 目录列表不完整' : ''),
      )
    }
    scan()
      .catch((e) => say(message(e)))
      .finally(() => {
        if (id === run.current) lock(false)
      })
    return () => {
      run.current++
    }
  }, [revision])
  const chosen = hits.filter((h) => h.selected)
  const valid =
    /^[\p{L}_][\p{L}\p{N}_]{0,62}$/u.test(name) &&
    chosen.every((x) => !x.blocked.includes(name.toLowerCase()))
  async function rollback() {
    if (!active) return
    lock(true)
    try {
      if (proof === '清除') {
        await call('ForgetRewrite', root, active.id)
      } else if (proof === String(active.names.length)) {
        if (!(await call<string>('ApplyRewrites', root, active.id, proof, []))) return
      } else return
      reset()
      set([])
      show(0)
      reload((n) => n + 1)
    } catch (e) {
      say(message(e))
    } finally {
      lock(false)
    }
  }
  async function apply(save = false, write = false) {
    lock(true)
    const id = run.current
    try {
      const copies: Script[] = []
      for (const x of chosen) {
        if (x.file && x.text !== (await api.projectSQL(workspace.directory, x.file)))
          throw Error('磁盘文件已变化，请重新查找')
        let text = '',
          pos = 0
        for (const r of x.refs) {
          text += x.text.slice(pos, r.from) + name
          pos = r.to
        }
        text += x.text.slice(pos)
        const check = await syntax(text, kind, undefined, { ...target, column: name })
        const found = check.found
        let delta = 0
        if (
          !found ||
          found.skipped ||
          found.refs.length !== x.refs.length ||
          x.refs.some((r, i) => {
            const at = r.from + delta
            delta += name.length - (r.to - r.from)
            return found.refs[i].from !== at || found.refs[i].to !== at + name.length
          })
        )
          throw Error(x.title + ' · 解析或引用复核未通过')
        copies.push({ title: '重构 · ' + x.title, text })
      }
      if (id === run.current && write) {
        if (!root || !chosen.every((x) => x.file) || proof !== String(copies.length))
          throw Error('请仅选择目录文件并核对数量')
        const result = await call<string>(
          'ApplyRewrites',
          root,
          '',
          proof,
          copies.map((x, i) => ({ ...x, file: chosen[i].file, before: chosen[i].text })),
        )
        if (result) {
          reset()
          type('')
          set([])
          show(0)
          reload((n) => n + 1)
        }
        return
      }
      if (id === run.current && save) {
        const dir = await call<string>(
          'SaveRewrites',
          workspace.directory,
          copies.map((x, i) => ({
            title: chosen[i].title,
            text: x.text,
            file: chosen[i].file || '',
            before: chosen[i].file ? chosen[i].text : '',
          })),
        )
        if (dir) say('已保存 ' + copies.length + ' 份副本 · ' + dir)
        return
      }
      if (id === run.current) {
        workspace.draft(copies)
        close()
      }
    } catch (e) {
      say(message(e))
    } finally {
      lock(false)
    }
  }
  const selected = hits[view]
  const lines = useMemo(() => {
    if (!selected) return []
    const text = selected.text
    let row = 1,
      offset = 0
    const lines: { row: number; from: number; end: number; refs: Hit['refs'] }[] = []
    for (const r of selected.refs.slice(0, 250)) {
      while (offset < r.from) if (text[offset++] === '\n') row++
      const start = Math.max(text.lastIndexOf('\n', r.from) + 1, r.from - 42)
      const end = Math.min(
        text.indexOf('\n', r.to) < 0 ? text.length : text.indexOf('\n', r.to),
        r.to + 58,
      )
      const prev = lines.at(-1)
      if (prev && prev.row === row && prev.end >= start) {
        prev.end = end
        prev.refs.push(r)
      } else lines.push({ row, from: start, end, refs: [r] })
    }
    return lines
  }, [selected])
  return (
    <div className="scopeBox">
      <div className="flex">
        <small className="grow" role="status">
          {status}
        </small>
        {history.length > 0 && (
          <select
            className="undoBatch"
            disabled={busy}
            value={active?.id || ''}
            onChange={(e) => {
              arm(e.target.value)
              confirm('')
            }}
          >
            <option value="">回滚历史 · {history.length}</option>
            {history.map((x) => (
              <option value={x.id} key={x.id}>
                {new Date(x.stamp).toLocaleString()} · {x.names.length} 份
              </option>
            ))}
          </select>
        )}
      </div>
      {active && (
        <section className="commitReview">
          <b>撤回目录中的重构</b>
          <small>{active.names.join(' · ')}</small>
          <small>仅恢复与提交版本完全相同的文件。输入数量恢复，输入「清除」只删除回滚记录。</small>
          <div className="flex">
            <input aria-label="确认回滚" value={proof} onChange={(e) => confirm(e.target.value)} />
            <button onClick={reset}>返回</button>
            <button
              className="primary undoNow"
              disabled={busy || !['清除', String(active.names.length)].includes(proof)}
              onClick={rollback}
            >
              {proof === '清除' ? '删除快照' : '核对并回滚…'}
            </button>
          </div>
        </section>
      )}
      {!!hits.length && !active && (
        <>
          {selected.skipped > 0 && (
            <small role="alert">此文件包含无法完整解析或引用有歧义的语句，仅供查看。</small>
          )}
          <div className="scopeSplit">
            <div>
              {hits.map((x, i) => (
                <div key={i} className={view === i ? 'current' : ''}>
                  <input
                    aria-label={'选择 ' + x.title}
                    type="checkbox"
                    checked={x.selected}
                    disabled={!target.column || busy || !!x.skipped || !!action}
                    onChange={() => {
                      show(i)
                      set(hits.map((y) => (y === x ? { ...y, selected: !y.selected } : y)))
                    }}
                  />
                  <button
                    disabled={action === 'write' && !x.selected}
                    onClick={() => show(i)}
                    className="truncate"
                    title={x.title}
                  >
                    {x.file ? '目录' : '标签'} · {x.title}
                  </button>
                  <small>{x.skipped ? '需复核' : x.refs.length}</small>
                </div>
              ))}
            </div>
            <div>
              {lines.map((line) => (
                <div key={line.from}>
                  <small>{line.row}</small>
                  <div className="patchPair">
                    {name && (
                      <code className="removed">
                        {line.refs.map((r, i) => (
                          <Fragment key={r.from}>
                            {selected.text.slice(i ? line.refs[i - 1].to : line.from, r.from)}
                            <b>{selected.text.slice(r.from, r.to)}</b>
                          </Fragment>
                        ))}
                        {selected.text.slice(line.refs.at(-1)!.to, line.end)}
                      </code>
                    )}
                    <code className={name ? 'added' : ''}>
                      {line.refs.map((r, i) => (
                        <Fragment key={r.from}>
                          {selected.text.slice(i ? line.refs[i - 1].to : line.from, r.from)}
                          <b>{name || selected.text.slice(r.from, r.to)}</b>
                        </Fragment>
                      ))}
                      {selected.text.slice(line.refs.at(-1)!.to, line.end)}
                    </code>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {target.column && (
            <div className="flex">
              <input
                className="grow"
                disabled={busy || !!action}
                placeholder="输入新字段名"
                value={name}
                onChange={(e) => type(e.target.value)}
              />
              {root && (
                <button
                  className="writeBatch textBtn"
                  title="仅勾选目录文件可用"
                  disabled={
                    busy ||
                    !valid ||
                    !!action ||
                    !chosen.length ||
                    chosen.length > 12 ||
                    chosen.some((x) => !x.file || x.refs.length > 250)
                  }
                  onClick={() => {
                    confirm('')
                    show(hits.indexOf(chosen[0]))
                    say('请逐份核对所选文件的差异')
                    arm('write')
                  }}
                >
                  写回目录…
                </button>
              )}
              <button
                className="saveRewrites textBtn"
                disabled={busy || !!action || !valid || !chosen.length || chosen.length > 12}
                onClick={() => apply(true)}
              >
                批量另存…
              </button>
              <button
                className="primary makeDrafts"
                disabled={busy || !!action || !valid || !chosen.length || chosen.length > 12}
                onClick={() => apply()}
              >
                生成 {chosen.length} 份重构副本
              </button>
            </div>
          )}
          {action === 'write' && (
            <section className="commitReview">
              <b>
                替换 {chosen.length} 份原文件 · {chosen.reduce((n, x) => n + x.refs.length, 0)} 处
              </b>
              <small>{chosen.map((x) => x.file).join(' · ')}</small>
              <small>
                原文将以明文保留在本机配置库，每个目录最多 10
                批。请先关闭原文件并暂停外部写入。输入文件数量，再次选择项目根目录授权。
              </small>
              <div className="flex">
                <input aria-label="确认写回" value={proof} onChange={(e) => confirm(e.target.value)} />
                <button onClick={reset}>取消</button>
                <button
                  className="primary writeNow"
                  disabled={busy || proof !== String(chosen.length)}
                  onClick={() => apply(false, true)}
                >
                  核对并写回…
                </button>
              </div>
            </section>
          )}
        </>
      )}
      <small>
        同连接标签及{workspace.directory ? '项目 SQL 目录' : '已打开脚本，项目未关联目录'} · 按相同
        Schema 限定方式匹配。每文件预览前 250 处，每次最多 12 份副本。批量另存到新文件夹，原稿不变。
      </small>
    </div>
  )
}
