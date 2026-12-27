import { scan } from './sqlSense.ts'
import type { Kind } from './data'
type Token = ReturnType<typeof scan>['tokens'][number]
type Parse = (sql: string) => unknown
type Span = { from: number; to: number }
export type Identity = { table: string; schema?: string; column: string }
type SymbolInfo = {
  role: string
  word: string
  table: string
  schema?: string
  refs: Span[]
  origin?: Identity
  local?: boolean
  expr?: Span
}
type Output = Map<string, SymbolInfo | null>
type Binding = { label: SymbolInfo; projection?: Output }
type Scope = { bindings: Map<string, Binding>; parent?: Scope }
const keyword = new Set(
  'select distinct all materialized preceding unbounded from left right inner outer cross join full lateral as where and or on not is null true false in between exists group by order asc desc limit offset having union intersect except case when then else end with recursive using natural like cast over partition rows range current row preceding following unbounded nulls first last filter window returning for fetch into collate escape regexp ilike similar interval date time timestamp bigint integer numeric text int varchar signed unsigned binary real boolean decimal double precision'.split(
    ' ',
  ),
)
const id = (x?: Token) =>
  !!x && !x.literal && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(x.s) && !keyword.has(x.key)
const tableKey = (schema: string | undefined, table: string, kind: Kind) =>
  [schema || '', table].map((x) => (kind === 'MySQL' ? x : x.toLowerCase()))
const keyOf = (s: Identity, kind: Kind) =>
  JSON.stringify([...tableKey(s.schema, s.table, kind), s.column.toLowerCase()])
function indexStatement(ts: Token[], kind: Kind) {
  if (ts.some((t) => !t.literal && /^["\x60[]/.test(t.s))) throw Error('带引号的标识符需人工核对')
  const inferred = new Set<SymbolInfo>()
  const edges = new Map<SymbolInfo, Set<SymbolInfo>>()
  const connect = (dest: SymbolInfo | null | undefined, dep?: SymbolInfo | null) => {
    if (!dest || !dep || dest === dep || !dest.local) return
    if (!edges.has(dest)) edges.set(dest, new Set())
    edges.get(dest)!.add(dep)
  }
  function lineage(node: SymbolInfo) {
    const paths = new Map<string, Identity>(),
      visited = new Set<SymbolInfo>(),
      pending = [node]
    while (pending.length) {
      const n = pending.pop()!
      if (visited.has(n)) continue
      visited.add(n)
      if (n.origin) paths.set(keyOf(n.origin, kind), n.origin)
      for (const d of edges.get(n) || []) pending.push(d)
    }
    return [...paths.values()]
  }
  function graph(root: SymbolInfo) {
    const nodes: SymbolInfo[] = [root],
      ids = new Map<SymbolInfo, number>([[root, 0]])
    const depth = [0],
      links: { source: number; target: number }[] = []
    let partial = false
    // Walk inputs once. Back edges remain visible even in recursive queries.
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      for (const dep of edges.get(node) || []) {
        if (!dep.origin && !['投影', '表达式', '集合列', 'CTE 列'].includes(dep.role)) continue
        let id = ids.get(dep)
        if (id === undefined) {
          if (nodes.length >= 100) {
            partial = true
            continue
          }
          id = nodes.length
          ids.set(dep, id)
          nodes.push(dep)
          depth.push(depth[i] + 1)
        }
        if (links.length >= 300) {
          partial = true
          break
        }
        links.push({ source: id, target: i })
      }
    }
    return {
      partial,
      links,
      nodes: nodes.map((x, i) => ({
        id: i,
        level: depth[i],
        label: x.origin ? [x.schema, x.table, x.word].filter(Boolean).join('.') : x.word,
        role: x.role,
        range: x.expr || x.refs[0],
      })),
    }
  }
  const at = new Map<number, SymbolInfo>(),
    cols = new Map<string, SymbolInfo>(),
    tables = new Map<string, SymbolInfo>()
  const mark = (t: Token, s?: SymbolInfo | null) => {
    if (s && !at.has(t.at)) {
      at.set(t.at, s)
      s.refs.push({ from: t.at, to: t.end })
    }
  }
  const fresh = (role: string, word: string, table: string, schema?: string): SymbolInfo => ({
    role,
    word,
    table,
    schema,
    refs: [],
  })
  const base = (t: Token, schema?: string) => {
    const k = JSON.stringify(tableKey(schema, t.s, kind))
    if (!tables.has(k)) tables.set(k, fresh('表', t.s, t.s, schema))
    return tables.get(k)!
  }
  const col = (b: Binding, t: Token) => {
    if (b.projection) return b.projection.get(t.key)
    const origin = { table: b.label.table, schema: b.label.schema, column: t.s }
    const k = keyOf(origin, kind)
    if (!cols.has(k)) cols.set(k, { ...fresh('字段', t.s, origin.table, origin.schema), origin })
    return cols.get(k)
  }
  const lookup = (ctx: Scope | undefined, k: string) => {
    for (let s = ctx; s; s = s.parent) {
      const b = s.bindings.get(k)
      if (b) return b
    }
  }
  const pairs = new Map<number, number>(),
    stack: number[] = []
  ts.forEach((t, i) => {
    if (t.s === '(') stack.push(i)
    if (t.s === ')') pairs.set(stack.pop()!, i)
  })
  function query(
    lo: number,
    hi: number,
    outer: Scope | undefined,
    known: Map<string, Binding>,
    level = 0,
    self?: Output,
  ): Output {
    if (level > 32) throw Error('查询嵌套超过 32 层')
    const ctes = new Map(known)
    if (ts[lo]?.key === 'with') {
      lo++
      const recursive = ts[lo]?.key === 'recursive'
      if (recursive) lo++
      do {
        const name = ts[lo++]
        if (!id(name)) throw Error('CTE 名称无效')
        const projection: Output = new Map()
        const label = { ...fresh('CTE', name.s, name.s), local: true }
        mark(name, label)
        if (ts[lo]?.s === '(') {
          const end = pairs.get(lo)!
          for (let i = lo + 1; i < end; i += 2) {
            const t = ts[i]
            if (!id(t) || projection.has(t.key)) throw Error('列名不明确')
            const col = { ...fresh('CTE 列', t.s, name.s), local: true }
            mark(t, col)
            projection.set(t.key, col)
          }
          lo = end + 1
        }
        if (ts[lo++]?.key !== 'as') throw Error('缺少 AS')
        if (kind !== 'MySQL') {
          if (ts[lo]?.key === 'not' && ts[lo + 1]?.key === 'materialized') lo++
          if (ts[lo]?.key === 'materialized') lo++
        }
        if (ts[lo]?.s !== '(') throw Error('无法分析 CTE')
        const end = pairs.get(lo)!
        if (recursive) ctes.set(name.key, { label, projection })
        const outputs = query(lo + 1, end, outer, ctes, level + 1, projection)
        if (!projection.size) for (const [key, value] of outputs) projection.set(key, value)
        else {
          if (projection.size !== outputs.size) throw Error('请明确列名并核对投影数量')
          const values = [...outputs.values()]
          let i = 0
          for (const output of projection.values()) connect(output, values[i++])
        }
        ctes.set(name.key, { label, projection })
        lo = end + 1
        if (ts[lo]?.s !== ',') break
        lo++
      } while (lo < hi)
    }
    if (ts[lo]?.key !== 'select') throw Error('仅分析 SELECT 与 CTE')
    const depth = ts[lo].depth
    const parts = [lo]
    for (let i = lo + 1; i < hi; i++)
      if (ts[i].depth === depth && ['union', 'except', 'intersect'].includes(ts[i].key)) parts.push(i)
    if (parts.length > 1) {
      const merged: Output = self || new Map()
      for (let i = 0; i < parts.length; i++) {
        let start = parts[i] + Number(i > 0)
        if (ts[start].key === 'all' || ts[start].key === 'distinct') start++
        const branch = query(start, parts[i + 1] ?? hi, outer, ctes, level + 1)
        if (!merged.size)
          for (const [key, value] of branch) {
            const output = value?.local ? value : { ...fresh('集合列', key, '集合查询'), local: true }
            if (value && !value.local) inferred.add(value)
            connect(output, value)
            merged.set(key, output)
          }
        if (branch.size !== merged.size) throw Error('集合查询请明确各列别名')
        let j = 0
        const values = [...branch.values()]
        for (const output of merged.values()) connect(output, values[j++])
      }
      return merged
    }
    const ctx: Scope = { bindings: new Map(), parent: outer },
      nested = new Map<number, number>(),
      skip = new Set<number>()
    const roots: number[] = []
    for (let i = lo + 1; i < hi; i++) {
      if (ts[i].s === '(' && ['with', 'select'].includes(ts[i + 1]?.key)) {
        nested.set(i, pairs.get(i)!)
        i = pairs.get(i)!
        continue
      }
      if (ts[i].depth === depth) roots.push(i)
    }
    const from = roots.find((i) => ts[i].key === 'from') ?? hi
    let sources = true
    for (const n of roots) {
      if (n < from) continue
      const k = ts[n].key
      if (/^(where|group|order|having|limit|offset|window|for)$/.test(k)) sources = false
      if (!sources) break
      if (k === ',' || k === 'natural' || k === 'using') throw Error('请使用显式 JOIN ON 后重构')
      if (k !== 'from' && k !== 'join') continue
      let j = n + 1
      const lateral = ts[j].key === 'lateral'
      if (lateral) j++
      let b: Binding
      if (nested.has(j)) {
        const end = nested.get(j)!
        b = {
          label: fresh('派生表', '', '派生表'),
          projection: query(j + 1, end, lateral ? ctx : undefined, ctes, level + 1),
        }
        nested.delete(j)
        for (let m = j; m <= end; m++) skip.add(m)
        j = end + 1
      } else {
        let schema: string | undefined
        if (ts[j + 1]?.s === '.') {
          schema = ts[j].s
          skip.add(j)
          j += 2
        }
        if (!id(ts[j]) || ts[j + 1]?.s === '(') throw Error('暂不重构此类表来源')
        const name = ts[j]
        b = (!schema && ctes.get(name.key)) || { label: base(name, schema) }
        skip.add(j++)
        mark(name, b.label)
      }
      if (ts[j]?.key === 'as') j++
      if (j < hi && id(ts[j])) {
        const label = { ...fresh('别名', ts[j].s, b.label.table, b.label.schema), local: true }
        mark(ts[j], label)
        b = { ...b, label }
        skip.add(j)
      }
      const key = b.label.word.toLowerCase()
      if (!key || ctx.bindings.has(key)) throw Error('请核对重复或缺失的表别名')
      ctx.bindings.set(key, b)
    }
    for (const [a, z] of nested) {
      query(a + 1, z, ctx, ctes, level + 1)
      for (let i = a; i <= z; i++) skip.add(i)
    }
    const outputs: Output = new Map()
    const project = (t: Token, s: SymbolInfo | null) => outputs.set(t.key, outputs.has(t.key) ? null : s)
    const bind = (i: number) => {
      const t = ts[i]
      if (!skip.has(i) && ts[i - 1]?.s === '.' && ts[i + 1]?.s === '.')
        throw Error('请使用表别名限定字段')
      if (
        !id(t) ||
        skip.has(i) ||
        ts[i + 1]?.s === '(' ||
        ts[i - 1]?.key === 'as' ||
        ts[i - 1]?.s === ':'
      )
        return
      if (ts[i + 1]?.s === '.') {
        mark(t, lookup(ctx, t.key)?.label)
        return
      }
      if (ts[i - 1]?.s === '.') {
        const b = lookup(ctx, ts[i - 2]?.key)
        if (b) mark(t, col(b, t))
        return
      }

      if (ctx.bindings.size === 1 && !outer) mark(t, col([...ctx.bindings.values()][0], t))
    }
    let start = lo + 1
    if (['all', 'distinct'].includes(ts[start]?.key)) start++
    for (const end of [...roots.filter((i) => i < from && ts[i].s === ','), from]) {
      const tail = ts[end - 1],
        prev = ts[end - 2]
      const explicit =
        id(tail) && end - start > 1 && (prev.key === 'as' || prev.s === ')' || id(prev) || prev.literal)
      if (explicit) skip.add(end - 1)
      for (let i = start; i < end; i++) bind(i)
      const len = end - start - (explicit ? (prev.key === 'as' ? 2 : 1) : 0)
      const direct =
        len === 1 || (len === 3 && ts[start + 1]?.s === '.') ? at.get(ts[start + len - 1].at) : undefined
      const linkInputs = (out: SymbolInfo) => {
        out.expr = { from: ts[start].at, to: ts[start + len - 1].end }
        for (let i = start; i < start + len; i++) connect(out, at.get(ts[i].at))
      }
      if (explicit) {
        const label = {
          ...fresh('投影', tail.s, direct?.table || '表达式', direct?.schema),
          local: true,
        }
        linkInputs(label)
        mark(tail, label)
        project(tail, label)
      } else if (direct && id(tail)) project(tail, direct)
      else {
        const output = { ...fresh('表达式', '表达式', '表达式'), local: true }
        linkInputs(output)
        outputs.set('#' + start, output)
      }
      start = end + 1
    }
    let outputClause = false
    for (let i = from + 1; i < hi; i++) {
      if (ts[i].depth === depth && ['order', 'group', 'having'].includes(ts[i].key)) outputClause = true
      if (
        outputClause &&
        outputs.has(ts[i].key) &&
        ts[i - 1].s !== '.' &&
        ts[i + 1]?.s !== '.' &&
        !skip.has(i)
      ) {
        mark(ts[i], outputs.get(ts[i].key))
        continue
      }
      bind(i)
    }
    return outputs
  }
  query(0, ts.length, undefined, new Map())
  const unsafe = (s: SymbolInfo) =>
    inferred.has(s) ||
    s.role === '集合列' ||
    ts.some((t) => id(t) && t.key === s.word.toLowerCase() && !at.has(t.at))
  return { at, cols, tables, lineage, unsafe, graph }
}
export function resolveSymbol(doc: string, pos: number, kind: Kind, parse: Parse) {
  const { tokens, faults } = scan(doc, kind)
  if (faults.length) throw Error('请先修复引号与括号')
  let start = 0,
    end = doc.length
  for (const t of tokens)
    if (t.s === ';') {
      if (t.at < pos) start = t.end
      else {
        end = t.at
        break
      }
    }
  const ts = tokens.filter((t) => t.at >= start && t.end <= end)
  parse(doc.slice(start, end))
  const index = indexStatement(ts, kind)
  const t = ts.find((x) => id(x) && pos >= x.at && pos <= x.end)
  const s = t && index.at.get(t.at)
  if (!s) throw Error('无法唯一确定引用，请使用未加引号的名称和明确的表别名')
  if (s.refs.length > 1000) throw Error('引用超过 1,000 处')
  return {
    ...s,
    unsafe: index.unsafe(s),
    graph: index.graph(s),
    paths: index.lineage(s),
    refs: s.refs.sort((a, b) => a.from - b.from),
    blocked: ts.map((t) => t.key),
  }
}
export function projectRefs(doc: string, kind: Kind, target: Identity, parse: Parse) {
  const { tokens, faults } = scan(doc, kind)
  if (faults.length) throw Error('未闭合的语句')
  const refs: Span[] = [],
    blocked: string[] = []
  let skipped = 0,
    lo = 0
  for (let i = 0; i <= tokens.length; i++) {
    if (i < tokens.length && tokens[i].s !== ';') continue
    const ts = tokens.slice(lo, i)
    lo = i + 1
    if (!ts.length) continue
    try {
      parse(doc.slice(ts[0].at, ts.at(-1)!.end))
      const idx = indexStatement(ts, kind)
      const hits = target.column
        ? idx.cols.get(keyOf(target, kind))
        : idx.tables.get(JSON.stringify(tableKey(target.schema, target.table, kind)))
      if (hits) {
        if (idx.unsafe(hits)) skipped++
        refs.push(...hits.refs)
        blocked.push(...ts.map((x) => x.key))
      }
    } catch {
      skipped++
    }
  }
  return { refs: refs.sort((a, b) => a.from - b.from), skipped, blocked }
}
// Normalize only recognized grammar modifiers in the parser's private copy.
// All original identifiers, expressions, comments and UTF-16 offsets are retained.
export function parserInput(sql: string, kind: Kind) {
  if (kind === 'MySQL' || !/\b(?:cross|materialized)\b/i.test(sql)) return sql
  const { tokens } = scan(sql, kind)
  let out = '',
    start = 0
  tokens.forEach((t, i) => {
    const hint =
      t.key === 'materialized' &&
      tokens[i + 1]?.s === '(' &&
      ['select', 'with', 'values'].includes(tokens[i + 2]?.key)
    const not = tokens[i - 1]?.key === 'not'
    if (hint && tokens[i - (not ? 2 : 1)]?.key === 'as') {
      if (not) {
        const prev = tokens[i - 1]
        out += sql.slice(start, prev.at) + '   '
        start = prev.end
      }
    } else if (!(kind === 'SQLite' && t.key === 'cross' && tokens[i + 1]?.key === 'join')) return
    out += sql.slice(start, t.at) + ' '.repeat(t.end - t.at)
    start = t.end
  })
  return out + sql.slice(start)
}
export function parseCompatible(
  sql: string,
  kind: Kind,
  parse: (engine: Kind, source: string) => unknown,
) {
  const source = parserInput(sql, kind)
  try {
    return parse(kind, source)
  } catch (e) {
    if (kind !== 'SQLite') throw e
    const { tokens } = scan(sql, kind)
    // PostgreSQL's grammar also implements the standard window and aggregate FILTER syntax.
    if (
      !tokens.some((t, i) => ['over', 'filter'].includes(t.key) && tokens[i + 1]?.s === '(') ||
      tokens.some((t) => ['ilike', 'lateral', 'returning', ':'].includes(t.key))
    )
      throw e
    try {
      return parse('PostgreSQL', source)
    } catch {
      throw e
    }
  }
}
