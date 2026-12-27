import type { Kind, DBObject, Column } from './data'
type Token = { s: string; key: string; at: number; end: number; depth: number; literal?: boolean }
type Fault = { from: number; to: number; message: string }
const word = /^[\p{L}_$][\p{L}\p{N}_$]*$/u
const ident = (t?: Token) => !!t && !t.literal && (word.test(t.s) || /^["\x60[]/.test(t.s))
const name = (s: string) =>
  /^["\x60[]/.test(s) ? s.slice(1, -1).replaceAll(s.at(-1)!.repeat(2), s.at(-1)!) : s
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
export function scan(sql: string, kind: Kind) {
  const tokens: Token[] = [],
    faults: Fault[] = [],
    stack: number[] = []
  const issue = (i: number, message: string) => {
    if (faults.length < 60) faults.push({ from: i, to: i + 1, message })
  }
  const re = /\s+|--[^\n]*|\/\*|[\p{L}\p{N}_]+|\$[a-zA-Z_0-9]*\$|./guy
  for (let i = 0; i < sql.length;) {
    re.lastIndex = i
    const at = i,
      hit = re.exec(sql)![0]
    i += hit.length
    if (/^\s|^--/.test(hit)) continue
    if (kind === 'MySQL' && hit === '#') {
      const n = sql.indexOf('\n', i)
      i = n < 0 ? sql.length : n
      continue
    }
    if (hit === '/*') {
      let level = 1
      while (i < sql.length && level) {
        if (sql.startsWith('*/', i)) {
          level--
          i += 2
        } else if (kind === 'PostgreSQL' && sql.startsWith('/*', i)) {
          level++
          i += 2
        } else i++
      }
      if (level) issue(at, '块注释缺少 */')
      continue
    }
    const dollar = kind === 'PostgreSQL' && hit.startsWith('$') && hit.length > 1
    const closing = dollar
      ? hit
      : hit === '[' && kind === 'SQLite'
        ? ']'
        : /^['"\x60]$/.test(hit)
          ? hit
          : ''
    if (closing) {
      let done = false
      while (i < sql.length) {
        if (sql.startsWith(closing, i)) {
          i += closing.length
          if (!dollar && sql[i] === closing) {
            i++
            continue
          }
          done = true
          break
        }
        if (
          sql[i] === '\\' &&
          (kind === 'MySQL' || (kind === 'PostgreSQL' && /[eE]/.test(sql[at - 1] || ''))) &&
          !dollar
        )
          i++
        i++
      }
      if (!done) issue(at, '引号未闭合，缺少 ' + closing)
    }
    if (hit === ')' && stack.pop() === undefined) issue(at, '没有与此处匹配的左括号')
    const s = sql.slice(at, i)
    tokens.push({
      s,
      key: s.toLowerCase(),
      at,
      end: Math.min(i, sql.length),
      depth: stack.length,
      literal: dollar || hit === "'",
    })
    if (hit === '(') stack.push(at)
  }
  for (const n of stack) issue(n, '左括号缺少对应的右括号')
  return { tokens, faults }
}
export function problems(sql: string, kind: Kind) {
  if (sql.length > 262144) return [{ from: 0, to: 1, message: '脚本超过 256K 字符，已暂停本地检查' }]
  const { tokens, faults } = scan(sql, kind)
  for (let i = 0; i < tokens.length && faults.length < 60; i++) {
    const t = tokens[i],
      k = t.key,
      n = tokens[i + 1]?.key,
      prev = tokens[i - 1]?.key
    const end = !n || n === ';' || n === ')'
    const clause = /^(from|where|group|order|having|limit|offset|join|union|returning|then|else)$/.test(
      n,
    )
    let msg = ''
    if (k === 'select' && (end || n === 'from' || n === ',' || n === 'where'))
      msg = 'SELECT 后缺少字段或表达式'
    else if (k === ',' && (end || clause || n === ',')) msg = '逗号后缺少表达式'
    else if (/^(from|join|into|update)$/.test(k) && (end || clause) && prev !== 'for')
      msg = '缺少表名或子查询'
    else if (/^(where|having|on|and|or|by|set|as|=|\+|-|\/)$/.test(k) && (end || clause) && prev !== ':')
      msg = '缺少表达式'
    else if ((k === 'group' || k === 'order') && n !== 'by' && prev !== '.' && prev !== 'within')
      msg = k.toUpperCase() + ' 后是否缺少 BY？'
    else if (
      /^(sleect|selet|selct|slect|selec|selectt|udpate|updat|delet|inser)$/.test(k) &&
      (!prev || prev === ';')
    )
      msg = '检查语句关键字拼写'
    if (msg) faults.push({ from: t.at, to: t.end, message: msg })
  }
  return faults.sort((a, b) => a.from - b.from)
}
export function errorSpan(doc: string, stmt: string, anchor: number, error: string) {
  const start = doc.lastIndexOf(stmt, Math.max(0, anchor))
  if (
    start < 0 ||
    !stmt ||
    (anchor > start + stmt.length &&
      doc
        .slice(start + stmt.length, anchor)
        .trim()
        .replaceAll(';', ''))
  )
    return
  const pos = error.match(/(?:POSITION|位置)\s*[:=]?\s*(\d+)/i)
  const near = error.match(
    /(?:near |column: |table: |column |relation |Unknown column )["']?([\p{L}\p{N}_$.]+)/iu,
  )
  const line = error.match(/(?:at line|LINE)\s+(\d+)/i)
  let offset = -1
  if (pos)
    offset = Array.from(stmt)
      .slice(0, Number(pos[1]) - 1)
      .join('').length
  else if (near) offset = stmt.toLowerCase().indexOf(near[1].toLowerCase())
  if (offset < 0 && line)
    offset = stmt
      .split('\n')
      .slice(0, +line[1] - 1)
      .reduce((n, s) => n + s.length + 1, 0)
  if (offset < 0 || offset > stmt.length) return
  const from = start + Math.min(stmt.length - 1, offset)
  return {
    from,
    to: Math.min(
      start + stmt.length,
      from + (stmt.slice(offset).match(/^[\p{L}\p{N}_$]+/u)?.[0].length || 1),
    ),
  }
}
type Origin = { label: string; type: string; paths: string[] }
type Ref = { alias: string; table?: DBObject; derived?: Origin[] }
type Loader = (o: DBObject) => Promise<Column[]>
const stop =
  /^(select|join|as|on|where|left|right|full|outer|inner|cross|using|union|group|order|having|limit|offset|returning|set|values|natural|window|for)$/i
export async function context(
  sql: string,
  pos: number,
  kind: Kind,
  objects: DBObject[],
  load: Loader,
  only?: string,
) {
  const { tokens: all } = scan(sql, kind)
  const begin = [...all].reverse().find((t) => t.s === ';' && !t.depth && t.at < pos)?.end ?? 0
  const end = all.find((t) => t.s === ';' && !t.depth && t.at >= pos)?.at ?? sql.length
  const ts = all.filter((t) => t.at >= begin && t.at < end)
  const ctes = new Map<string, Origin[]>()
  let budget = 16
  let work = 20000
  const fields = async (r: Ref): Promise<Origin[]> => {
    if (r.derived) return r.derived
    const o = r.table
    if (!o || budget-- <= 0) return []
    try {
      return (await load(o)).map((c) => ({
        label: c.name,
        type: c.type,
        paths: [o.schema + '.' + o.name + '.' + c.name],
      }))
    } catch {
      return []
    }
  }
  async function scope(
    tokens: Token[],
    depth: number,
    project: boolean,
  ): Promise<{ refs: Ref[]; output: Origin[] }> {
    const top = tokens.filter((t) => t.depth === depth),
      refs: Ref[] = []
    const select = top.findIndex((t) => t.key === 'select')
    const inner = async (i: number) => {
      const from = top[i].end,
        to = top[i + 1]?.at ?? end
      if (depth > 4 || budget <= 0) return []
      return (
        await scope(
          tokens.filter((t) => t.at >= from && t.at < to),
          depth + 1,
          true,
        )
      ).output
    }
    if (top[0]?.key === 'with' && depth === 0) {
      for (let i = 1; i < select && ctes.size < 12; i++) {
        if (ident(top[i]) && top[i + 1]?.key === 'as' && top[i + 2]?.s === '(')
          ctes.set(name(top[i].s).toLowerCase(), await inner(i + 2))
      }
    }
    for (let i = 0; i < top.length && refs.length < 12; i++) {
      if (!/^(from|join|update|into)$/.test(top[i].key)) continue
      let j = i + 1
      if (!top[j]) continue
      if (top[j].s === '(') {
        const sub = await inner(j)
        j += 2
        if (top[j]?.key === 'as') j++
        if (ident(top[j])) refs.push({ alias: name(top[j].s), derived: sub })
        continue
      }
      let schema = ''
      if (top[j + 1]?.s === '.') {
        schema = name(top[j].s)
        j += 2
      }
      if (!ident(top[j])) continue
      const table = name(top[j++].s)
      if (top[j]?.key === 'as') j++
      const alias = ident(top[j]) && !stop.test(top[j].s) ? name(top[j].s) : table
      const matches = objects.filter((o) => eq(o.name, table) && (!schema || eq(o.schema, schema)))
      refs.push({
        alias,
        table: matches.length === 1 ? matches[0] : undefined,
        derived: !schema ? ctes.get(table.toLowerCase()) : undefined,
      })
    }
    const groups = await Promise.all(
      refs.map(async (r) => ({
        alias: r.alias,
        cols: !project && only && !eq(only, r.alias) ? [] : await fields(r),
      })),
    )
    const output: Origin[] = []
    if (select >= 0 && top.length < 2500) {
      let start = top[select].end
      for (const term of [
        ...top.slice(select + 1),
        { key: 'from', at: tokens.at(-1)?.end ?? end, end },
      ]) {
        if (output.length >= 1024 || work <= 0) break
        if (term.key !== ',' && term.key !== 'from') continue
        const part = tokens.filter((t) => t.at >= start && t.at < term.at)
        start = term.end
        const as = part.findIndex((t) => t.key === 'as' && t.depth === depth)
        const expr = as >= 0 ? part.slice(0, as) : part
        const last = expr.at(-1)
        if (last?.s === '*' && expr.length <= 3) {
          for (const g of groups)
            if (expr.length === 1 || eq(g.alias, name(expr[0].s)))
              output.push(...g.cols.slice(0, Math.max(0, 1024 - output.length)))
        } else if (last) {
          const found: Origin[] = []
          for (const [i, t] of expr.entries()) {
            if (--work < 0 || found.length > 128) break
            if (!ident(t) || ['.', '('].includes(expr[i + 1]?.s)) continue
            const q = expr[i - 1]?.s === '.' ? name(expr[i - 2]?.s || '') : ''
            for (const g of groups)
              if (!q || eq(q, g.alias)) found.push(...g.cols.filter((c) => eq(c.label, name(t.s))))
          }
          const label = as >= 0 ? part[as + 1]?.s : ident(last) ? last.s : undefined
          if (label)
            output.push({
              label: name(label),
              type: found.length === 1 ? found[0].type : '表达式',
              paths: [...new Set(found.flatMap((c) => c.paths))].slice(0, 64),
            })
        }
        if (term.key === 'from') break
      }
    }
    if (!project) for (const [i, r] of refs.entries()) r.derived = groups[i].cols
    return { refs, output }
  }
  const { refs, output } = await scope(ts, 0, false)
  return { refs, output, ctes, ts }
}
export async function lineage(sql: string, pos: number, kind: Kind, objects: DBObject[], load: Loader) {
  if (sql.length > 65536) return
  const { refs, output, ts } = await context(sql, pos, kind, objects, load)
  const i = ts.findIndex((t) => t.at <= pos && t.end >= pos && ident(t))
  if (i < 0) return
  const t = ts[i],
    label = name(t.s),
    q = ts[i - 1]?.s === '.' ? name(ts[i - 2]?.s || '') : ''
  const matches = refs
    .filter((r) => !q || eq(r.alias, q))
    .flatMap((r) => r.derived || [])
    .filter((c) => eq(c.label, label))
  const cols =
    !q && ts[i - 1]?.key === 'as'
      ? output.filter((c) => eq(c.label, label))
      : matches.length
        ? matches
        : !q
          ? output.filter((c) => eq(c.label, label))
          : []
  const paths = [...new Set(cols.flatMap((c) => c.paths))]
  if (paths.length) return { from: t.at, to: t.end, paths, label, type: cols[0]?.type }
}
