import { useState, useMemo } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Dialog, Icon } from './ui'
import { diffResults, type Captured } from './diffRows'
import type { Value } from './data'
const names = ['全部差异', '仅左侧', '已变化', '仅右侧', '相同']
const cell = (v: Value | undefined) => (v === undefined ? '—' : JSON.stringify(v))
export function ResultDiff({ list, close }: { list: Captured[]; close: () => void }) {
  const [sources, set] = useState([0, 1]),
    [keys, key] = useState([0, 0]),
    [fields, field] = useState([-1, -1])
  const [scope, filter] = useState(0),
    [page, turn] = useState(0)
  const [a, b] = sources.map((i) => list[i])
  const diff = useMemo(() => {
    try {
      return diffResults(a.data, b.data, keys[0], keys[1], fields[0], fields[1])
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }, [a, b, keys, fields])
  const all = typeof diff === 'string' ? [] : diff.entries
  const rows = all.filter((r) => (scope ? r.kind === names[scope] : r.kind !== '相同'))
  const pages = Math.max(1, Math.ceil(rows.length / 50))
  return (
    <Dialog wide title="查询结果对比" close={close}>
      <div className="body resultLens">
        <div className="lensSources">
          {[a, b].map((d, i) => (
            <section key={i}>
              <div className="flex">
                <b>{i ? '右侧' : '左侧'}</b>
                <select
                  aria-label={i ? '右侧结果' : '左侧结果'}
                  value={sources[i]}
                  onChange={(e) => {
                    const x = [...sources]
                    x[i] = +e.target.value
                    set(x)
                    key([0, 0])
                    field([-1, -1])
                    turn(0)
                  }}
                >
                  {list.map((l, j) => (
                    <option key={j} disabled={j === sources[1 - i]} value={j}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <small>
                {d.data.rows.length.toLocaleString()} 行 · {d.note || '最近一次执行'}
              </small>
              <div className="flex">
                {[keys, fields].map((sel, n) => (
                  <label key={n}>
                    {n ? '对比列' : '唯一键'}
                    <select
                      value={sel[i]}
                      onChange={(e) => {
                        const x = [...sel],
                          v = +e.target.value
                        x[i] = v
                        if (n) {
                          if (v < 0) x[1 - i] = -1
                          else if (x[1 - i] < 0) x[1 - i] = 0
                          field(x)
                        } else key(x)
                        turn(0)
                      }}
                    >
                      {!!n && <option value="-1">同名列</option>}
                      {d.data.cols.map((name, j) => (
                        <option key={j} value={j}>
                          {j + 1} · {name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </section>
          ))}
          <Icon
            label="交换两侧"
            onClick={() => {
              set([...sources].reverse())
              key([...keys].reverse())
              field([...fields].reverse())
              turn(0)
            }}
          >
            <ArrowLeftRight />
          </Icon>
        </div>
        {typeof diff === 'string' ? (
          <div className="failure">{diff}</div>
        ) : (
          <>
            <div className="lensTabs flex">
              {names.map((name, i) => (
                <button
                  key={name}
                  className={scope === i ? 'chosen' : ''}
                  onClick={() => {
                    filter(i)
                    turn(0)
                  }}
                >
                  {name} <b>{all.filter((r) => (i ? r.kind === name : r.kind !== '相同')).length}</b>
                </button>
              ))}
            </div>
            <small>
              {diff.pairs.length
                ? '已匹配 ' +
                  diff.pairs.length +
                  ' 个值列 · 仅对比已加载的原始结果，区分类型，忽略表格本地筛选。'
                : '仅核对键是否存在。请选择两侧的对比列以检查值变化。'}
            </small>
            <div className="lensRows">
              {rows.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>状态</th>
                      <th>键值</th>
                      <th>字段</th>
                      <th>左侧</th>
                      <th>右侧</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(page * 50, page * 50 + 50).map((r, i) => {
                      const pairs = diff.pairs.filter(
                        ([j, k]) => r.kind !== '已变化' || r.a?.[j] !== r.b?.[k],
                      )
                      return (
                        <tr key={i}>
                          <td>
                            <b>{r.kind}</b>
                          </td>
                          <td>{cell(r.key)}</td>
                          {[0, 1, 2].map((n) => (
                            <td key={n}>
                              {pairs.map(([j, k]) => {
                                const val =
                                  n === 0
                                    ? a.data.cols[j] +
                                      (a.data.cols[j] === b.data.cols[k] ? '' : ' / ' + b.data.cols[k])
                                    : cell(n === 1 ? r.a?.[j] : r.b?.[k])
                                return (
                                  <div key={j} title={val}>
                                    {val}
                                  </div>
                                )
                              })}
                            </td>
                          ))}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="empty">当前范围无记录</div>
              )}
            </div>
          </>
        )}
      </div>
      <footer>
        <small>只读快照 · 不执行 SQL 或同步写入</small>
        <div className="grow" />
        <button disabled={!page} onClick={() => turn(page - 1)}>
          上一页
        </button>
        {page + 1} / {pages}
        <button disabled={page + 1 >= pages} onClick={() => turn(page + 1)}>
          下一页
        </button>
        <button className="primary" onClick={close}>
          完成
        </button>
      </footer>
    </Dialog>
  )
}
