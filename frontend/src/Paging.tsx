import { useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, Filter, Plus, X } from 'lucide-react'
import { Dialog, Icon, SelectMenu } from './ui'
import type { ServerPage, Filter as Rule } from './page'

const ops: Record<string, string> = {
  '=': '等于',
  '<>': '不等于',
  '>': '大于',
  '>=': '大于等于',
  '<': '小于',
  '<=': '小于等于',
  contains: '包含',
  prefix: '开头是',
  'IS NULL': '为 NULL',
  'IS NOT NULL': '非 NULL',
}
export function FilterButton({ server: s }: { server: ServerPage }) {
  const { page: p, columns } = s
  const [open, toggle] = useState(false),
    [rules, set] = useState<Rule[]>([]),
    [any, match] = useState(false)
  const blank = () => ({ field: columns[0], op: '=', value: '' })
  function update(i: number, change: Partial<Rule>) {
    set(rules.map((r, j) => (j === i ? { ...r, ...change } : r)))
  }
  function apply(filters: Rule[]) {
    toggle(false)
    s.change({ ...p, index: 0, any, filters })
  }
  return (
    <>
      <button
        className={'textBtn filterServer ' + (p.filters.length ? 'on' : '')}
        disabled={s.busy || !columns.length}
        onClick={() => {
          set(p.filters.length ? p.filters : [blank()])
          match(p.any)
          toggle(true)
        }}
        title={
          p.filters
            .map((r) => r.field + ' ' + ops[r.op] + ' ' + r.value)
            .join(p.any ? ' 或 ' : ' 且 ') || '在数据库中筛选'
        }
      >
        <Filter />
        筛选 {p.filters.length || ''}
      </button>
      {open && (
        <Dialog title="条件筛选" wide close={() => toggle(false)}>
          <div className="body rules">
            <div className="flex">
              <div className="segments">
                <button className={!any ? 'on' : ''} onClick={() => match(false)}>
                  满足全部
                </button>
                <button className={any ? 'on' : ''} onClick={() => match(true)}>
                  满足任一
                </button>
              </div>
              <div className="grow" />
              <span className="muted">在数据库中筛选 · 最多 12 项</span>
            </div>
            {rules.map((r, i) => (
              <div className="rule" key={i}>
                <select
                  aria-label="字段"
                  value={r.field}
                  onChange={(e) => update(i, { field: e.target.value })}
                >
                  {columns.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <select
                  aria-label="条件"
                  value={r.op}
                  onChange={(e) => update(i, { op: e.target.value })}
                >
                  {Object.entries(ops).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
                <input
                  autoFocus={!i}
                  disabled={r.op.includes('NULL')}
                  placeholder={r.op.includes('NULL') ? '无需输入' : '输入值，留空表示空字符串'}
                  value={r.op.includes('NULL') ? '' : r.value}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) apply(rules)
                  }}
                  onChange={(e) => update(i, { value: e.target.value })}
                />
                <Icon label="移除此条件" onClick={() => set(rules.filter((_, j) => i !== j))}>
                  <X />
                </Icon>
              </div>
            ))}
            <button
              className="textBtn"
              disabled={rules.length >= 12}
              onClick={() => set([...rules, blank()])}
            >
              <Plus />
              添加条件
            </button>
          </div>
          <footer>
            <button className="clearRules" onClick={() => apply([])}>
              清除筛选
            </button>
            <div className="grow" />
            <button onClick={() => toggle(false)}>取消</button>
            <button
              className="primary applyRules"
              disabled={rules.some((r) => !columns.includes(r.field))}
              onClick={() => apply(rules)}
            >
              应用筛选
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
export function Pager({ server: s, count }: { server: ServerPage; count: number }) {
  const { page: p, busy } = s
  const start = p.index * p.size
  function go(index: number) {
    if (!busy && index !== p.index) s.change({ ...p, index })
  }
  return (
    <div className="pager flex remotePager">
      <span>{count ? start + 1 + ' – ' + (start + count) : '0'} 行</span>
      <span className="sep" />
      <SelectMenu
        align="up"
        label={p.size + ' 行 / 页'}
        items={[10, 25, 50, 100, 200, 500].map((n) => [String(n), n + ' 行 / 页', n === p.size])}
        choose={(n) => {
          if (!busy) s.change({ ...p, index: 0, size: +n })
        }}
      />
      <div className="grow" />
      <span className="muted">{s.more ? '还有更多' : '已到末页'}</span>
      <Icon label="首页" disabled={busy || !p.index} onClick={() => go(0)}>
        <ChevronsLeft />
      </Icon>
      <Icon label="上一页" disabled={busy || !p.index} onClick={() => go(p.index - 1)}>
        <ChevronLeft />
      </Icon>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const el = e.currentTarget.elements.namedItem('jump') as HTMLInputElement
          go(Number(el.value) - 1)
          el.value = String(p.index + 1)
        }}
      >
        <input
          key={p.index}
          type="number"
          min={1}
          max={100000001}
          required
          disabled={busy}
          name="jump"
          title="输入页码后按 Enter"
          aria-label="页码"
          defaultValue={p.index + 1}
        />
      </form>
      <Icon label="下一页" disabled={busy || !s.more} onClick={() => go(p.index + 1)}>
        <ChevronRight />
      </Icon>
    </div>
  )
}
