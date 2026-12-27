import { CacheExport } from './CacheExport'
import { Conditions } from './Conditions'
import type { Criteria } from './criteria'
import { useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsRight, ChevronsLeft, Trash2, HardDrive } from 'lucide-react'
import type { Batch } from './data'
import { Dialog, Icon } from './ui'
export type Filter = Criteria & {
  secondary?: boolean
  second: number
  reverse: boolean
  column: number
  find: string
  sort: number
  desc: boolean
}
export const emptyFilter: Filter = {
  rules: [],
  any: false,
  second: -1,
  reverse: false,
  column: -1,
  sort: -1,
  find: '',
  desc: false,
}
export type DiskPage = {
  original: number
  data: Batch
  offset: number
  index: number
  pages: number
  total: number
  bytes: number
}
export function CacheNav({
  page: c,
  token,
  source,
  loadingPage,
  filter,
  apply,
  streaming,
  change,
  release,
  busy,
}: {
  token: string
  source: string
  loadingPage: boolean
  filter: Filter
  apply: (q: Filter) => void
  streaming: boolean
  page: DiskPage
  change: (index: number) => void
  release: () => void
  busy: boolean
}) {
  const [n, edit] = useState(String(c.index + 1))
  const [visible, show] = useState(false),
    [q, set] = useState(filter)
  const fields = c.data.cols.map((x, i) => (
    <option value={i} key={i}>
      {i + 1} · {x}
    </option>
  ))
  return (
    <div className="cacheNav flex">
      <HardDrive />
      <span
        className="truncate"
        title="使用全局条件处理所有缓存行。表头排序、表格筛选、普通导出及对比仅限本页"
      >
        {streaming ? '写入中' : loadingPage ? '处理中…' : '缓存'} · {c.total.toLocaleString()}
        {c.original !== c.total ? ' / ' + c.original.toLocaleString() : ''} 行 ·{' '}
        {(c.bytes / 1048576).toFixed(1)} MiB
      </span>
      <button
        className="textBtn globalCache"
        disabled={busy || streaming}
        onClick={() => {
          set(filter)
          show(true)
        }}
      >
        {filter.rules.length || filter.sort >= 0 || filter.find ? '已应用全局条件' : '全局筛选与排序'}
      </button>
      <CacheExport token={token} source={source} page={c} busy={busy || streaming} />
      {visible && (
        <Dialog title="全局筛选与排序" close={() => show(false)}>
          <div className="body settings customEditor">
            {c.original > 1000000 && <small>全量处理 · 加密外部排序，释放缓存可中止</small>}
            <label className="flex">
              筛选列
              <div className="grow" />
              <select
                aria-label="全局筛选列"
                value={q.column}
                onChange={(e) => set({ ...q, column: +e.target.value })}
              >
                <option value={-1}>全部列</option>
                {fields}
              </select>
            </label>
            <input
              autoFocus
              className="globalFind"
              placeholder="包含文本，不区分大小写"
              value={q.find}
              onChange={(e) => set({ ...q, find: e.target.value })}
            />
            <label className="flex">
              排序列
              <div className="grow" />
              <select
                aria-label="全局排序列"
                value={q.sort}
                onChange={(e) => set({ ...q, sort: +e.target.value })}
              >
                <option value={-1}>原始顺序</option>
                {fields}
              </select>
            </label>
            <label className="flex">
              <input
                type="checkbox"
                checked={q.desc}
                disabled={q.sort < 0}
                onChange={(e) => set({ ...q, desc: e.target.checked })}
              />
              降序
            </label>
            {q.sort >= 0 && (
              <label className="flex">
                次排序
                <select value={q.second} onChange={(e) => set({ ...q, second: +e.target.value })}>
                  <option value={-1}>不追加</option>
                  {fields}
                </select>
                <input
                  type="checkbox"
                  checked={q.reverse}
                  onChange={(e) => set({ ...q, reverse: e.target.checked })}
                />
                降序
              </label>
            )}
            <Conditions cols={c.data.cols} q={q} set={(v) => set({ ...q, ...v })} />
            <p>
              基于已缓存的 {c.original.toLocaleString()}{' '}
              行。数字按数值，文本和精确数值字符串按字典序。升序时 NULL 在前。应用后重置本页筛选。
            </p>
          </div>
          <footer>
            <button
              onClick={() => {
                show(false)
                apply(emptyFilter)
              }}
            >
              清除全局条件
            </button>
            <div className="grow" />
            <button onClick={() => show(false)}>取消</button>
            <button
              className="primary applyGlobal"
              onClick={() => {
                show(false)
                apply({
                  ...q,
                  secondary: q.sort >= 0 && q.second >= 0,
                  second: q.sort < 0 ? -1 : q.second,
                })
              }}
            >
              应用
            </button>
          </footer>
        </Dialog>
      )}
      <div className="grow" />
      <Icon disabled={busy || !c.index} label="缓存首页" onClick={() => change(0)}>
        <ChevronsLeft />
      </Icon>
      <Icon disabled={busy || !c.index} label="上一缓存页" onClick={() => change(c.index - 1)}>
        <ChevronLeft />
      </Icon>
      <input
        aria-label="缓存页码"
        type="number"
        min={1}
        max={c.pages}
        disabled={busy}
        value={n}
        onChange={(e) => edit(e.target.value)}
        onBlur={() => edit(String(c.index + 1))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && Number.isInteger(+n) && +n > 0 && +n <= c.pages) change(+n - 1)
        }}
      />{' '}
      / {c.pages}
      <Icon
        disabled={busy || c.index + 1 >= c.pages}
        label="下一缓存页"
        onClick={() => change(c.index + 1)}
      >
        <ChevronRight />
      </Icon>
      <Icon
        disabled={busy || c.index + 1 >= c.pages}
        label="缓存末页"
        onClick={() => change(c.pages - 1)}
      >
        <ChevronsRight />
      </Icon>
      <Icon disabled={streaming} label="释放磁盘缓存" onClick={release}>
        <Trash2 />
      </Icon>
    </div>
  )
}
