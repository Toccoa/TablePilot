import { useState, useEffect, useMemo } from 'react'
import { FileUp } from 'lucide-react'
import { api, message } from './bridge'
import { changes, type Draft, type Snapshot } from './changes'
import { buildDraft, suggest, type RecordRow } from './bulk'
import { Dialog } from './ui'
type Props = {
  csv: boolean
  initial: string
  snap: Snapshot
  draft: Draft
  token: string
  manual: boolean
  staged: number
  visible: number[]
  sel: [number, number]
  target: string
  close: () => void
  accept: (d: Draft) => void
}
export function ImportDialog({
  csv,
  initial,
  snap,
  draft,
  token,
  manual,
  staged,
  sel,
  visible,
  target,
  close,
  accept,
}: Props) {
  const at = visible.indexOf(sel[0])
  const [update, overwrite] = useState(!csv && at >= 0 && !!snap.rows[sel[0]])
  const [file, load] = useState<{ name: string; base64: string }>(),
    [encoding, encode] = useState('utf-8')
  const [input, type] = useState(initial),
    [sep, split] = useState(csv ? ',' : '\t'),
    [header, head] = useState(csv),
    [nulls, recognize] = useState(false)
  const [parsed, parse] = useState<RecordRow[]>([]),
    [mapping, map] = useState<number[]>([])
  const [error, fail] = useState(''),
    [busy, lock] = useState(false)
  const data = header ? parsed.slice(1) : parsed
  const targets = update ? visible.slice(at) : null
  const source = useMemo(() => {
    if (!file) return { text: input }
    try {
      return {
        text: new TextDecoder(encoding, { fatal: true }).decode(
          Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0)),
        ),
      }
    } catch {
      return { error: '无法解码，请切换文件编码' }
    }
  }, [file, encoding, input])
  function invalidate() {
    parse([])
    fail('')
  }
  useEffect(() => {
    let live = true
    const t = setTimeout(async () => {
      if (!source.text) {
        if (file && !source.error) fail('文件为空，请重新选择')
        return
      }
      try {
        if (new TextEncoder().encode(source.text).length > 4194304)
          throw Error('内容超过 4 MiB，请分批导入')
        const result = await api.parseDelimited(source.text, sep, header)
        if (live) {
          parse(result)
          map(suggest(snap, result[0], header, update ? sel[1] : 0))
        }
      } catch (e) {
        if (live) fail(message(e))
      }
    }, 160)
    return () => {
      clearTimeout(t)
      live = false
    }
  }, [source, sep, header, update])
  async function pick() {
    lock(true)
    try {
      const f = await api.pickCSV()
      if (f.name) {
        invalidate()
        load(f)
        split(/\.tsv$/i.test(f.name) ? '\t' : ',')
      }
    } catch (e) {
      fail(message(e))
    } finally {
      lock(false)
    }
  }
  async function apply() {
    if (!data.length || busy) return
    lock(true)
    fail('')
    try {
      const { next, lines } = buildDraft(snap, draft, data, mapping, targets, nulls)
      if (Object.keys(next).length + staged > 500) throw Error('合并后超过每事务 500 行，请拆分批次')
      if (Object.keys(next).length) {
        try {
          const result = await api.previewEdit(token, changes(next), manual)
          await api.dismissPreview(token, result.id)
        } catch (e) {
          throw Error(
            message(e).replace(/第 (\d+) 行 ·/, (_, n) =>
              lines.has(+n - 1) ? '输入第 ' + lines.get(+n - 1) + ' 行 ·' : '原草稿第 ' + n + ' 行 ·',
            ),
          )
        }
      }
      accept(next)
    } catch (e) {
      fail(message(e))
      lock(false)
    }
  }
  const issue = source.error || error
  return (
    <Dialog wide busy={busy} title={csv ? '导入 CSV' : '批量粘贴'} close={close}>
      <div className="body importBody" inert={busy}>
        <strong className="truncate" title={target}>
          {target}
        </strong>
        {csv ? (
          <div className="flex">
            <button className="textBtn pickCSV" onClick={pick}>
              <FileUp />
              {file ? '更换文件' : '选择文件'}
            </button>
            <span className="truncate grow">{file?.name || 'CSV / TSV · 最大 4 MiB'}</span>
            <select
              value={encoding}
              aria-label="文件编码"
              onChange={(e) => {
                invalidate()
                encode(e.target.value)
              }}
            >
              <option value="utf-8">UTF-8</option>
              <option value="gb18030">GB18030 / GBK</option>
            </select>
          </div>
        ) : (
          <>
            <div className="flex">
              <div className="segments">
                <button
                  className={!update ? 'on' : ''}
                  onClick={() => {
                    if (update) {
                      invalidate()
                      overwrite(false)
                    }
                  }}
                >
                  新增行
                </button>
                <button
                  disabled={at < 0 || !snap.rows[sel[0]]}
                  className={update ? 'on' : ''}
                  onClick={() => {
                    if (!update) {
                      invalidate()
                      overwrite(true)
                    }
                  }}
                >
                  覆盖选区起的行
                </button>
              </div>
              <span className="muted">
                {update
                  ? '从 ' + snap.columns[sel[1]].name + ' 开始，按可见顺序覆盖'
                  : '追加记录，未映射字段使用默认值'}
              </span>
            </div>
            <textarea
              className="pasteInput"
              autoFocus
              placeholder="粘贴表格数据，默认按制表符分列"
              value={input}
              onChange={(e) => {
                invalidate()
                type(e.target.value)
              }}
            />
          </>
        )}
        <div className="flex importSettings">
          <select
            aria-label="分隔符"
            value={sep}
            onChange={(e) => {
              invalidate()
              split(e.target.value)
            }}
          >
            {[
              ['\t', '制表符'],
              [',', '逗号'],
              [';', '分号'],
              ['|', '竖线'],
            ].map(([v, l]) => (
              <option value={v} key={v}>
                {l}
              </option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={header}
              onChange={(e) => {
                invalidate()
                head(e.target.checked)
              }}
            />{' '}
            首行为列名
          </label>
          <label>
            <input
              type="checkbox"
              checked={nulls}
              onChange={(e) => {
                fail('')
                recognize(e.target.checked)
              }}
            />{' '}
            将 \N 转为 NULL
          </label>
        </div>
        {!!parsed.length && (
          <>
            <div className="flex">
              <b>
                {update ? '覆盖' : '新增'} {data.length} 行 · {mapping.length} 列
              </b>
              <div className="grow" />
              <span className="muted">核对字段映射 · 预览前 {Math.min(20, data.length)} 行</span>
            </div>
            <div className="importSample">
              <table>
                <thead>
                  <tr>
                    <th>{update ? '目标主键' : '源行'}</th>
                    {mapping.map((j, k) => (
                      <th key={k}>
                        <div>{header ? parsed[0].cells[k] : '第 ' + (k + 1) + ' 列'}</div>
                        <select
                          aria-label={'第 ' + (k + 1) + ' 列映射'}
                          value={j}
                          onChange={(e) => {
                            fail('')
                            map(mapping.map((v, i) => (i === k ? +e.target.value : v)))
                          }}
                        >
                          <option value={-2} disabled>
                            选择字段
                          </option>
                          <option value={-1}>忽略此列</option>
                          {snap.columns.map((c, i) => (
                            <option key={i} value={i} disabled={c.generated || (update && c.primary)}>
                              {c.name}
                              {c.generated || (update && c.primary) ? ' · 只读' : ''}
                            </option>
                          ))}
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.slice(0, 20).map(({ line, cells }, i) => (
                    <tr key={line}>
                      <td>
                        {targets
                          ? snap.columns
                              .flatMap((c, j) =>
                                c.primary ? [snap.rows[targets[i]]?.[j] ?? '越界'] : [],
                              )
                              .join(' / ')
                          : line}
                      </td>
                      {cells.map((v, j) => (
                        <td key={j} className={mapping[j] === -1 ? 'ignored' : ''} title={v}>
                          {nulls && v === '\\N' ? <i>NULL</i> : v === '' ? <i>空串</i> : v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <span className="hint">
          空字段保留为空字符串。每批最多 500 行，加入草稿后可整体撤销，预览 SQL 并确认后才会写入。
        </span>
        {issue && (
          <span role="alert" className="failure">
            {issue}
          </span>
        )}
      </div>
      <footer>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <div className="grow" />
        <button className="primary stageBulk" disabled={!data.length || busy} onClick={apply}>
          {busy ? '处理中…' : '加入草稿'}
        </button>
      </footer>
    </Dialog>
  )
}
