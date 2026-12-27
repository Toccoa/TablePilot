import { context } from './sqlSense.ts'
import type { DBObject, Column, Kind } from './data'
import type { Completion } from '@codemirror/autocomplete'

const reserved =
  /^(?:as|where|left|right|inner|outer|full|cross|join|order|group|by|limit|offset|on|using|having|returning|set|values|union|and|or|for|from|select|insert|update|delete|table|key|user|index|primary|default|references|constraint|unique|case|when|end|with|into|null|distinct|desc|asc|window|natural)$/i
function identifier(s: string, kind: Kind) {
  const q = kind === 'MySQL' ? String.fromCharCode(96) : '"'
  return /^[a-z_][a-z_0-9]*$/.test(s) && !reserved.test(s) ? s : q + s.replaceAll(q, q + q) + q
}
function unquote(s: string) {
  return /^["\x60]/.test(s) ? s.slice(1, -1).replaceAll(s[0] + s[0], s[0]) : s
}
const cache = new WeakMap<DBObject, Promise<Column[]>>()
export async function metadata(o: DBObject, load: (o: DBObject) => Promise<Column[]>) {
  let p = cache.get(o)
  if (!p) {
    p = load(o)
    cache.set(o, p)
  }
  try {
    return await p
  } catch (e) {
    cache.delete(o)
    throw e
  }
}
export async function suggestions(
  doc: string,
  pos: number,
  explicit: boolean,
  kind: Kind,
  objects: DBObject[],
  load: (o: DBObject) => Promise<Column[]>,
) {
  if (doc.length > 65536) return null
  const before = doc.slice(0, pos),
    part = before.match(/[\p{L}\p{N}_$]*$/u)![0]
  const from = pos - part.length
  if (!explicit && !part && doc[from - 1] !== '.') return null
  const tokens: string[] = []
  // Only inspect the current statement. Keep quoted names and skip comments and literal values.
  for (const m of doc.matchAll(
    /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|[\p{L}\p{N}_$]+|[.;(),]/gu,
  )) {
    const t = m[0]
    if (t === ';') {
      if (m.index >= pos) break
      tokens.length = 0
      continue
    }
    if (/^(--|\/\*|')/.test(t)) {
      if (m.index < pos && pos <= m.index + t.length) return null
      continue
    }
    tokens.push(t)
  }
  const prefix = doc.slice(0, from)
  const qualifier = prefix.match(/("(?:[^"]|"")*"|\x60[^\x60]*\x60|[\p{L}\p{N}_$]+)\.\s*$/u)?.[1]
  const key = qualifier && unquote(qualifier).toLowerCase()
  const tables = /\b(?:from|join|update|into)\s*$/i.test(prefix)
  const refs = new Map<string, DBObject>()
  for (let i = 0; i < tokens.length; i++) {
    if (!/^(from|join|update|into)$/i.test(tokens[i])) continue
    let j = i + 1,
      schema = ''
    if (tokens[j + 1] === '.') {
      schema = unquote(tokens[j])
      j += 2
    }
    if (!tokens[j]) continue
    const name = unquote(tokens[j])
    const matches = objects.filter(
      (o) => o.name.toLowerCase() === name.toLowerCase() && (!schema || o.schema === schema),
    )
    const table =
      matches.length === 1 ? matches[0] : matches.find((o) => o.schema === 'public' && o.name === name)
    if (!table) continue
    j++
    if (/^as$/i.test(tokens[j])) j++
    const alias =
      tokens[j] && !reserved.test(tokens[j]) && !/^[.,()]/.test(tokens[j]) ? unquote(tokens[j]) : name
    refs.set(alias, table)
    if (refs.size >= 8) break
  }
  const options: Completion[] = []
  if (/\bwith\b|\b(?:from|join)\s*\(/i.test(doc) || /\b(?:order|group)\s+by\s+[\w]*$/i.test(before)) {
    const ctx = await context(doc, pos, kind, objects, (o) => metadata(o, load), key)
    if (!key)
      for (const n of ctx.ctes.keys())
        options.push({ label: n, type: 'class', detail: 'CTE', apply: identifier(n, kind), boost: 70 })
    if (!tables) {
      for (const r of ctx.refs) {
        if (!key || r.alias.toLowerCase() === key)
          for (const c of r.derived || [])
            options.push({
              label: c.label,
              apply:
                (!key && ctx.refs.length > 1 ? identifier(r.alias, kind) + '.' : '') +
                identifier(c.label, kind),
              detail: r.alias + ' · ' + c.type,
              info: c.paths.join(' · '),
              type: 'property',
              boost: 50,
            })
      }
      if (!key && /\b(?:order|group)\s+by\s+[\w]*$/i.test(before))
        for (const c of ctx.output)
          options.push({
            label: c.label,
            apply: identifier(c.label, kind),
            detail: '结果列',
            type: 'property',
            boost: 75,
          })
    }
    if (options.length && !tables) return { from, options, validFor: /^[\p{L}\p{N}_$]*$/u }
  }
  if (!key && !tables && part.length >= 2)
    for (const fn of [
      'COUNT',
      'SUM',
      'MAX',
      'MIN',
      'AVG',
      'COALESCE',
      'NULLIF',
      'LOWER',
      'UPPER',
      'LENGTH',
      'ROUND',
      'ROW_NUMBER',
      'RANK',
      ...(kind === 'PostgreSQL'
        ? ['DATE_TRUNC', 'STRING_AGG']
        : kind === 'MySQL'
          ? ['DATE_FORMAT', 'GROUP_CONCAT']
          : ['STRFTIME', 'GROUP_CONCAT']),
    ]) {
      if (fn.startsWith(part.toUpperCase()))
        options.push({
          label: fn,
          type: 'function',
          detail: kind + ' · 函数',
          apply: (v, _c, a, b) => {
            v.dispatch({
              changes: { from: a, to: b, insert: fn + '()' },
              selection: { anchor: a + fn.length + 1 },
            })
          },
          boost: 20,
        })
    }
  const matching = [...refs].filter(([a]) => !key || a.toLowerCase() === key)
  if (!tables && matching.length) {
    const results = await Promise.all(
      matching.map(async ([alias, o]) => {
        let p = cache.get(o)
        if (!p) {
          p = load(o)
          cache.set(o, p)
        }
        try {
          return (await p).map((c) => ({
            label: c.name,
            apply:
              (!key && refs.size > 1 ? identifier(alias, kind) + '.' : '') + identifier(c.name, kind),
            detail: alias + ' · ' + c.type + (c.primary ? ' · PK' : ''),
            info: [o.schema + '.' + o.name + '.' + c.name, c.comment].filter(Boolean).join(' · '),
            type: 'property',
            boost: 35,
          }))
        } catch {
          cache.delete(o)
          return []
        }
      }),
    )
    options.push(...results.flat())
  }
  if (!key || !matching.length) {
    const schemas = new Set(objects.map((o) => o.schema))
    if (!key)
      for (const schema of schemas)
        options.push({
          label: schema,
          type: 'namespace',
          apply: identifier(schema, kind),
          detail: 'Schema',
        })
    for (const o of objects) {
      if (key && o.schema.toLowerCase() !== key) continue
      const qualified = !key && kind === 'PostgreSQL'
      options.push({
        label: o.name,
        apply: (qualified ? identifier(o.schema, kind) + '.' : '') + identifier(o.name, kind),
        type: 'class',
        detail: o.schema + (o.view ? ' · 视图' : ' · 表'),
        boost: tables ? 55 : 0,
      })
    }
  }
  return options.length ? { from, options, validFor: /^[\p{L}\p{N}_$]*$/u } : null
}
