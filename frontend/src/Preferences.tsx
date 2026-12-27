import { useState } from 'react'
import { Dialog } from './ui'
const key = import.meta.env.MODE === 'smoke' ? 'tablepilot.smoke.editor' : 'tablepilot.editor'
const defaults = {
  size: 14,
  tab: 4,
  wrap: false,
  lint: true,
  hover: true,
  font: 'JetBrains Mono',
  run: 'Mod-Enter',
  plan: 'Mod-Alt-e',
  trace: 'F12',
  issues: 'F8',
}
const keys = ['Mod-Enter', 'F5', 'F6', 'F7', 'F8', 'F9', 'F12', 'Mod-Alt-e', 'Mod-Alt-l']
const fonts = ['JetBrains Mono', 'Menlo', 'Consolas', 'monospace']
export function preference() {
  try {
    const v = { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') } as typeof defaults
    const actions = [v.run, v.plan, v.trace, v.issues]
    if (
      actions.some((k) => !keys.includes(k)) ||
      new Set(actions).size !== 4 ||
      !fonts.includes(v.font) ||
      ![2, 4, 8].includes(v.tab) ||
      ![12, 13, 14, 15, 16, 18, 20].includes(v.size) ||
      [v.wrap, v.hover, v.lint].some((t) => typeof t !== 'boolean')
    )
      return defaults
    return v
  } catch {
    return defaults
  }
}
export const settingsEvent = 'tp-editor-settings'
export function Preferences({ close }: { close: () => void }) {
  const [v, set] = useState(preference),
    [error, say] = useState('')

  return (
    <Dialog title="编辑器与快捷键" close={close}>
      <div className="body settings customEditor">
        <div className="fontSample" style={{ fontSize: v.size, fontFamily: v.font + ', monospace' }}>
          <b>SELECT</b> product, amount <b>FROM</b> orders
        </div>
        {(['font', 'size', 'tab', 'run', 'plan', 'trace', 'issues'] as const).map((k, i) => (
          <label className="flex" key={k}>
            {['等宽字体', '字号', 'Tab 宽度', '执行语句', '执行计划', '字段来源', '下一处诊断'][i]}
            <div className="grow" />
            <select
              value={v[k]}
              onChange={(e) =>
                set({ ...v, [k]: i === 1 || i === 2 ? Number(e.target.value) : e.target.value })
              }
            >
              {(i === 0
                ? fonts
                : i === 1
                  ? [12, 13, 14, 15, 16, 18, 20]
                  : i === 2
                    ? [2, 4, 8]
                    : keys
              ).map((x) => (
                <option value={x} key={x}>
                  {String(x).replace('Mod', '⌘ / Ctrl')}
                </option>
              ))}
            </select>
          </label>
        ))}
        {(['wrap', 'lint', 'hover'] as const).map((k, i) => (
          <label className="flex" key={k}>
            <input
              type="checkbox"
              checked={v[k]}
              onChange={(e) => set({ ...v, [k]: e.target.checked })}
            />
            {['自动折行', '实时检查常见语法错误', '悬浮显示字段来源'][i]}
          </label>
        ))}
        <small className="failure">{error}</small>
      </div>
      <footer>
        <button onClick={() => set(defaults)}>恢复默认</button>
        <div className="grow" />
        <button onClick={close}>取消</button>
        <button
          className="primary"
          onClick={() => {
            if (new Set([v.run, v.trace, v.issues, v.plan]).size < 4) {
              say('快捷键不能重复')
              return
            }
            try {
              localStorage.setItem(key, JSON.stringify(v))
              window.dispatchEvent(new Event(settingsEvent))
              close()
            } catch {
              say('保存失败，请检查本机存储空间')
            }
          }}
        >
          应用设置
        </button>
      </footer>
    </Dialog>
  )
}
