import { EditorView } from '@codemirror/view'
import { Call } from '@wailsio/runtime'
import { api } from '../src/bridge'
const wait = () => Call.ByName('main.Probe.Pause', 70)
async function until(selector: string, text = '') {
  for (let i = 0; i < 70; i++) {
    const el = document.querySelector<HTMLElement>(selector)
    if (el && el.innerText.includes(text)) return el
    await wait()
  }
  throw Error('window timeout ' + selector + ' ' + document.body.innerText.slice(0, 220))
}
async function click(selector: string) {
  const el = await until(selector)
  if (el.matches(':disabled')) throw Error('disabled ' + selector)
  el.click()
  await wait()
}
async function run() {
  const stage = await Call.ByName('main.Probe.Stage')
  if (stage === 'panes' && /Mac/.test(navigator.platform)) {
    await until('.cm-content')
    if (!(await Call.ByName('main.Probe.CheckTitleBar', 2)))
      throw Error('both macOS windows should retain controls without a separate titlebar')
  }
  if (stage === 'mixed') return (await import('./mixed')).mixed(true)
  if (stage === 'delivery') {
    await until('.cm-content', 'TPB718X')
    const pull = api.pull
    let count = 0
    let hidden = false
    document.addEventListener('visibilitychange', () => {
      hidden ||= document.hidden
    })
    api.pull = async (...args) => {
      if (++count === 2) {
        await Call.ByName('main.Probe.Step', 'secondary first 500 ' + Date.now())
        // Exceed both the sample's 30 s deadline and the old 5 s cleanup grace.
        await Call.ByName(
          'main.Probe.DelayDelivery',
          new URLSearchParams(location.search).get('queryWindow'),
        )
      }
      const b = await pull(...args)
      if (
        !b ||
        b.rows.length !== (count === 1 ? 500 : 150) ||
        b.done !== (count === 2) ||
        b.rows.some((r) => r[1] !== 'TPB718X')
      )
        throw Error('incorrect delivery')
      return b
    }
    await click('.run')
    for (let i = 0; i < 110; i++) {
      if (document.querySelector('.message.err'))
        throw Error(document.querySelector('.message.err')?.textContent || 'delivery failed')
      if (document.querySelector('.dataGrid tbody')?.textContent?.includes('TPB718X')) break
      await Call.ByName('main.Probe.Pause', 500)
    }
    await until('.gridHead', '650')
    if (count !== 2) throw Error('incorrect batch count')
    await Call.ByName('main.Probe.Step', 'secondary final 150 ' + Date.now())
    if (!hidden || document.hidden) throw Error('missing window visibility transition')
    api.pull = pull
    const editor = EditorView.findFromDOM(await until('.cm-content'))!
    const insert = "SELECT 'RESTORE412934' AS stamp"
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert },
      selection: { anchor: insert.length },
    })
    const started = Date.now()
    await click('.run')
    await until('.dataGrid tbody', 'RESTORE412934')
    await until('.run:not(:disabled)')
    await Call.ByName(
      'main.Probe.Step',
      'restored query ms=' + (Date.now() - started) + ' at ' + Date.now(),
    )
    await click('.exitWindow')
    await click('.closeWindow')
    return
  }
  if (stage === 'longevity') return (await import('./longevity')).longevity(true)
  if (stage === 'wingSave' || stage === 'wingRestore') {
    await until('.cm-content', '76231')
    if (stage === 'wingSave') {
      await click('.toggleSplit')
      await click('.rotateSplit')
    } else await until('.deck.stacked')
    if (document.querySelector('.dataGrid tbody')) throw Error('restored secondary replay')
    for (let i = 0; i < 8; i++) await wait()
    await click('.exitWindow')
    await click('.closeWindow')
    return
  }
  await until('.cm-content', '912321')
  if (document.querySelector('.dataGrid tbody')) throw Error('auto-run in secondary')
  await click('.run')
  await until('.dataGrid tbody', '912321')
  const id = new URLSearchParams(location.search).get('queryWindow')!
  await click('.consoleMode')
  await click('dialog .consoleConfirm')
  await until('.cancelTx')
  let blocked = false
  try {
    await Call.ByName('main.QueryWindows.Finish', id)
  } catch {
    blocked = true
  }
  if (!blocked) throw Error('secondary transaction lost')
  await click('.cancelTx')
  await click('dialog .consoleConfirm')
  await until('.consoleMode', '只读')
  blocked = false
  try {
    await api.disconnect('sample')
  } catch {
    blocked = true
  }
  if (!blocked) throw Error('live source lost')
  await Call.ByName('main.Probe.Step', 'secondary checks passed')
  await click('.exitWindow')
  await click('.closeWindow')
}
run().catch((e) => Call.ByName('main.Probe.Done', String(e)))
