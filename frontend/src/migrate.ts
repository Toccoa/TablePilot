import type { Kind, Column } from './data'
import type { Attr } from './Relations'
export type Version = { id: string; name: string; at: number; count: number }
export type Shape = {
  parents?: string[]
  partial?: boolean
  name: string
  view: boolean
  columns: Column[]
  attrs: Attr[]
  body: string
}
export type Step = {
  request?: import('./Design').DesignRequest
  owner?: string
  undo?: string
  object: string
  change: string
  sql: string
  before: string
  after: string
}
const simple =
  /^(?:(?:smallint|tinyint|integer|int|bigint|float|double|double precision|real|text|boolean|date|datetime|timestamp(?: without time zone)?|blob|bytea|time|uuid|jsonb?)|(?:var)?char(?:acter varying)?\(\d{1,5}\)|(?:decimal|numeric)\(\d{1,2},\s*\d{1,2}\))$/i
export function migration(kind: Kind, schema: string, a: Shape[], b: Shape[]) {
  const quote = kind === 'MySQL' ? String.fromCharCode(96) : '"'
  const q = (s: string) => quote + s.replaceAll(quote, quote + quote) + quote
  const valid = (v: string) => !!v && !/[\x00-\x1f\\\u2028\u2029]/.test(v)
  const name = (s: string) => q(schema) + '.' + q(s)
  const out: Step[] = []
  let owner = ''
  function executable(action: string, cols: Column[]) {
    const fields = cols.map((c) => ({
      name: c.name,
      type: c.type
        .toUpperCase()
        .replace(/^INT$/, kind === 'SQLite' ? 'INT' : 'INTEGER')
        .replace(/^CHARACTER VARYING/, 'VARCHAR')
        .replace(/^TIMESTAMP WITHOUT TIME ZONE$/, 'TIMESTAMP'),
      nullable: c.nullable,
      primary: c.primary,
      default: null,
    }))
    if (
      fields.every((f) =>
        /^(INT|INTEGER|BIGINT|TEXT|REAL|BOOLEAN|DATE|TIMESTAMP|VARCHAR\(\d+\)|DECIMAL\(\d+,\d+\))$/.test(
          f.type,
        ),
      )
    )
      out[out.length - 1].request = { schema, table: owner, action, fields, column: '', name: '' }
  }
  function step(object: string, change: string, before = '', after = '', sql = '') {
    out.push({ owner, object, change, before, after, sql })
  }
  const prior = new Map(a.map((t) => [t.name, t]))
  for (const t of b) {
    owner = t.name
    const prev = prior.get(t.name)
    prior.delete(t.name)
    const safe = valid(schema) && valid(t.name)
    const attr = new Map(t.attrs.map((x) => [x.kind + '\0' + x.name, x]))
    const colSQL = (c: Column) => {
      const info = attr.get('column\0' + c.name)
      if (
        !safe ||
        !valid(c.name) ||
        !info ||
        !simple.test(c.type) ||
        c.comment ||
        /DEFAULT|IDENTITY|GENERATED|AUTO_INCREMENT|ON UPDATE/i.test(info.detail)
      )
        return ''
      return q(c.name) + ' ' + c.type + (c.nullable ? '' : ' NOT NULL')
    }
    if (!prev) {
      if (t.view) {
        step(t.name, '新增视图', '', t.body)
        continue
      }
      const fields = t.columns.map(colSQL),
        pk = t.columns.filter((c) => c.primary)
      const ok =
        !!fields.length &&
        fields.every(Boolean) &&
        pk.length <= 1 &&
        t.attrs.filter((x) => x.kind === 'index' && x.protected).length <= 1 &&
        !t.attrs.some(
          (x) =>
            x.kind === 'foreign' ||
            (x.kind === 'index' &&
              x.protected &&
              !(
                pk.length === 1 &&
                ((kind === 'SQLite' &&
                  x.name.startsWith('sqlite_autoindex_') &&
                  x.detail === 'UNIQUE ' + pk[0].name &&
                  pk[0].type.toUpperCase() !== 'INTEGER') ||
                  (kind === 'MySQL' && x.name === 'PRIMARY') ||
                  (kind === 'PostgreSQL' && /^CREATE UNIQUE INDEX/i.test(x.detail)))
              )),
        )
      if (pk.length === 1) fields.push('PRIMARY KEY (' + q(pk[0].name) + ')')
      step(
        t.name,
        '新增表',
        '',
        t.attrs.map((x) => x.detail).join('\n'),
        ok ? 'CREATE TABLE ' + name(t.name) + ' (\n  ' + fields.join(',\n  ') + '\n);' : '',
      )
      if (ok && !t.partial) executable('create', t.columns)
      if (ok) out[out.length - 1].undo = 'DROP TABLE ' + name(t.name) + ';'
      for (const x of t.attrs)
        if (x.kind === 'index' && !x.protected) step(t.name + '.' + x.name, '新增索引', '', x.detail)
      continue
    }
    if (prev.view !== t.view) {
      step(t.name, '对象类型变化', prev.view ? '视图' : '表', t.view ? '视图' : '表')
      continue
    }
    if (t.view) {
      if (t.body !== prev.body || JSON.stringify(t.columns) !== JSON.stringify(prev.columns))
        step(t.name, '修改视图', prev.body, t.body)
      continue
    }
    const old = new Map(prev.attrs.map((x) => [x.kind + '\0' + x.name, x]))
    const priorCols = new Map(prev.columns.map((c) => [c.name, c]))
    const cols = new Map(t.columns.map((c) => [c.name, c]))
    const label = { index: '索引', foreign: '外键', column: '字段' }
    for (const [k, x] of attr) {
      const was = old.get(k)
      old.delete(k)
      const c = x.kind === 'column' ? cols.get(x.name) : undefined
      if (
        was &&
        x.detail === was.detail &&
        (!c || JSON.stringify(c) === JSON.stringify(priorCols.get(c.name)))
      )
        continue
      const add = !was && c && c.nullable && !c.primary && colSQL(c)
      step(
        t.name + '.' + x.name,
        (was ? '修改' : '新增') + label[x.kind],
        was?.detail || '',
        x.detail,
        add ? 'ALTER TABLE ' + name(t.name) + ' ADD COLUMN ' + add + ';' : '',
      )
      if (add && c && !t.partial && !prev.partial) executable('add', [c])
      if (add && c)
        out[out.length - 1].undo = 'ALTER TABLE ' + name(t.name) + ' DROP COLUMN ' + q(c.name) + ';'
    }
    for (const x of old.values()) step(t.name + '.' + x.name, '移除' + label[x.kind], x.detail)
  }
  for (const t of prior.values()) {
    owner = t.name
    step(t.name, t.view ? '移除视图' : '移除表', t.body || t.attrs.map((x) => x.detail).join('\n'))
  }
  return ordered(out, a, b)
}
// Never copy untrusted definitions, comments or labels into executable SQL.
export function scriptFor(steps: Step[], kind: Kind, schema: string, from: string, to: string) {
  const clean = (s: string) => s.replace(/[^\p{L}\p{N}_. -]/gu, '_')
  return [
    '-- TablePilot · ' + kind + ' · ' + clean(schema),
    '-- 基线结构 · ' + clean(from),
    '-- 期望结构 · ' + clean(to),
    '-- 仅供复核。请先备份并核对完整约束和依赖。',
    kind === 'MySQL' ? '-- MySQL DDL 会隐式提交。' : '-- 请在隔离环境验证后再执行。',
    '',
    ...steps.map((s) => s.sql || '-- 手动复核 · ' + s.change + ' · ' + clean(s.object)),
  ].join('\n')
}

function dependencyOrder(shapes: Shape[]) {
  const by = new Map(shapes.map((t) => [t.name, t]))
  const children = new Map<string, string[]>(),
    pending = new Map<string, number>(),
    ready: string[] = []
  for (const t of shapes) {
    const parents = new Set(t.parents || [])
    // SQLite and old snapshots may lack explicit view edges.
    if (t.view)
      for (const m of t.body.matchAll(/\b(?:from|join)\s+(?:["\x60\w]+\.)?["\x60]?([\p{L}\p{N}_]+)/giu))
        parents.add(m[1])
    if (!t.parents)
      for (const a of t.attrs)
        if (a.kind === 'foreign') {
          const p = a.detail.match(/(?:→|REFERENCES)\s+(?:["\x60\w]+\.)?["\x60]?([\p{L}\p{N}_]+)/iu)?.[1]
          if (p) parents.add(p)
        }
    let n = 0
    for (const p of parents)
      if (by.has(p) && p !== t.name) {
        const list = children.get(p) || []
        list.push(t.name)
        children.set(p, list)
        n++
      }
    pending.set(t.name, n)
    if (!n) ready.push(t.name)
  }
  const order = new Map<string, number>()
  for (const p of ready) {
    order.set(p, order.size)
    for (const child of children.get(p) || []) {
      const n = pending.get(child)! - 1
      pending.set(child, n)
      if (!n) ready.push(child)
    }
  }
  return order
}
function ordered(steps: Step[], a: Shape[], b: Shape[]) {
  const forward = dependencyOrder(b),
    reverse = dependencyOrder(a)
  const rank = (s: Step) =>
    s.change.startsWith('移除')
      ? 20000 - (reverse.get(s.owner!) ?? -1)
      : (forward.get(s.owner!) ?? 10000)
  for (const s of steps) {
    const order = s.change.startsWith('移除') ? reverse : forward
    if (!order.has(s.owner!)) {
      delete s.request
      s.sql = ''
      s.undo = ''
      s.change += ' · 依赖环或受环影响'
    }
  }
  return steps.sort((x, y) => rank(x) - rank(y))
}
export function undoFor(steps: Step[], kind: Kind, schema: string, from: string, to: string) {
  const undo = [...steps].reverse().map((s) => ({
    ...s,
    change: '还原 · ' + s.change,
    sql: s.undo ? '-- 高风险 · 先备份数据并核对依赖\n-- ' + s.undo : '',
  }))
  return '-- 回滚草稿 · 仅针对已实施的正向变更，不能恢复数据\n' + scriptFor(undo, kind, schema, to, from)
}
