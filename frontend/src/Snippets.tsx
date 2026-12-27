import { useState, useEffect, useRef } from 'react'
import { Plus, Trash2, PencilLine } from 'lucide-react'
import type { EditorView } from '@codemirror/view'
import { Dialog, Icon } from './ui'
import type { Kind } from './data'
import { secret } from './recovery'
type Snippet = { name: string; sql: string }
const key = import.meta.env.MODE === 'smoke' ? 'tablepilot.smoke.snippets' : 'tablepilot.snippets'
function read(): Snippet[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(data)
      ? data.filter((t) => typeof t?.name === 'string' && typeof t?.sql === 'string').slice(0, 100)
      : []
  } catch {
    return []
  }
}
const presets = [
  ['分页查询', 'SELECT *\nFROM table_name\nORDER BY id\nLIMIT 100 OFFSET 0;'],
  [
    '分组统计',
    'SELECT category, COUNT(*) AS total\nFROM table_name\nGROUP BY category\nORDER BY total DESC;',
  ],
  [
    '关联查询',
    'SELECT a.id, b.name\nFROM table_name AS a\nLEFT JOIN other_table AS b ON b.id = a.owner_id\nLIMIT 100;',
  ],
  [
    '查找重复值',
    'SELECT field_name, COUNT(*) AS total\nFROM table_name\nGROUP BY field_name\nHAVING COUNT(*) > 1;',
  ],
  [
    '窗口排名',
    'SELECT id, ROW_NUMBER() OVER (PARTITION BY category ORDER BY id DESC) AS rn\nFROM table_name;',
  ],
].map(([name, sql]) => ({ name, sql }))
export function formatPrefs() {
  const style = localStorage.getItem(key + '.case')
  return {
    keywordCase:
      style === 'lower'
        ? ('lower' as const)
        : style === 'preserve'
          ? ('preserve' as const)
          : ('upper' as const),
    tabWidth: localStorage.getItem(key + '.width') === '2' ? 2 : 4,
  }
}
export async function formatSQL(sql: string, kind: Kind) {
  const { format } = await import('sql-formatter')
  return format(sql, {
    language: kind === 'MySQL' ? 'mysql' : kind === 'PostgreSQL' ? 'postgresql' : 'sqlite',
    ...formatPrefs(),
  })
}
export function Snippets({ editor, close }: { editor: EditorView; close: () => void }) {
  const [saved, set] = useState(read),
    [query, filter] = useState(''),
    [index, pick] = useState(0),
    [mode, show] = useState(''),
    [err, fail] = useState('')
  const [draft, edit] = useState<Snippet>({ name: '', sql: '' })
  const items = [...saved, ...presets].filter((s) =>
    (s.name + ' ' + s.sql).toLowerCase().includes(query.toLowerCase()),
  )
  const current = items[index],
    custom = saved.includes(current)
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    container.current?.querySelector<HTMLInputElement>('input')?.focus()
  }, [mode])
  useEffect(() => {
    container.current?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
  }, [index, query, mode])
  const sel = editor.state.selection.main
  function insert() {
    if (!current) return
    editor.dispatch(editor.state.replaceSelection(current.sql), { scrollIntoView: true })
    close()
    editor.focus()
  }
  function persist(next: Snippet[]) {
    if (next.length > 100) return fail('最多保存 100 个片段')
    try {
      localStorage.setItem(key, JSON.stringify(next))
      set(next)
      filter('')
      pick(0)
      show('')
      fail('')
    } catch {
      fail('本机存储已满')
    }
  }
  function save() {
    const entry = { name: draft.name.trim(), sql: draft.sql }
    if (!entry.name || !entry.sql.trim() || entry.sql.length > 16384)
      return fail('请填写名称和 SQL，最长 16,384 字符')
    if (secret.test(entry.sql + ' ' + entry.name)) return fail('可能包含敏感信息，请移除后再保存')
    const rest = saved.filter((s) => mode !== 'edit' || s !== current)
    if (rest.some((s) => s.name === entry.name)) return fail('名称已存在')
    persist([entry, ...rest])
  }
  function back() {
    fail('')
    if (mode) show('')
    else close()
  }
  return (
    <Dialog title="SQL 代码片段" wide close={back}>
      <div ref={container} className="body snippets">
        {!mode ? (
          <>
            <div className="labBar">
              <input
                className="grow"
                autoFocus
                placeholder="搜索名称或内容"
                value={query}
                onChange={(e) => {
                  filter(e.target.value)
                  pick(0)
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') insert()
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    pick(
                      Math.max(0, Math.min(items.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))),
                    )
                  }
                }}
              />
              <button
                className="textBtn newSnippet"
                onClick={() => {
                  edit({ name: '', sql: editor.state.sliceDoc(sel.from, sel.to) })
                  show('new')
                }}
              >
                <Plus />
                {sel.empty ? '新建片段' : '从选区新建'}
              </button>
            </div>
            <div className="catalogBody">
              <div className="catalogNav">
                {items.map((s, i) => (
                  <button
                    className={i === index ? 'chosen' : ''}
                    key={i}
                    onClick={() => pick(i)}
                    onDoubleClick={insert}
                  >
                    <span>{saved.includes(s) ? '我的' : '内置'}</span>
                    <b className="truncate">{s.name}</b>
                  </button>
                ))}
              </div>
              <pre>{current?.sql ?? '无匹配片段'}</pre>
            </div>
            <div className="labBar">
              <small>格式化偏好</small>
              <select
                aria-label="关键字大小写"
                defaultValue={formatPrefs().keywordCase}
                onChange={(e) => localStorage.setItem(key + '.case', e.target.value)}
              >
                <option value="upper">关键字大写</option>
                <option value="lower">关键字小写</option>
                <option value="preserve">保持大小写</option>
              </select>
              <select
                aria-label="缩进"
                defaultValue={formatPrefs().tabWidth}
                onChange={(e) => localStorage.setItem(key + '.width', e.target.value)}
              >
                <option value="2">2 空格</option>
                <option value="4">4 空格</option>
              </select>
              <div className="grow" />
              {custom && (
                <>
                  <Icon
                    label="编辑片段"
                    onClick={() => {
                      edit(current)
                      show('edit')
                    }}
                  >
                    <PencilLine />
                  </Icon>
                  <Icon label="删除片段" onClick={() => show('remove')}>
                    <Trash2 />
                  </Icon>
                </>
              )}
            </div>
          </>
        ) : mode === 'remove' ? (
          <p>从本机删除「{current.name}」？</p>
        ) : (
          <>
            <input
              className="snippetName"
              autoFocus
              maxLength={60}
              placeholder="片段名称"
              value={draft.name}
              onChange={(e) => edit({ ...draft, name: e.target.value })}
            />
            <textarea
              placeholder="SQL 文本"
              value={draft.sql}
              onChange={(e) => edit({ ...draft, sql: e.target.value })}
            />
            <small>自定义片段独立于工作区明文保存在本机，请勿填写密钥或敏感数据。</small>
          </>
        )}
        {err && <span className="failure">{err}</span>}
      </div>
      <footer>
        <button onClick={back}>{mode ? '返回' : '关闭'}</button>
        <div className="grow" />
        {!mode ? (
          <button className="primary insertSnippet" disabled={!current} onClick={insert}>
            {sel.empty ? '插入光标处' : '替换选区'}
          </button>
        ) : mode === 'remove' ? (
          <button className="danger" onClick={() => persist(saved.filter((v) => v !== current))}>
            确认删除
          </button>
        ) : (
          <button className="primary saveSnippet" onClick={save}>
            保存到本机
          </button>
        )}
      </footer>
    </Dialog>
  )
}
