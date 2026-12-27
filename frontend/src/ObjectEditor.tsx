import { useEffect, useRef, useState } from 'react'
import { AlignLeft, Copy, Download, Undo2 } from 'lucide-react'
import type { EditorView } from '@codemirror/view'
import type { DBObject, Profile } from './data'
import type { Item } from './model'
import type { DesignReview } from './Design'
import { api, message } from './bridge'
import { Dialog, copy } from './ui'
import { formatSQL } from './Snippets'
import { Editor } from './Editor'
export function ObjectEditor({
  p,
  schema,
  item,
  objects,
  close,
  done,
}: {
  p: Profile
  schema: string
  item: Item
  objects: DBObject[]
  close: () => void
  done: () => void
}) {
  const [def, set] = useState<{ text: string; reason: string }>(),
    [body, edit] = useState(''),
    [review, plan] = useState<DesignReview>(),
    [error, fail] = useState(''),
    [busy, lock] = useState(false),
    [status, say] = useState(''),
    [discard, ask] = useState(false),
    [proof, confirm] = useState(''),
    [prod, verify] = useState('')
  const view = useRef<EditorView | null>(null)
  const routine = item.kind === 'function' || item.kind === 'procedure'
  const fork = routine && p.kind === 'MySQL'
  const [next, rename] = useState(item.name + '_v2')
  const target = fork ? next : item.name
  const production = p.env === '生产'
  const dirty = def !== undefined && body !== def.text
  const reason = def?.reason || (production && !p.allowProduction ? '生产连接未授权写入。' : '')
  useEffect(() => {
    let live = true
    api
      .definition(p.id, schema, item)
      .then((d) => {
        if (live) {
          set(d)
          edit(d.text)
        }
      })
      .catch((e) => {
        if (live) fail(message(e))
      })
    return () => {
      live = false
    }
  }, [])
  function back() {
    plan(undefined)
    confirm('')
    verify('')
    fail('')
  }
  function exit() {
    if (review) back()
    else if (discard) ask(false)
    else if (dirty) ask(true)
    else close()
  }
  function replace(text: string) {
    const v = view.current
    if (v) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } })
      v.focus()
    }
  }
  async function pretty() {
    if (busy || !def) return
    if (body.length > 262144) {
      fail('定义过长，无法格式化')
      return
    }
    try {
      const sql = await formatSQL(body, p.kind)
      if (view.current?.state.doc.toString() === body) replace(sql)
    } catch {
      fail('格式化失败，请检查方言和语法')
    }
  }
  async function run() {
    if (!dirty || !def || busy || reason) return
    lock(true)
    fail('')
    try {
      if (!review) {
        plan(
          await api.previewDesign(p.id, {
            action: routine ? 'routine' : 'editView',
            schema,
            table: item.name,
            original: def.text,
            body,
            name: fork ? next : '',
            fields: [],
            column: routine ? item.kind : '',
          }),
        )
        return
      }
      await api.applyDesign(review.token, proof, prod)
      done()
    } catch (e) {
      back()
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  async function save() {
    try {
      if (await api.save('SQL', body)) say('已保存 SQL 文件')
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <Dialog
      wide
      title={
        review
          ? routine
            ? '复核例程发布'
            : '复核视图变更'
          : discard
            ? '放弃未保存的修改？'
            : '对象编辑器'
      }
      close={exit}
      busy={busy}
    >
      <div className="body objectSource" inert={busy}>
        <div className="reviewTarget">
          {p.env} · {p.name} / {schema}.{item.name}
          <small>
            {p.kind} · {p.kind === 'SQLite' ? p.db : p.user + '@' + p.host + ':' + p.port + '/' + p.db}
          </small>
        </div>
        {discard ? (
          <p>关闭后，此处的编辑草稿不会保留。</p>
        ) : review ? (
          <>
            <div className="viewDiff">
              <section>
                <b>原始定义</b>
                <pre>{def?.text}</pre>
              </section>
              <section>
                <b>待执行 SQL</b>
                <pre>{review.sql}</pre>
              </section>
            </div>
            <span className="danger">
              {fork
                ? '将创建新版本，保留原例程。权限和调用方不会自动迁移。'
                : routine
                  ? '将替换现有例程体，可能影响所有调用方，建议先导出原始定义。'
                  : '将单独提交，可能影响依赖对象。'}
              {p.kind === 'SQLite' ? '在同一事务内重建视图，检查失败将回滚。' : '请确认权限和字段兼容。'}
            </span>
            <label>
              输入{routine ? '例程名' : '视图名'} {target} 确认{' '}
              <input className="viewProof" value={proof} onChange={(e) => confirm(e.target.value)} />
            </label>
            {production && (
              <label>
                输入生产连接名 <input value={prod} onChange={(e) => verify(e.target.value)} />
              </label>
            )}
          </>
        ) : def ? (
          <>
            <div className="labBar">
              <b>
                {item.kind === 'view' ? 'SELECT 定义' : routine && !reason ? '例程体' : 'SQL 草稿'}
                {dirty ? ' · 已修改' : ''}
              </b>
              <div className="grow" />
              <button className="textBtn" onClick={pretty}>
                <AlignLeft />
                格式化
              </button>
              <button className="textBtn" disabled={!dirty} onClick={() => replace(def.text)}>
                <Undo2 />
                还原
              </button>
              <button className="textBtn" onClick={() => copy(body, say)}>
                <Copy />
                复制
              </button>
              <button className="textBtn" onClick={save}>
                <Download />
                另存 SQL
              </button>
            </div>
            {fork && !reason && (
              <label>
                新版名称
                <input value={next} onChange={(e) => rename(e.target.value)} />
                　仅创建新版本，原例程保持不变
              </label>
            )}
            <div className="sourceCode">
              <Editor
                text={body}
                objects={objects}
                source={p.id}
                kind={p.kind}
                onText={(s) => {
                  edit(s)
                  say('')
                  fail('')
                }}
                pos={() => {}}
                view={view}
                run={run}
                script={run}
                pretty={pretty}
                snippets={() => say('请在查询标签中打开片段库')}
              />
            </div>
            <small>
              {reason ||
                (routine
                  ? (fork && item.kind === 'function'
                      ? '仅支持单条 RETURN 表达式'
                      : '仅支持单条 SELECT') + ' · 发布前核对签名与权限，预览不会调用例程。'
                  : '仅接受单条受支持的 SELECT。⌘ / Ctrl + Enter 只生成预览，不执行。')}
            </small>
          </>
        ) : !error ? (
          '读取完整定义…'
        ) : null}
        {error && (
          <div role="alert" className="failure">
            {error}
          </div>
        )}
      </div>
      <footer>
        <button onClick={exit} disabled={busy}>
          {review || discard ? '返回' : '关闭'}
        </button>
        <div className="grow" />
        <small>{status}</small>
        {discard ? (
          <button className="danger" onClick={close}>
            放弃修改
          </button>
        ) : (
          !reason &&
          def && (
            <button
              className="primary viewNext"
              disabled={
                busy ||
                !dirty ||
                !body.trim() ||
                (!!review && (proof !== target || (production && prod !== p.name)))
              }
              onClick={run}
            >
              {review ? (routine ? '确认发布' : '确认修改并提交') : '预览变更'}
            </button>
          )
        )}
      </footer>
    </Dialog>
  )
}
