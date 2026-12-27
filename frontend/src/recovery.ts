import type { Tab } from './data'
import type { Trace } from './diagnostics'
export type Desk = {
  split?: { ids: string[]; vertical: boolean; ratio: number }
  tabs: Tab[]
  current: string
  stars: string[]
  width: number
  history: Trace[]
}
export const secret =
  /password|passwd|secret|bearer\s|private[ _-]?key|access[ _-]?key|api[ _-]?key|token|identified\s+by|:\/\/[^/\s]+:[^/\s]+@/i
export function snapshot(d: Desk) {
  const history = d.history.filter((r) => !secret.test(r.sql) && r.sql.length <= 16384).slice(0, 200)
  const tabs = d.tabs
    .filter((t) => !secret.test(t.text) && t.text.length <= 262144)
    .map((t) => ({
      id: t.id,
      source: t.source,
      title: t.title,
      text: t.text,
      object: t.object,
      restored: true,
    }))
  return JSON.stringify({
    split: d.split,
    history,
    tabs,
    stars: d.stars,
    current: d.current,
    width: d.width,
  })
}
function validStar(key: string) {
  if (typeof key !== 'string') return false
  try {
    const v = JSON.parse(key)
    return Array.isArray(v) && v.length === 3 && v.every((s) => typeof s === 'string')
  } catch {
    return false
  }
}
export function restore(value: string | null): Desk {
  const empty = { tabs: [], history: [], stars: [], width: 264, current: '' }
  if (!value || value.length > 1800000) return empty
  try {
    const d = JSON.parse(value) as Desk
    if (
      !Array.isArray(d.tabs) ||
      !Array.isArray(d.history) ||
      !Array.isArray(d.stars) ||
      !Number.isFinite(d.width)
    )
      return empty
    const tabs: Tab[] = [],
      seen = new Set<string>()
    for (const t of d.tabs) {
      if (
        !t ||
        typeof t.id !== 'string' ||
        typeof t.title !== 'string' ||
        typeof t.source !== 'string' ||
        typeof t.text !== 'string' ||
        seen.has(t.id) ||
        t.text.length > 262144 ||
        secret.test(t.text)
      )
        continue
      const obj = t.object
      if (obj) {
        if (
          typeof obj.name !== 'string' ||
          typeof obj.schema !== 'string' ||
          typeof obj.view !== 'boolean' ||
          typeof obj.sql !== 'string' ||
          t.id !== JSON.stringify([t.source, obj.schema, obj.name])
        )
          continue
      } else if (!/^query-\d{1,10}$/.test(t.id)) continue
      seen.add(t.id)
      tabs.push({
        id: t.id,
        source: t.source,
        title: t.title,
        text: t.text,
        object: obj,
        auto: false,
        restored: true,
      })
    }
    const history = d.history
      .filter(
        (r) =>
          r &&
          typeof r.source === 'string' &&
          typeof r.sql === 'string' &&
          r.sql.length <= 16384 &&
          !secret.test(r.sql) &&
          typeof r.failed === 'boolean' &&
          [r.rows, r.at, r.ms].every(Number.isFinite),
      )
      .slice(0, 200)
    return {
      tabs,
      ...(d.split &&
      typeof d.split.vertical === 'boolean' &&
      Number.isFinite(d.split.ratio) &&
      d.split.ratio >= 38 &&
      d.split.ratio <= 62 &&
      Array.isArray(d.split.ids) &&
      d.split.ids.length === 2 &&
      d.split.ids[0] !== d.split.ids[1] &&
      d.split.ids.includes(d.current) &&
      d.split.ids.every((id) => tabs.some((t) => t.id === id && !t.object))
        ? { split: d.split }
        : {}),
      history,
      current: seen.has(d.current) ? d.current : '',
      stars: d.stars.filter(validStar),
      width: Math.max(222, Math.min(400, d.width)),
    }
  } catch {
    return empty
  }
}

export function windowKeys(root: string) {
  const result: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k?.startsWith(root + '.window.') && /^win-[a-f0-9-]{36}$/.test(k.slice(root.length + 8)))
      result.push(k)
  }
  return result.sort()
}
