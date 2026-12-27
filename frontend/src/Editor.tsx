import {
  autocompletion,
  acceptCompletion,
  startCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete'
import { search, searchKeymap, openSearchPanel, selectSelectionMatches } from '@codemirror/search'
import { drawSelection, rectangularSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { MySQL, PostgreSQL, SQLite, sql, keywordCompletionSource } from '@codemirror/lang-sql'
import {
  foldGutter,
  foldKeymap,
  bracketMatching,
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  MatchDecorator,
  ViewPlugin,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import React, { useEffect, useRef } from 'react'
import { api } from './bridge'
import { diagnosticCount, linter, nextDiagnostic, openLintPanel, setDiagnostics } from '@codemirror/lint'
import { hoverTooltip } from '@codemirror/view'
import { preference, settingsEvent } from './Preferences'
import { diagnostics, syntax } from './dialect'
import { lineage, errorSpan, scan } from './sqlSense'
import { suggestions, metadata } from './complete'
import type { Kind, DBObject } from './data'
const aliases = new MatchDecorator({
  regexp: /\b[a-zA-Z_]\w*(?=\.)/g,
  decoration: Decoration.mark({ class: 'alias' }),
})
const aliasPlugin = ViewPlugin.fromClass(
  class {
    decorations: import('@codemirror/view').DecorationSet
    constructor(v: EditorView) {
      this.decorations = aliases.createDeco(v)
    }
    update(u: import('@codemirror/view').ViewUpdate) {
      this.decorations = aliases.updateDeco(u, this.decorations)
    }
  },
  { decorations: (p) => p.decorations },
)
const style = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--keyword)', fontWeight: '600' },
  { tag: [tags.number, tags.bool], color: 'var(--number)' },
  { tag: [tags.string, tags.regexp], color: 'var(--string)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--muted)' },
  { tag: [tags.name, tags.variableName], color: 'var(--code)' },
  { tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic' },
])
class RunMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement('span')
    el.className = 'run-marker'
    el.title = '运行查询'
    return el
  }
}
const runMarker = new RunMarker()
type Props = {
  text: string
  objects: DBObject[]
  source: string
  kind: Kind
  onText: (s: string) => void
  refs?: (definition: boolean) => void
  trace?: (s: string) => void
  explain?: () => void
  run: () => void
  script: () => void
  snippets: () => void
  pretty: () => void
  pos: (line: number, col: number) => void
  view: React.MutableRefObject<EditorView | null>
}
export function locate(v: EditorView, doc: string, text: string, anchor: number, msg: string) {
  if (doc !== v.state.doc.toString()) return
  const span = errorSpan(doc, text, anchor, msg)
  if (!span) return
  v.dispatch({
    ...setDiagnostics(v.state, [{ ...span, severity: 'error', message: msg, source: '数据库' }]),
    selection: { anchor: span.from },
    scrollIntoView: true,
  })
  v.focus()
}
export function Editor(props: Props) {
  const language = useRef(new Compartment())
  const dialect = () =>
    sql({
      dialect: { MySQL, PostgreSQL, SQLite }[props.kind],
      upperCaseKeywords: true,
    })
  useEffect(() => {
    props.view.current?.dispatch({ effects: language.current.reconfigure(dialect()) })
  }, [props.kind])
  const [count, setCount] = React.useState(0)
  const mount = useRef<HTMLDivElement>(null),
    latest = useRef(props)
  latest.current = props
  useEffect(() => {
    const custom = new Compartment()
    const settings = () => {
      const p = preference()
      const origin = async (v: EditorView, pos: number) => {
        const current = latest.current
        const text = v.state.doc.toString()
        const { symbol } = await syntax(text, current.kind, pos)
        if (v.state.doc.toString() !== text) return
        const range = symbol?.refs.find((x) => x.from <= pos && pos <= x.to)
        if (symbol?.local && range && symbol.paths.length)
          return {
            ...range,
            paths: symbol.paths.map((p) => [p.schema, p.table, p.column].filter(Boolean).join('.')),
            label: symbol.word,
            type: '表达式依赖',
          }
        return lineage(text, pos, current.kind, current.objects, (o) =>
          metadata(o, (x) => api.columns(current.source, x)),
        )
      }
      const label = (r: NonNullable<Awaited<ReturnType<typeof origin>>>) =>
        (r.paths.length > 1 ? '可能来源 · ' : '字段来源 · ') + r.paths.join('  /  ') + '   ' + r.type
      return [
        EditorState.tabSize.of(p.tab),
        EditorView.theme({
          '.cm-scroller': {
            fontSize: p.size + 'px !important',
            fontFamily: p.font + ', monospace !important',
          },
        }),
        p.wrap ? EditorView.lineWrapping : [],
        p.lint
          ? linter((v) => diagnostics(v.state.doc.toString(), latest.current.kind), { delay: 360 })
          : [],
        p.hover
          ? hoverTooltip(
              async (v, pos) => {
                const r = await origin(v, pos)
                if (!r) return null
                return {
                  pos: r.from,
                  end: r.to,
                  above: true,
                  create: () => {
                    const dom = document.createElement('div')
                    dom.className = 'traceHint'
                    dom.textContent = label(r)
                    return { dom }
                  },
                }
              },
              { hoverTime: 520 },
            )
          : [],
        Prec.highest(
          keymap.of([
            {
              key: p.run,
              run: (v) => {
                if (!v.composing) latest.current.run()
                return true
              },
            },
            {
              key: p.plan,
              run: (v) => {
                if (!v.composing) latest.current.explain?.()
                return true
              },
            },
            { key: p.issues, run: (v) => nextDiagnostic(v) || openLintPanel(v) },
            {
              key: p.trace,
              run: (v) => {
                const doc = v.state.doc
                void origin(v, v.state.selection.main.head).then((r) => {
                  if (v.state.doc === doc)
                    latest.current.trace?.(r ? label(r) : '请将光标放在可识别的字段名上')
                })
                return true
              },
            },
            { key: 'Mod-Alt-m', run: openLintPanel },
          ]),
        ),
      ]
    }
    const view = new EditorView({
      parent: mount.current!,
      state: EditorState.create({
        doc: props.text,
        extensions: [
          custom.of(settings()),
          EditorState.allowMultipleSelections.of(true),
          drawSelection(),
          rectangularSelection(),
          EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
          EditorState.phrases.of({
            'No diagnostics': '未发现常见问题',
            Diagnostics: '诊断',
            'Diagnostics panel': '诊断列表',
            Find: '查找',
            Replace: '替换',
            next: '下一处',
            previous: '上一处',
            all: '全选',
            'match case': '区分大小写',
            regexp: '正则',
            'by word': '全词',
            replace: '替换',
            'replace all': '全部替换',
            close: '关闭',
            'Go to line': '跳转至行',
            go: '跳转',
          }),
          search({ top: true }),
          gutter({
            class: 'cm-exec',
            lineMarker: (v, l) => (l.from === 0 ? runMarker : null),
            domEventHandlers: {
              click: () => {
                latest.current.run()
                return true
              },
            },
          }),
          aliasPlugin,
          lineNumbers(),
          foldGutter({
            markerDOM: (open) => {
              const span = document.createElement('span')
              span.textContent = open ? '⌄' : '›'
              span.title = open ? '折叠代码' : '展开代码'
              return span
            },
          }),
          keymap.of(foldKeymap),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          bracketMatching(),
          closeBrackets(),
          language.current.of(dialect()),
          autocompletion({
            activateOnTypingDelay: 140,
            maxRenderedOptions: 60,
            override: [
              keywordCompletionSource({ MySQL, PostgreSQL, SQLite }[props.kind], true),
              async (ctx) => {
                const p = latest.current
                const result = await suggestions(
                  ctx.state.doc.toString(),
                  ctx.pos,
                  ctx.explicit,
                  p.kind,
                  p.objects,
                  (o) => api.columns(p.source, o),
                )
                return ctx.aborted || latest.current.objects !== p.objects ? null : result
              },
            ],
          }),
          syntaxHighlighting(style),
          Prec.highest(
            keymap.of([
              ...['F2', 'Shift-F12', 'Alt-F12'].map((key) => ({
                key,
                run: () => {
                  latest.current.refs?.(key === 'Alt-F12')
                  return true
                },
              })),
              {
                key: 'Alt-Shift-s',
                run: (v) => {
                  if (v.composing || v.state.selection.ranges.length > 1) return false
                  const doc = v.state.doc.toString(),
                    pos = v.state.selection.main.head
                  if (doc.length > 262144) return false
                  const { tokens, faults } = scan(doc, latest.current.kind)
                  if (faults.length) return false
                  let from = 0,
                    to = doc.length
                  for (const t of tokens)
                    if (t.s === ';' && !t.literal && t.depth === 0) {
                      if (t.at < pos) from = t.end
                      else {
                        to = t.at
                        break
                      }
                    }
                  const frag = doc.slice(from, to)
                  if (!frag.trim()) return false
                  v.dispatch({
                    selection: {
                      anchor: from + frag.length - frag.trimStart().length,
                      head: from + frag.trimEnd().length,
                    },
                    scrollIntoView: true,
                  })
                  return true
                },
              },
              ...searchKeymap,
              { key: 'Mod-Alt-f', run: openSearchPanel },
              { key: 'Mod-Shift-l', run: selectSelectionMatches },
              {
                key: 'Ctrl-Space',
                run: startCompletion,
              },
              {
                key: 'Mod-Shift-f',
                run: (v) => {
                  if (!v.composing) latest.current.pretty()
                  return true
                },
              },
              {
                key: 'Mod-Shift-j',
                run: (v) => {
                  if (!v.composing) latest.current.snippets()
                  return true
                },
              },
              { key: 'Alt-/', run: startCompletion },
              { key: 'Tab', run: acceptCompletion },
              {
                key: 'Mod-Shift-Enter',
                run: (v) => {
                  if (!v.composing) latest.current.script()
                  return true
                },
              },
            ]),
          ),
          keymap.of([
            ...completionKeymap,
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          EditorView.contentAttributes.of({ 'aria-label': 'SQL 编辑器', spellcheck: 'false' }),
          EditorView.updateListener.of((u) => {
            if (diagnosticCount(u.startState) !== diagnosticCount(u.state))
              setCount(diagnosticCount(u.state))
            if (u.docChanged) latest.current.onText(u.state.doc.toString())
            if (u.selectionSet || u.docChanged) {
              const p = u.state.selection.main.head,
                l = u.state.doc.lineAt(p)
              latest.current.pos(l.number, p - l.from + 1)
            }
          }),
        ],
      }),
    })
    function change(e: Event) {
      if (e instanceof StorageEvent && !e.key?.endsWith('.editor')) return
      view.dispatch({ effects: custom.reconfigure(settings()) })
      if (!preference().lint) view.dispatch(setDiagnostics(view.state, []))
    }
    window.addEventListener(settingsEvent, change)
    window.addEventListener('storage', change)
    props.view.current = view
    return () => {
      window.removeEventListener(settingsEvent, change)
      window.removeEventListener('storage', change)
      props.view.current = null
      view.destroy()
    }
  }, [])
  return (
    <>
      <div ref={mount} className="editor" />
      {count > 0 && (
        <button
          title="打开诊断列表 · ⌘ / Ctrl + Alt + M"
          className="sqlProblems"
          onClick={() => {
            if (props.view.current) openLintPanel(props.view.current)
          }}
        >
          {count} 处提示
        </button>
      )}
    </>
  )
}
