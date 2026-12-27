import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Dialog, Icon } from './ui'
import type { Profile, Column, DBObject } from './data'
import { api, message } from './bridge'
type Field = { name: string; type: string; primary: boolean; nullable: boolean; default: string | null }
export type DesignRequest = {
  original?: string
  body?: string
  keys?: string[]
  unique?: boolean
  parent?: string
  reference?: string
  rule?: string
  schema: string
  table: string
  action: string
  column: string
  name: string
  fields: Field[]
}
export type DesignReview = { sql: string; token: string; risk: boolean }
const types = [
  'INTEGER',
  'BIGINT',
  'VARCHAR(64)',
  'VARCHAR(255)',
  'TEXT',
  'DECIMAL(12,2)',
  'REAL',
  'BOOLEAN',
  'DATE',
  'TIMESTAMP',
]
const blank = (): Field => ({ name: '', type: 'TEXT', primary: false, nullable: true, default: null })
export function Design({
  initialColumn,
  source: p,
  obj,
  cols = [],
  close,
  done,
}: {
  initialColumn?: string
  source: Profile
  obj?: DBObject
  cols?: Column[]
  close: () => void
  done: (o: DBObject) => void
}) {
  const [schema, setSchema] = useState(
    obj?.schema || (p.kind === 'SQLite' ? 'main' : p.kind === 'MySQL' ? p.db : 'public'),
  )
  const [table, setTable] = useState(obj?.name || ''),
    [action, choose] = useState(initialColumn ? 'rename' : obj ? 'add' : 'create')
  const [column, select] = useState(
      initialColumn || cols.find((c) => !c.primary)?.name || cols[0]?.name || '',
    ),
    [name, rename] = useState('')
  const [fields, set] = useState<Field[]>(
    obj
      ? [blank()]
      : [{ ...blank(), name: 'id', type: 'INTEGER', primary: true, nullable: false }, blank()],
  )
  const [plan, review] = useState<DesignReview>(),
    [error, fail] = useState(''),
    [busy, lock] = useState(false)
  const [proof, confirm] = useState(''),
    [prod, verify] = useState('')
  const production = p.env === '生产'
  const usesFields = action === 'add' || action === 'create'
  const change = (i: number, v: Partial<Field>) =>
    set(fields.map((f, n) => (i === n ? { ...f, ...v } : f)))
  function back() {
    review(undefined)
    fail('')
    confirm('')
    verify('')
  }
  async function run() {
    if (busy) return
    lock(true)
    fail('')
    try {
      if (!plan)
        review(
          await api.previewDesign(p.id, {
            schema,
            table,
            action,
            column: action === 'add' ? '' : column,
            name,
            fields: usesFields ? fields : [],
          }),
        )
      else {
        await api.applyDesign(plan.token, proof, prod)
        done({ name: table, schema, view: false, sql: '' })
      }
    } catch (e) {
      back()
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  const selected = cols.find((c) => c.name === column)
  return (
    <Dialog
      wide
      title={plan ? '确认结构变更' : obj ? '修改表结构' : '新建表'}
      busy={busy}
      close={plan ? back : close}
    >
      <div className="body studio" inert={busy}>
        <div className={'reviewTarget ' + (production ? 'failure' : '')}>
          {p.env} · {p.name} {obj || plan ? ' / ' + schema + '.' + table : ''}
          <small>
            {p.kind === 'SQLite' ? p.db : p.user + '@' + p.host + ':' + p.port + ' / ' + p.db}
          </small>
        </div>
        {!plan ? (
          <>
            {!obj ? (
              <div className="flex">
                <input
                  aria-label="Schema"
                  value={schema}
                  disabled={p.kind !== 'PostgreSQL'}
                  onChange={(e) => setSchema(e.target.value)}
                />
                <input
                  className="grow tableName"
                  autoFocus
                  placeholder="表名"
                  value={table}
                  onChange={(e) => setTable(e.target.value)}
                />
              </div>
            ) : (
              <div className="segments">
                {[
                  ['add', '新增列'],
                  ['rename', '重命名列'],
                  ...(p.kind === 'PostgreSQL' ? [['type', '修改类型']] : []),
                  ['index', '添加索引'],
                  ['drop', '删除列'],
                ].map(([a, l]) => (
                  <button
                    key={a}
                    className={action === a ? 'on' : ''}
                    onClick={() => {
                      choose(a)
                      rename(a === 'type' ? 'TEXT' : '')
                      fail('')
                    }}
                  >
                    {l}
                  </button>
                ))}
              </div>
            )}
            {usesFields ? (
              <>
                <datalist id="fieldTypes">
                  {types.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </datalist>
                <div className="fieldList">
                  <div className="spec labels">
                    <span>字段名</span>
                    <span>字段类型</span>
                    <span>主键</span>
                    <span>可空</span>
                    <span>默认值 · 字面量</span>
                  </div>
                  {fields.map((f, i) => (
                    <div className="spec" key={i}>
                      <input
                        className="fieldName"
                        aria-label="字段名"
                        placeholder="字段名"
                        value={f.name}
                        onChange={(e) => change(i, { name: e.target.value })}
                      />
                      <input
                        aria-label="类型"
                        list="fieldTypes"
                        value={f.type}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => change(i, { type: e.target.value.toUpperCase() })}
                      />
                      <input
                        aria-label="主键"
                        type="checkbox"
                        checked={f.primary}
                        disabled={!!obj}
                        onChange={(e) => change(i, { primary: e.target.checked, nullable: false })}
                      />
                      <input
                        aria-label="可空"
                        type="checkbox"
                        checked={f.nullable}
                        disabled={f.primary}
                        onChange={(e) => change(i, { nullable: e.target.checked })}
                      />
                      <label className="flex">
                        <input
                          type="checkbox"
                          aria-label="启用默认值"
                          checked={f.default !== null}
                          onChange={(e) => change(i, { default: e.target.checked ? '' : null })}
                        />
                        <input
                          disabled={f.default === null}
                          placeholder={f.default === null ? '无' : '空字符串'}
                          value={f.default ?? ''}
                          onChange={(e) => change(i, { default: e.target.value })}
                        />
                      </label>
                      {!obj && (
                        <Icon
                          label="移除字段"
                          disabled={fields.length === 1}
                          onClick={() => set(fields.filter((_, n) => i !== n))}
                        >
                          <Trash2 />
                        </Icon>
                      )}
                    </div>
                  ))}
                </div>
                {!obj && (
                  <button
                    className="textBtn"
                    disabled={fields.length >= 128}
                    onClick={() => set([...fields, blank()])}
                  >
                    <Plus />
                    添加字段
                  </button>
                )}
                <small>
                  支持 {types.join('、')}。可调整 VARCHAR 长度和 DECIMAL 精度。
                  {!obj && !fields.some((f) => f.primary) && '未设置主键，建表后数据页将只读。'}
                </small>
              </>
            ) : (
              <div className="flex">
                <select value={column} aria-label="目标字段" onChange={(e) => select(e.target.value)}>
                  {cols.map((c) => (
                    <option value={c.name} key={c.name}>
                      {c.name} · {c.type}
                    </option>
                  ))}
                </select>
                {action !== 'drop' && (
                  <input
                    className="grow"
                    value={name}
                    onChange={(e) =>
                      rename(action === 'type' ? e.target.value.toUpperCase() : e.target.value)
                    }
                    placeholder={
                      action === 'index' ? '新索引名' : action === 'type' ? '目标类型' : '新字段名'
                    }
                  />
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <pre className="codeblock">{plan.sql};</pre>
            {plan.risk && (
              <>
                <strong className="danger">
                  {action === 'drop'
                    ? '本列所有值将被移除，相关索引也可能被删除。'
                    : action === 'type'
                      ? '类型转换可能损失精度或重写全表。'
                      : '依赖旧字段名的查询可能失效。'}
                  请先备份。
                </strong>
                <label>
                  输入目标表名 {table} 确认
                  <input className="proof" value={proof} onChange={(e) => confirm(e.target.value)} />
                </label>
              </>
            )}
            {production && (
              <label>
                输入生产连接名 {p.name}
                <input value={prod} onChange={(e) => verify(e.target.value)} />
              </label>
            )}
          </>
        )}
        {!usesFields && action !== 'index' && selected?.primary && (
          <div className="hint">主键受保护，请改选非主键字段。</div>
        )}
        <div className="hint">
          结构变更独立提交，可能阻塞读写。
          {p.kind === 'MySQL' ? 'MySQL DDL 会隐式提交，无法回滚。' : '执行成功后无法在控制台撤销。'}
        </div>
        {error && (
          <div role="alert" className="failure">
            {error}
          </div>
        )}
      </div>
      <footer>
        <button disabled={busy} onClick={plan ? back : close}>
          {plan ? '返回设计' : '取消'}
        </button>
        <div className="grow" />
        <button
          className="primary designNext"
          disabled={
            busy ||
            (!!plan && ((plan.risk && proof !== table) || (production && prod !== p.name))) ||
            (!usesFields && action !== 'index' && !!selected?.primary)
          }
          onClick={run}
        >
          {busy ? '处理中…' : plan ? '确认执行' : '预览 SQL'}
        </button>
      </footer>
    </Dialog>
  )
}
