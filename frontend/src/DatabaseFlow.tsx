import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Database, Search, Table2, Layers3, Network } from 'lucide-react'
import { flowIndex, type CatalogFlow, type Step, type Entity } from './flow'
import type { Catalog, Item } from './model'
import type { DBObject } from './data'
import { call, message } from './bridge'
const labels: Record<string, string> = {
  table: '表',
  view: '视图',
  function: '函数',
  procedure: '存储过程',
  trigger: '触发器',
  index: '索引',
  sequence: '序列',
}
export function DatabaseFlow({
  objects,
  id,
  schema,
  catalog,
  items,
  seed,
  jump,
}: {
  objects: DBObject[]
  id: string
  schema: string
  catalog?: Catalog
  items: Item[]
  seed?: Item
  jump: (v: Entity) => void
}) {
  const [meta, load] = useState<CatalogFlow>(),
    [err, fail] = useState(''),
    [focus, pick] = useState(''),
    [guess, infer] = useState(true),
    [term, search] = useState(''),
    [depth, setDepth] = useState(3),
    [trail, setTrail] = useState<string[]>([])
  useEffect(() => {
    let live = true
    call<CatalogFlow>('Lineage', id)
      .then((v) => {
        if (live) load(v)
      })
      .catch((e) => {
        if (live) fail(message(e))
      })
    return () => {
      live = false
    }
  }, [id])
  const graph = useMemo(
    () => flowIndex(objects, schema, items, catalog, meta ?? { edges: [], partial: false }, guess),
    [objects, schema, items, catalog, meta, guess],
  )
  const { nodes, up, down } = graph
  const choices = useMemo(
    () =>
      [...nodes.values()].sort(
        (a, b) =>
          Number(down.has(b.id) || up.has(b.id)) - Number(down.has(a.id) || up.has(a.id)) ||
          a.name.localeCompare(b.name),
      ),
    [graph],
  )
  const current =
    nodes.get(focus) ||
    choices.find(
      (x) =>
        x.schema === schema && x.name === seed?.name && x.kind === seed.kind && x.owner === seed.owner,
    ) ||
    choices[0]
  const filtered = choices.filter((x) =>
    (x.schema + '.' + x.name).toLowerCase().includes(term.trim().toLowerCase()),
  )
  if (err) return <div className="failure">{err}</div>
  if (!meta) return <p>正在读取可见对象关系…</p>
  if (!current) return <p>暂无可见对象</p>
  const sources = graph.walk(current.id, false, depth),
    impact = graph.walk(current.id, true, depth)
  function select(k: string) {
    if (k === current.id) return
    setTrail((t) => [...t.slice(-29), current.id])
    pick(k)
  }
  function side(list: Step[], out: boolean) {
    return (
      <section className={'flowWing ' + (out ? 'to' : 'from')}>
        <h4>
          {out ? '下游影响' : '上游依赖'} <span>{list.length}</span>
        </h4>
        {!list.length && <small>未发现可见关系</small>}
        {list.slice(0, 100).map(({ node: x, depth, reason, path }) => {
          const route = (out ? path : [...path].reverse()).map((k) => nodes.get(k)!.name).join(' → ')
          return (
            <button key={x.id} title={route} data-related={x.name} onClick={() => select(x.id)}>
              <small>
                {labels[x.kind]} · {x.schema}
              </small>
              <b className="truncate">{x.name}</b>
              <small className={reason === '文本推测' ? 'guessed' : ''}>
                {depth} 跳 · {reason}
              </small>
              {depth > 1 && <small className="truncate">{route}</small>}
            </button>
          )
        })}
        {list.length > 100 && <small>仅展示前 100 项</small>}
      </section>
    )
  }
  return (
    <div className="flowPage">
      <div className="labBar">
        <button
          disabled={!trail.length}
          onClick={() => {
            pick(trail.at(-1)!)
            setTrail(trail.slice(0, -1))
          }}
        >
          <ArrowLeft />
          返回
        </button>
        <Database />
        <b>{nodes.size.toLocaleString()} 个对象</b>
        <div className="grow" />
        <label>
          <input type="checkbox" checked={guess} onChange={(e) => infer(e.target.checked)} />
          包含文本推测
        </label>
        <select aria-label="血缘深度" value={depth} onChange={(e) => setDepth(+e.target.value)}>
          {[1, 2, 3, 5, 10].map((n) => (
            <option key={n} value={n}>
              最多 {n} 跳
            </option>
          ))}
        </select>
      </div>
      <div className="flowCanvas">
        <aside>
          <label className="flex">
            <Search size={15} />
            <input
              placeholder="定位 Schema 或对象"
              value={term}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <nav>
            {filtered.slice(0, 240).map((x) => (
              <button
                key={x.id}
                data-focus={x.name}
                className={x.id === current.id ? 'here' : ''}
                onClick={() => select(x.id)}
              >
                {x.kind === 'table' ? <Table2 /> : <Layers3 />}
                <span className="truncate">
                  {x.name}
                  <small>
                    {x.schema} · {labels[x.kind]}
                  </small>
                </span>
                <small>{(up.get(x.id)?.size || 0) + (down.get(x.id)?.size || 0)}</small>
              </button>
            ))}
            {filtered.length > 240 && <small>请搜索以缩小范围</small>}
            {!filtered.length && <small>没有匹配的对象</small>}
          </nav>
        </aside>
        <div className="flowBoard">
          {side(sources, false)}
          <div className="flowHub">
            {sources.length > 0 ? <ArrowRight /> : <i />}
            <article>
              <Network />
              <small>
                {current.schema} · {labels[current.kind]}
              </small>
              <strong>{current.name}</strong>
              <button onClick={() => jump(current)}>查看对象 →</button>
            </article>
            {impact.length > 0 ? <ArrowRight /> : <i />}
          </div>
          {side(impact, true)}
        </div>
      </div>
      <small>
        {meta.partial || catalog?.partial || graph.missing > 0 ? '部分依赖不可见。' : ''}
        视图与外键来自可见目录，函数、索引和文本推测限所选
        Schema。按最短路径展示，外键与所属关系仅表示结构依赖。
      </small>
    </div>
  )
}
