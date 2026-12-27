import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { DBObject, Profile, Column } from './data'
import type { DesignReview, DesignRequest } from './Design'
import { Dialog, Icon } from './ui'
import { api, message } from './bridge'
export type Attr = {
  kind: 'column' | 'index' | 'foreign'
  name: string
  detail: string
  protected: boolean
}
export function Relations({
  p,
  obj,
  objects,
  cols,
  close,
  done,
}: {
  p: Profile
  obj: DBObject
  objects: DBObject[]
  cols: Column[]
  close: () => void
  done: () => void
}) {
  const [attrs, load] = useState<Attr[]>([]),
    [kind, choose] = useState<'index' | 'foreign'>('index'),
    [name, rename] = useState(''),
    [keys, set] = useState<string[]>([]),
    [unique, mark] = useState(false)
  const [error, fail] = useState(''),
    [busy, lock] = useState(false),
    [plan, review] = useState<DesignReview>(),
    [proof, confirm] = useState(''),
    [prod, verify] = useState('')
  const [parent, select] = useState(''),
    [reference, ref] = useState(''),
    [column, field] = useState(''),
    [rule, ruleOf] = useState('RESTRICT')
  const index = kind === 'index',
    sqlite = p.kind === 'SQLite',
    production = p.env === '生产'
  const blocked = production && !p.allowProduction
  useEffect(() => {
    let live = true
    api
      .attributes(p.id, obj)
      .then((rows) => {
        if (live) load(rows)
      })
      .catch((e) => {
        if (live) fail(message(e))
      })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    ref('')
    if (!parent) return
    let live = true
    api
      .columns(p.id, { ...obj, name: parent })
      .then((rows) => {
        if (!live) return
        const pk = rows.filter((c) => c.primary)
        if (pk.length === 1) ref(pk[0].name)
        else fail('请选择有单列主键的引用表')
      })
      .catch((e) => {
        if (live) fail(message(e))
      })
    return () => {
      live = false
    }
  }, [parent])
  function reset() {
    review(undefined)
    confirm('')
    verify('')
    fail('')
  }
  async function run(remove?: string) {
    if (busy) return
    lock(true)
    fail('')
    try {
      if (plan) {
        await api.applyDesign(plan.token, proof, prod)
        done()
        return
      }
      const request: DesignRequest = {
        schema: obj.schema,
        table: obj.name,
        name: remove || name,
        column,
        fields: [],
        keys: remove ? [] : keys,
        action: (remove ? 'drop' : 'add') + (index ? 'Index' : 'Foreign'),
        unique,
        parent,
        reference,
        rule,
      }
      review(await api.previewDesign(p.id, request))
    } catch (e) {
      reset()
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  const items = attrs.filter((a) => a.kind === kind)
  return (
    <Dialog wide title={plan ? '复核结构变更' : '索引与外键'} busy={busy} close={plan ? reset : close}>
      <div className="body studio advanced" inert={busy}>
        <div className="reviewTarget">
          {p.env} · {p.name} / {obj.schema}.{obj.name}
          <small>
            {p.kind === 'SQLite' ? p.db : p.user + '@' + p.host + ':' + p.port + ' / ' + p.db}
          </small>
        </div>
        {plan ? (
          <>
            <pre className="codeblock">{plan.sql};</pre>
            <span className="danger">
              独立执行并提交，可能锁表。删除索引或外键会改变数据约束，CASCADE 可能引起级联删除。
            </span>
            {plan.risk && (
              <label>
                输入表名 {obj.name} 确认
                <input value={proof} onChange={(e) => confirm(e.target.value)} />
              </label>
            )}
            {production && (
              <label>
                输入生产连接名 {p.name}
                <input value={prod} onChange={(e) => verify(e.target.value)} />
              </label>
            )}
          </>
        ) : (
          <>
            <div className="segments">
              {(['index', 'foreign'] as const).map((k) => (
                <button
                  key={k}
                  className={kind === k ? 'on' : ''}
                  onClick={() => {
                    choose(k)
                    set([])
                    rename('')
                    reset()
                  }}
                >
                  {k === 'index' ? '索引' : '外键'} · {attrs.filter((a) => a.kind === k).length}
                </button>
              ))}
            </div>
            <div className="catalogList">
              {items.length ? (
                items.map((a) => (
                  <div key={a.name} className="flex">
                    <div className="grow">
                      <b>{a.name}</b>
                      <code>{a.detail}</code>
                    </div>
                    <Icon
                      label={a.protected ? '受保护的约束' : '移除 ' + a.name}
                      disabled={blocked || a.protected}
                      onClick={() => void run(a.name)}
                    >
                      <Trash2 />
                    </Icon>
                  </div>
                ))
              ) : (
                <small>未列出{index ? '索引' : '外键'}</small>
              )}
            </div>
            {blocked ? (
              <small>此生产连接未授权写入，仅可查看结构。</small>
            ) : (
              <>
                <b className="flex">
                  <Plus size={15} />
                  {index ? '新建索引' : '添加外键'}
                </b>
                <div className="flex">
                  <input
                    className="grow relationName"
                    placeholder={index ? '索引名' : '外键名'}
                    value={name}
                    onChange={(e) => rename(e.target.value)}
                  />
                  {index ? (
                    <label className="flex">
                      <input type="checkbox" checked={unique} onChange={(e) => mark(e.target.checked)} />
                      唯一索引
                    </label>
                  ) : (
                    <select aria-label="删除规则" value={rule} onChange={(e) => ruleOf(e.target.value)}>
                      {['RESTRICT', 'SET NULL', 'CASCADE'].map((r) => (
                        <option value={r} key={r}>
                          ON DELETE {r}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {index ? (
                  <>
                    <small>按索引顺序选择字段，再次点击移除。</small>
                    <div className="keys">
                      {cols.map((c) => (
                        <button
                          key={c.name}
                          className={keys.includes(c.name) ? 'on' : ''}
                          onClick={() =>
                            set(
                              keys.includes(c.name)
                                ? keys.filter((k) => k !== c.name)
                                : [...keys, c.name],
                            )
                          }
                        >
                          {keys.includes(c.name) ? keys.indexOf(c.name) + 1 + ' · ' : ''}
                          {c.name}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex">
                      {sqlite ? (
                        <input
                          placeholder="新增引用字段名"
                          value={column}
                          onChange={(e) => field(e.target.value)}
                        />
                      ) : (
                        <select
                          aria-label="本表字段"
                          value={keys[0] || ''}
                          onChange={(e) => set([e.target.value])}
                        >
                          <option value="">本表字段</option>
                          {cols.map((c) => (
                            <option key={c.name}>{c.name}</option>
                          ))}
                        </select>
                      )}
                      →{' '}
                      <select
                        aria-label="引用表"
                        value={parent}
                        onChange={(e) => {
                          select(e.target.value)
                          fail('')
                        }}
                      >
                        <option value="">同一 Schema 的引用表</option>
                        {objects
                          .filter((o) => o.schema === obj.schema && !o.view)
                          .map((o) => (
                            <option key={o.name}>{o.name}</option>
                          ))}
                      </select>
                      <span>{reference && '· ' + reference}</span>
                    </div>
                    {sqlite && (
                      <small>SQLite 将新增一个可空引用列。已有外键仅供查看，避免重建表。</small>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <span role="alert" className="failure">
            {error}
          </span>
        )}
      </div>
      <footer>
        <button disabled={busy} onClick={plan ? reset : close}>
          {plan ? '返回' : '关闭'}
        </button>
        <div className="grow" />
        <button
          className="primary relationNext"
          disabled={
            blocked ||
            busy ||
            (plan
              ? (plan.risk && proof !== obj.name) || (production && prod !== p.name)
              : !name || (index ? !keys.length : !reference || !(sqlite ? column : keys.length)))
          }
          onClick={() => void run()}
        >
          {plan ? '确认执行' : '预览 SQL'}
        </button>
      </footer>
    </Dialog>
  )
}
