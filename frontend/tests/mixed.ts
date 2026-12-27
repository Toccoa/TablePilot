import { Call } from '@wailsio/runtime'
import { EditorView } from '@codemirror/view'
import { api, call } from '../src/bridge'

const active = '.workspace:not([hidden]) '
const pause = (ms: number) => Call.ByName('main.Probe.Pause', ms)
const record = (text: string) => Call.ByName('main.Probe.Step', text)
async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 220; i++) {
    if (check()) return
    if (document.querySelector('.message.err'))
      throw Error(document.querySelector('.message.err')?.textContent || label)
    await pause(35)
  }
  throw Error('mixed test timeout · ' + label)
}

export async function mixed(child: boolean) {
  const side = child ? 'B' : 'A'
  const checkPriority = await Call.ByName('main.Probe.PriorityEnabled')
  const lightQuery = await Call.ByName('main.Probe.PriorityLightQuery')
  const phaseMode = await Call.ByName('main.Probe.PhaseMode')
  const dropThird = phaseMode && (await Call.ByName('main.Probe.DropThirdReply'))
  const rounds = phaseMode ? 4 : 8
  const grid = () => document.querySelector<HTMLElement>(active + '.dataGrid tbody')
  let viewReady: Promise<{ nativeAt: number; webAt: number }> | undefined
  function observeRestore() {
    if (phaseMode) {
      viewReady = Call.ByName('main.Probe.PhaseViewReady').then((nativeAt) => ({
        nativeAt: nativeAt as number,
        webAt: Date.now(),
      }))
    }
  }
  await until(() => !!document.querySelector(active + '.cm-content'), 'editor ' + side)
  const editor = EditorView.findFromDOM(document.querySelector(active + '.cm-content')!)!
  const runQuery = async (i: number) => {
    const mark = 'MIX' + side + i + 'X'
    const insert =
      'WITH RECURSIVE work(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM work WHERE n<' +
      (lightQuery ? '15000' : '350000') +
      "), tally AS (SELECT SUM(n) AS total FROM work), r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n<400) SELECT r.n, '" +
      mark +
      "' AS stamp, tally.total FROM r CROSS JOIN tally"
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert },
      selection: { anchor: insert.length },
    })
    await until(() => !!document.querySelector(active + '.run:not(:disabled)'), 'run ' + side)
    const start = performance.now()
    const sent = Date.now()
    const click = () => document.querySelector<HTMLButtonElement>(active + '.run')!.click()
    let timing
    if (phaseMode && i > 0) {
      const { measureQueryPhase } = await import('./queryPhase')
      timing = await measureQueryPhase(mark, grid, click, !!dropThird && i === 3)
    } else {
      click()
      await until(() => !!grid()?.textContent?.includes(mark), mark)
    }
    if (!document.querySelector(active + '.gridHead')?.textContent?.includes('400'))
      throw Error('wrong row count')
    const result = [
      'mixed-query',
      side,
      i,
      Math.round(performance.now() - start),
      Date.now(),
      sent,
    ].join(',')
    if (timing) {
      void Call.ByName(
        'main.Probe.MixedQueryResult',
        JSON.stringify({ side, i, ...(await viewReady), ...timing }),
        result,
      ).catch((error) => Call.ByName('main.Probe.Done', String(error)))
    } else await record(result)
  }
  if (child) {
    observeRestore()
    await Call.ByName('main.Probe.MixedReady')
    await Call.ByName('main.Probe.MixedStart')
    for (let i = 1; i <= rounds; i++) {
      await runQuery(i)
      if (checkPriority && !phaseMode && i === 2) {
        await Call.ByName('main.Probe.PriorityChildLowComplete')
        await Call.ByName('main.Probe.PriorityAwaitClear')
      }
    }
    if (phaseMode) return
    await Call.ByName('main.Probe.MixedComplete')
    document.querySelector<HTMLButtonElement>('.exitWindow')!.click()
    await until(() => !!document.querySelector('.closeWindow'), 'close secondary')
    document.querySelector<HTMLButtonElement>('.closeWindow')!.click()
    return
  }
  const token = (await Call.ByName('main.Probe.MixedCacheToken')) as string
  if (!token) throw Error('missing prepared cache')
  const total = 10000000
  try {
    if (!phaseMode) await runQuery(0)
    document.querySelector<HTMLButtonElement>('.popOut')!.click()
    await Call.ByName('main.Probe.MixedAwaitChild')
    await Call.ByName('main.Probe.MixedWindows')
    observeRestore()

    const interrupted = checkPriority ? await api.newExport('sample') : undefined
    await Call.ByName('main.Probe.MixedCPU')
    let restoredAt = 0
    if (interrupted) {
      try {
        const began = await Call.ByName('main.Probe.PriorityLower')
        const result = call<number>('ExportCached', interrupted.token, token, 'CSV', total).then(
          () => ({ canceled: false, at: Date.now() }),
          (err: unknown) => ({ canceled: String(err).includes('context canceled'), at: Date.now() }),
        )
        restoredAt = (await Call.ByName(
          'main.Probe.PriorityRestore',
          interrupted.token,
          began,
        )) as number
        const outcome = await result
        if (!outcome.canceled) throw Error('background cancellation did not stop export')
        await record('Priority cancellation settled ' + outcome.at)
        await Call.ByName('main.Probe.PriorityCheckDiscard')
      } finally {
        await api.closeTransfer(interrupted.token)
      }
    }
    const exportJob = await api.newExport('sample')
    try {
      await Call.ByName('main.Probe.MixedLaunch', exportJob.token, token, total)
      let clearedAt = 0
      for (let i = 1; i <= rounds; i++) {
        await runQuery(i)
        if (i === 1 && restoredAt)
          await record('Priority low first result after restore ms=' + (Date.now() - restoredAt))
        if (i === 2 && checkPriority && !phaseMode)
          clearedAt = (await Call.ByName('main.Probe.PriorityClear')) as number
        if (i === 3 && clearedAt)
          await record('Priority first result after clear ms=' + (Date.now() - clearedAt))
      }
      // The native coordinator verifies the last result of both windows and
      // waits for export, backup and the stressors before closing the app.
      if (phaseMode) await new Promise<never>(() => {})
      await Call.ByName('main.Probe.MixedAwaitComplete')
      for (let i = 0; i < 120; i++) {
        if ((await Call.ByName('main.Probe.WindowCount')) === 1) break
        if (i === 119) throw Error('secondary window did not close')
        await pause(50)
      }
      for (let i = 0; i < 240; i++) {
        const done = await Call.ByName('main.Probe.MixedWorkCompleted')
        if (done && (await Call.ByName('main.Probe.MixedCPUCompleted'))) break
        if (i === 239) throw Error('export, backup or CPU pressure did not finish')
        await pause(100)
      }
      await record('mixed export and backup completed')
    } finally {
      await api.closeTransfer(exportJob.token)
    }
  } finally {
    await api.cancel(token)
  }
}
