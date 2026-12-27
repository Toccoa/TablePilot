import { Call } from '@wailsio/runtime'
import { EditorView } from '@codemirror/view'
import { api, call } from '../src/bridge'
type Health = {
  Now: { Open: number; Busy: number; Waits: number; Heap: number; Routines: number }
  Running: unknown[]
  Recent: unknown[]
}
const wait = (ms: number) => Call.ByName('main.Probe.Pause', ms)
async function ready(selector: string, text = '') {
  for (let i = 0; i < 150; i++) {
    const el = document.querySelector<HTMLElement>(selector)
    if (el && el.innerText.includes(text)) return el
    await wait(60)
  }
  throw Error(
    'desktop timeout ' +
      selector +
      ' ' +
      text +
      ' ' +
      document.querySelector('.message.err')?.textContent,
  )
}
export async function longevity(child: boolean) {
  // Capture delayed bridge calls even when polling the DOM never completes.
  // Only synthetic window/round numbers and timestamps leave the view.
  let n = 0
  let batch = 0
  const start = api.start,
    next = api.next,
    pull = api.pull
  async function observe<T>(phase: string, action: () => Promise<T>): Promise<T> {
    const before = Date.now()
    let failed = true
    try {
      const result = await action()
      failed = false
      return result
    } finally {
      const after = Date.now()
      if (failed || after - before >= 1000)
        await Call.ByName(
          'main.Probe.Step',
          ['bridge', child ? 'B' : 'A', n, phase, before, after, failed ? 'error' : 'slow'].join(','),
        )
    }
  }
  api.start = (...args) => observe('start', () => start(...args))
  api.next = (token) => observe('next-' + ++batch, () => next(token))
  api.pull = (...args) => observe('pull-' + ++batch, () => pull(...args))
  const active = '.workspace:not([hidden]) '
  const editor = EditorView.findFromDOM(await ready(active + '.cm-content'))!
  const until = (await Call.ByName('main.Probe.Deadline')) as number
  if (!child) {
    const button = await ready('.popOut')
    button.click()
    for (let i = 0; i < 150; i++) {
      if ((await Call.ByName('main.Probe.WindowCount')) === 2) break
      await wait(60)
    }
    if ((await Call.ByName('main.Probe.WindowCount')) !== 2) throw Error('missing second window')
  }
  do {
    batch = 0
    const marker = 'TP' + (child ? 'B' : 'A') + ++n + 'X'
    const text =
      "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<400) SELECT n,'" +
      marker +
      "' stamp,'产品-'||(n%23) product,n*0.5 amount FROM s"
    const now = performance.now()
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: text },
      selection: { anchor: text.length },
    })
    if (editor.state.doc.toString() !== text) throw Error('editor failed')
    const run = await ready(active + '.run:not(:disabled)')
    run.click()
    await ready(active + '.dataGrid tbody', marker)
    await ready(active + '.gridHead', '400')
    const ms = Math.round(performance.now() - now)
    if (!document.querySelector(active + '.virtualRows')) {
      ;(await ready(active + '.pager .dropdown>button')).click()
      ;(await ready(active + '.pager .popover button:last-child')).click()
      await ready(active + '.virtualRows')
    }
    const scroller = await ready(active + '.gridScroll')
    scroller.scrollTop = scroller.scrollHeight
    scroller.dispatchEvent(new Event('scroll'))
    await ready(active + 'tr[data-index="399"]', marker)
    scroller.scrollTop = 0
    scroller.dispatchEvent(new Event('scroll'))
    await ready(active + 'tr[data-index="0"]', marker)
    const count = document.querySelectorAll(active + 'tr[data-index]').length
    if (count > 150) throw Error('virtual table did not release rows')
    if (!child && n % 25 === 1) {
      const tokens = await Promise.all(
        [0, 1, 2, 3].map((i) =>
          api.start(
            'sample',
            'stress-' + i,
            'WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<30000) SELECT sum(n) FROM s',
            false,
          ),
        ),
      )
      try {
        const peak = await call<Health>('Performance')
        await Promise.all(
          tokens.map(async (tok) => {
            let result = false
            for (;;) {
              const b = await api.next(tok)
              if (b.rows?.[0]?.[0] === 450015000) result = true
              if (b.done) break
            }
            if (!result) throw Error('pooled checksum')
          }),
        )
        await Call.ByName(
          'main.Probe.Step',
          ['pool', Date.now(), peak.Now.Open, peak.Now.Busy, peak.Now.Waits].join(','),
        )
      } finally {
        await Promise.all(tokens.map((t) => api.cancel(t)))
      }
    }
    const p = await call<Health>('Performance')
    const a = p.Now
    if (a.Open > 8 || a.Busy > a.Open || p.Recent.length > 64) throw Error('resource bounds')
    await Call.ByName(
      'main.Probe.Step',
      [
        'soak',
        Date.now(),
        child ? 'B' : 'A',
        n,
        ms,
        count,
        document.getElementsByTagName('*').length,
        a.Heap,
        a.Routines,
        a.Open,
        a.Busy,
        a.Waits,
        p.Running.length,
      ].join(','),
    )
    if (!child && n % 5 === 1) await Call.ByName('main.Probe.WebMemory')
    await wait(900)
  } while (Date.now() < until)
  if (child) {
    ;(await ready('.exitWindow')).click()
    ;(await ready('.closeWindow')).click()
  } else {
    for (let i = 0; i < 200; i++) {
      if ((await Call.ByName('main.Probe.WindowCount')) === 1) {
        const v = await call<Health>('Performance')
        if (v.Now.Busy === 0 && v.Running.length === 0 && v.Now.Open <= 2) {
          await Call.ByName(
            'main.Probe.Step',
            'settled,' + v.Now.Open + ',' + v.Now.Busy + ',' + v.Running.length,
          )
          return
        }
      }
      await wait(100)
    }
    throw Error('windows or connections did not settle')
  }
}
