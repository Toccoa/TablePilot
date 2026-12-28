import { api } from '../src/bridge'
import { startCompletion, closeCompletion } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { Call } from '@wailsio/runtime'
const find = (s: string) => document.querySelector<HTMLElement>(s)
const active = '.workspace:not([hidden]) '
const pause = (ms: number) => Call.ByName('main.Probe.Pause', ms)
async function until(s: string, contains = '') {
  for (let i = 0; i < 120; i++) {
    if (i === 12) await Call.ByName('main.Probe.Step', 'waiting ' + s + ' ' + contains)
    const el = find(s)
    if (el && el.innerText.includes(contains)) return el
    await pause(50)
  }
  throw Error(
    'Timeout waiting for ' +
      s +
      ' ' +
      contains +
      ' ' +
      (find('dialog .failure')?.innerText ||
        find('.toast')?.innerText ||
        document.body.innerText.slice(0, 360)),
  )
}
function input(el: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
async function checkEditing(product: number) {
  const locate = (suffix: string) => active + suffix
  const grid = locate('.dataGrid tbody')
  async function click(selector: string) {
    await Call.ByName('main.Probe.Step', selector)
    const el = await until(selector)
    if (el.matches(':disabled')) throw Error('disabled ' + selector)
    el.click()
    await pause(40)
  }
  async function enter(col: number, text: string) {
    const cell = await until(locate('.writeGrid tbody tr:first-child td:nth-child(' + (col + 2) + ')'))
    cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = (await until(
      locate('textarea.inEdit, ' + active + '.inEdit textarea'),
    )) as HTMLTextAreaElement
    input.value = text
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await pause(50)
  }
  await click(locate('.editStart'))
  await until(locate('.writeGrid'))
  await enter(product, "临时 'quoted'")
  await click(locate('.reviewBtn'))
  await until('dialog .sqlList', 'UPDATE')
  await until('dialog .params', 'quoted')
  for (const selector of ['dialog .applyBtn', 'dialog .sqlList']) {
    const rect = find(selector)!.getBoundingClientRect()
    if (!rect.height || rect.bottom > innerHeight || rect.top < 0)
      throw Error('review overflow ' + selector)
  }
  await click('dialog .applyBtn')
  await until(locate('.txCommit'))
  await until(grid, 'quoted')
  await click(locate('.inspectTx'))
  await until('dialog .sqlList', 'UPDATE')
  if (find('dialog .applyBtn')) throw Error('history dialog must be read only')
  await click('dialog footer button')
  await click('.tab.current .icon')
  if (!find(locate('.txCommit'))) throw Error('transaction tab closed without decision')
  await click(locate('.editTitle .danger'))
  await click('dialog .confirmDiscard')
  await until(locate('.editStart:not(:disabled)'))
  await until(locate('.gridHead .muted'), '行')
  await pause(100)
  if (find(grid)?.innerText.includes('quoted')) throw Error('rollback was ineffective')
  await click(locate('.editStart'))
  await click(locate('.addRow'))
  const newValues =
    product === 2
      ? ['123', '1', '新订单', '39.00', '已支付', '2026-12-23 09:00:00']
      : ['123', '新订单', '39.00']
  for (const [i, text] of newValues.entries()) {
    const input = find(locate('.inEdit textarea')) as HTMLTextAreaElement | null
    if (input && i === 0) {
      input.value = text
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await pause(40)
    } else await enter(i, text)
  }
  await click(locate('.reviewBtn'))
  await until('dialog .sqlList', 'INSERT')
  await click('dialog .applyBtn')
  await until(locate('.txCommit'))
  await until(grid, '新订单')
  await click(locate('.txCommit'))
  await until('dialog .sqlList', 'INSERT')
  await click('dialog .applyBtn')
  await until(grid, '新订单')
  await until(locate('.editStart:not(:disabled)'))
  await click(locate('.editStart'))
  await until(locate('.writeGrid'), '新订单')
  await click(locate('.writeGrid tbody tr:first-child td:nth-child(2)'))
  await click(locate('.removeRow'))
  await click(locate('.editTitle .segments button:nth-child(2)'))
  await click(locate('.reviewBtn'))
  await until('dialog .sqlList', 'DELETE')
  if (!find('dialog .applyBtn:disabled')) throw Error('delete gate missing')
  await click('dialog .reviewBody input[type=checkbox]')
  await click('dialog .applyBtn')
  await until(locate('.editStart:not(:disabled)'))
  await until(grid, product === 2 ? '108515' : '9007199254740993')
  if (find(grid)?.innerText.includes('新订单')) throw Error('delete was ineffective')
}

async function check() {
  const stage = await Call.ByName('main.Probe.Stage')
  if (stage === 'mixed') return (await import('./mixed')).mixed(false)
  const grid = active + '.dataGrid tbody'
  if (stage === 'blank' || stage === 'welcome') {
    if (/Mac/.test(navigator.platform) && !(await Call.ByName('main.Probe.CheckTitleBar', 1)))
      throw Error('expected transparent macOS titlebar with native window buttons')
    if (stage === 'blank') {
      await until('.scrollTree .empty', '暂无连接')
      if ((await api.profiles()).length || find('.tab') || find('.welcome .outline'))
        throw Error('fresh workspace contains sample data or misplaced actions')
    } else {
      await until(grid, '108642')
      await click('.tab.current .icon')
      const actions = await until('.welcomeActions', '新建查询')
      const [query, connection] = Array.from(actions.querySelectorAll('button'))
      const a = query.getBoundingClientRect(),
        b = connection.getBoundingClientRect()
      if (a.width !== b.width || a.height !== b.height || a.top !== b.top || a.height !== 38)
        throw Error('empty workspace actions are misaligned')
      await Call.ByName('main.Probe.Snapshot', 41)
      await click('.welcome .primary')
      await until(active + '.cm-content')
      await click('.tab.current .icon')
    }
    await until('.welcomeActions', '新建连接')
    if (stage === 'blank') await Call.ByName('main.Probe.Snapshot', 40)
    await click('.welcomeActions button:last-child')
    await until('dialog[open]', 'SQLite')
    return
  }
  if (stage === 'wingSave' || stage === 'wingRestore') {
    if (stage === 'wingSave') {
      await until(grid, '108642')
      await click('.preferences')
      await click('dialog .rememberDesk')
      await click('dialog header .icon')
      await click('.toggleSplit')
      const ed = EditorView.findFromDOM(await until('.pane.focused .cm-content'))!
      ed.dispatch({ changes: { from: 0, to: ed.state.doc.length, insert: 'SELECT 76231' } })
      await pause(480)
      await click('.popOut')
    } else {
      await until('.deck.split .pane.focused .cm-content', '76231')
      if (find(grid)) throw Error('unexpected replay')
    }
    let seen = false
    for (let i = 0; i < 110; i++) {
      const n = await Call.ByName('main.Probe.WindowCount')
      if (n === 2) seen = true
      if (n === 1 && seen) return
      await pause(75)
    }
    throw Error(
      'child recovery timeout ' +
        Object.keys(localStorage)
          .filter((k) => k.includes('smoke'))
          .join(','),
    )
  }
  if (stage === 'recover') {
    await until(active + '.cm-content', '456789')
    await pause(300)
    if (find(grid)) throw Error('restored SQL replayed')
    await click('.modeNav button:nth-child(3)')
    await until('.history', 'SELECT')
    await click('.preferences')
    await click('dialog .rememberDesk')
    if (localStorage.getItem('tablepilot.smoke.desk.recovery')) throw Error('snapshot retained')
    return
  }
  await until(grid, '108642')
  if (stage === 'delivery') {
    const editor = EditorView.findFromDOM(await until(active + '.cm-content'))!
    const set = (insert: string) =>
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert },
        selection: { anchor: insert.length },
      })
    set(
      "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<650) SELECT n,'TPB718X' stamp,'产品-'||(n%23) product,n*0.5 amount FROM s",
    )
    await pause(200)
    await click('.popOut')
    for (let i = 0; i < 60; i++) {
      if ((await Call.ByName('main.Probe.WindowCount')) === 2) break
      await pause(100)
    }
    for (let i = 0; i < 3; i++) await pause(1000)
    if ((await Call.ByName('main.Probe.WindowCount')) !== 2) throw Error('missing child')
    set("SELECT 'TPA721X' AS stamp")
    await pause(150)
    await click(active + '.run')
    await until(grid, 'TPA721X')
    await Call.ByName('main.Probe.Step', 'primary ok ' + Date.now())
    for (let i = 0; i < 110; i++) {
      if ((await Call.ByName('main.Probe.WindowCount')) === 1) {
        await until(grid, 'TPA721X')
        const pull = api.pull
        let batches = 0
        let restoredAt = 0
        try {
          api.pull = async (...args) => {
            if (++batches === 2) {
              restoredAt = (await Call.ByName('main.Probe.BackgroundApplication')) as number
            }
            return pull(...args)
          }
          set(
            "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r WHERE n<650) SELECT n,'APPBACKGROUND7021' AS stamp FROM r",
          )
          await click(active + '.run')
          for (
            let tries = 0;
            tries < 80 && !find(grid)?.textContent?.includes('APPBACKGROUND7021');
            tries++
          ) {
            await pause(150)
          }
          await until(grid, 'APPBACKGROUND7021')
          await until(active + '.gridHead', '650')
          if (batches !== 2 || !restoredAt)
            throw Error('application background delivery was not observed')
          await Call.ByName(
            'main.Probe.Step',
            'application restored result ms=' + (Date.now() - restoredAt),
          )
        } finally {
          api.pull = pull
        }
        return
      }
      await pause(500)
    }
    throw Error('delayed window did not close')
  }
  if (stage === 'save') {
    const editor = EditorView.findFromDOM(await until(active + '.cm-content'))!
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'SELECT 456789' } })
    await click('.preferences')
    await click('dialog .rememberDesk')
    await pause(550)
    if (!localStorage.getItem('tablepilot.smoke.desk.recovery')?.includes('456789'))
      throw Error('save failed')
    return
  }
  async function snap(index: number) {
    // WebKit may suspend animations when a smoke window is occluded.
    const dialog = document.querySelector('dialog')
    if (dialog) {
      dialog.style.animation = 'none'
      dialog.querySelectorAll('button').forEach((b) => (b.style.transition = 'none'))
    }
    await pause(220)
    const editor = find(active + '.cm-content')
    if (editor) EditorView.findFromDOM(editor)?.coordsAtPos(0)
    await Call.ByName('main.Probe.Snapshot', index)
    await pause(230)
  }
  if (stage === 'longevity') return (await import('./longevity')).longevity(false)
  if (stage === 'machine') {
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!
    const sql =
      "WITH RECURSIVE seq AS (SELECT 1 AS n UNION ALL SELECT n+1 FROM seq WHERE n<10000001) SELECT n, n*0.5 amount, '产品-'||(n%100) label, CASE WHEN n%3=0 THEN NULL ELSE n%2 END flag, '2026-12-24' stamp FROM seq"
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: sql } })
    await click(active + '.diskMode')
    await click('dialog input[type=checkbox]')
    for (let i = 0; i < 4; i++) await pause(500)
    const stamp = async (what: string) =>
      Call.ByName('main.Probe.Step', 'metric ' + what + ' ' + Date.now())
    const wait = async (sel: string, word: string) => {
      for (let i = 0; i < 180; i++) {
        if (i % 18 === 17)
          await Call.ByName(
            'main.Probe.Step',
            'probe ' +
              sel +
              ' ' +
              find('.cacheNav')?.textContent +
              ' ' +
              find('.message.err')?.innerText,
          )
        if (
          find(sel)?.textContent?.includes(word) &&
          (sel !== '.cacheNav' || !find('.globalCache:disabled'))
        )
          return
        await pause(180)
      }
      throw Error('missing ' + sel + ' / ' + word + ' ' + find('.cacheNav')?.innerText)
    }
    await stamp('start')
    await click('.confirmCache')
    await wait(grid, '产品-1')
    await stamp('first')
    await wait('.cacheNav', '10,000,000')
    await stamp('cached')
    await click('.globalCache')
    const order = (await until('[aria-label="全局排序列"]')) as HTMLSelectElement
    order.value = '1'
    order.dispatchEvent(new Event('change', { bubbles: true }))
    await pause(80)
    await click('dialog input[type=checkbox]')
    await stamp('sort')
    await click('.applyGlobal')
    await wait('.globalCache:not(:disabled)', '已应用')
    await until(grid, '10000000')
    await stamp('sorted')
    await snap(34)
    await click('.exportCache')
    await until('dialog', '流式导出缓存')
    await stamp('csv')
    await click('.writeExport')
    await wait('dialog', '已导出 10,000,000 行')
    await stamp('exported')
    await click('dialog footer button:first-child')
    await click('[aria-label="缓存末页"]')
    await until(active + 'tr[data-index="0"] .rowNum', '9999751')
    await click('.globalCache')
    input((await until('.globalFind')) as HTMLInputElement, '产品-1')
    await stamp('filter')
    await click('.applyGlobal')
    await wait('.cacheNav', '1,100,000')
    await stamp('filtered')
    await click('[aria-label="释放磁盘缓存"]')
    await stamp('released')
    for (let i = 0; i < 6; i++) await pause(500)
    return
  }
  if (stage === 'harbor') {
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(2)')
    await click('.newProject')
    input((await until('.groupForm input')) as HTMLInputElement, '订单分析')
    await click('.groupForm button[type=submit]')
    await click('[aria-label="新建文件夹"]')
    input((await until('.groupForm input')) as HTMLInputElement, '本地开发')
    await click('.groupForm button[type=submit]')
    const member = (await until('.projectMember select')) as HTMLSelectElement
    member.selectedIndex = 2
    member.dispatchEvent(new Event('change', { bubbles: true }))
    await pause(60)
    await click('.applyProjects')
    await until('.treeFolder', '本地开发')
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!

    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(3)')
    await click('.bindDir')
    await until('.fileListing', 'Revenue.sql')
    await click('dialog header .icon')
    const sql =
      'WITH src AS (SELECT o.amount FROM orders o) SELECT s.amount FROM src s WHERE s.amount > 10'
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: sql },
      selection: { anchor: sql.indexOf('amount') + 1 },
    })
    await click(active + '.refactor')
    await click('dialog .across')
    await until('.scopeSplit', 'Revenue.sql')
    await click('[aria-label="选择 Revenue.sql"]')
    input((await until('.scopeBox input.grow')) as HTMLInputElement, 'net_amount')
    await click('.scopeSplit input[type=checkbox]')
    await snap(28)
    await click('.saveRewrites')
    await until('.scopeBox', '已保存 2 份')
    await click('.scopeSplit input[type=checkbox]')
    await click('.writeBatch')
    input((await until('[aria-label="确认写回"]')) as HTMLInputElement, '1')
    await snap(35)
    await click('.writeNow')
    const undo = (await until('.undoBatch')) as HTMLSelectElement
    undo.selectedIndex = 1
    undo.dispatchEvent(new Event('change', { bubbles: true }))
    input((await until('[aria-label="确认回滚"]')) as HTMLInputElement, '1')
    await click('.undoNow')
    await until('.scopeSplit', 'Revenue.sql')
    await click('[aria-label="选择 Revenue.sql"]')
    input((await until('.scopeBox input.grow')) as HTMLInputElement, 'net_amount')
    await click('.makeDrafts')
    await until(active + '.cm-content', 'net_amount')
    if (find(grid) || v.state.doc.toString() !== sql) throw Error('changed original or executed draft')
    return
  }
  if (stage === 'aurora') {
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!
    const sql =
      'WITH RECURSIVE tree(node_id,total) AS (\n  SELECT id,amount FROM orders\n  UNION ALL\n  SELECT i.id,t.total+i.price FROM items i JOIN tree t ON i.parent=t.node_id\n) SELECT t.total FROM tree t'
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: sql },
      selection: { anchor: sql.lastIndexOf('total') + 1 },
    })
    await click(active + '.refactor')
    await until('.fieldGraph', 'items.price')
    await until('.fieldGraph', 'orders.amount')
    input((await until('dialog .prism input')) as HTMLInputElement, 'running_total')
    await snap(33)
    await click('dialog footer .primary')
    await until(active + '.cm-content', 'running_total')
    if (v.state.doc.toString().split('running_total').length !== 4) throw Error('recursive rename')
    return
  }
  if (stage === 'prism') {
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!
    const sql = 'SELECT o.product, o.amount FROM orders o\nWHERE o.amount >= 100 ORDER BY o.amount'
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: sql },
      selection: { anchor: sql.indexOf('amount') + 2 },
    })
    await click(active + '.refactor')
    await until('dialog .refList', 'ORDER BY')
    input((await until('dialog .prism input')) as HTMLInputElement, 'total_price')
    await snap(22)
    await click('dialog footer .primary')
    await until(active + '.cm-content', 'total_price')
    if (v.state.doc.toString().split('total_price').length !== 4) throw Error('bad refactor')
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: sql },
      selection: { anchor: sql.indexOf('product') + 2 },
    })
    await click(active + '.refactor')
    await click('dialog .segments button:nth-child(2)')
    await until('dialog .refList .hit', 'product')
    await click('dialog header .icon')
    await click(active + '.run')
    await until(grid + ' tr[data-index="3"]')
    await click(active + '.dataGrid th:nth-child(2)')
    ;(await until(active + '.dataGrid th:nth-child(3)')).dispatchEvent(
      new MouseEvent('click', { bubbles: true, shiftKey: true }),
    )
    await until(active + '.dataGrid th small', '1')
    await click(grid + ' tr[data-index="0"] td:nth-child(2)')
    ;(await until(grid + ' tr[data-index="3"] td:nth-child(3)')).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, shiftKey: true }),
    )
    await pause(100)
    if (document.querySelectorAll(grid + ' td.area').length !== 8) throw Error('area')
    await click(active + '.pinFirst')
    await until(active + '.keepFirst')
    await snap(23)
    const nav = await until(active + '.gridScroll')
    nav.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', ctrlKey: true, bubbles: true }))
    await until(grid + ' tr[data-index="0"] td:nth-child(2).selected')
    await click(active + '.pinFirst')
    await click(active + '.advancedRules')
    await click('dialog .criteria button')
    input((await until('dialog .criteria input')) as HTMLInputElement, 'no-such-item')
    await click('dialog .primary')
    await until(active + '.gridScroll', '没有匹配')
    localStorage.removeItem('tablepilot.smoke.desk.plans.sample')
    await click(active + 'button[title="执行计划"]')
    await click('.keepPlan')
    await click('.confirmPlan')
    await until('dialog .body', '基线已保存')
    if (!localStorage.getItem('tablepilot.smoke.desk.plans.sample')) throw Error('plan missing')
    await click('dialog header .icon')
    await click(active + 'button[title="执行计划"]')
    await click('.planHistory')
    await until('.trend', '未触发')
    await snap(24)
    await click('dialog header .icon')
    localStorage.removeItem('tablepilot.smoke.desk.plans.sample')
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(4)')
    await click('.vault .segments button:nth-child(3)')
    await until('.vault', '目标')
    await click('dialog header .icon')
    return
  }
  if (stage === 'spark') {
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!
    const sql = 'SELECT o.product AS item, o.amount\nFROM orders o\nWHERE o.amount >= 100'
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: sql },
      selection: { anchor: sql.indexOf('product') + 2 },
    })
    v.focus()
    v.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F12', bubbles: true, cancelable: true }),
    )
    await until('.toast', 'main.orders.product')
    const broken = 'SELECT missing_field FROM orders'
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: broken },
      selection: { anchor: 0 },
    })
    await click(active + '.run')
    await until(active + '.message.err', 'missing_field')
    if (v.state.selection.main.head !== broken.indexOf('missing_field'))
      throw Error('error position ' + v.state.selection.main.head)
    await click('[aria-label="新建连接"]')
    await click('.sources button:nth-child(3)')
    const fields = document.querySelectorAll<HTMLInputElement>('dialog fieldset input')
    input(fields[0], '本地副本')
    input(fields[1], (await Call.ByName('main.Probe.FixtureDB')) as string)
    await pause(100)
    await click('dialog footer .primary')
    await until(active + '.targetName', '本地副本')
    await click('.labDock button:first-child')
    await click('.labNav button:nth-child(4)')
    const sel = (await until('select[aria-label="结构来源"]', '商城示例')) as HTMLSelectElement
    sel.selectedIndex = 1
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await pause(100)
    await click('.diffVersion')
    await until('.changeset', 'orders')
    await click('.migrationSQL')
    await until('.migrationText', 'CREATE TABLE "main"."categories"')
    if ((await until('.migrationText')).innerText.includes('ADD COLUMN'))
      throw Error('required columns generated without defaults')
    await snap(19)
    const db = (await api.profiles()).find((x) => x.name === '本地副本')!
    if ((await api.version(db.id, 'main', '')).length !== 1)
      throw Error('cross migration changed target')
    await click('.versionLab .segments button:first-child')
    const add = [...document.querySelectorAll<HTMLElement>('.changeset section button')].find((b) =>
      b.innerText.includes('categories'),
    )
    if (!add) throw Error('categories missing')
    add.click()
    await click('.reviewMigration')
    await until('dialog dialog .codeblock', 'CREATE TABLE')
    input((await until('dialog dialog .prism input')) as HTMLInputElement, 'categories')
    await snap(25)
    await click('dialog dialog footer .primary')
    await pause(200)
    if (!(await api.version(db.id, 'main', '')).some((x) => x.name === 'categories'))
      throw Error('migration failed')
    await click('dialog header .icon')
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(4)')
    await click('.vault .segments button:last-child')
    await until('.vault .refList', 'categories')
    await snap(26)
    await click('.vault .segments button:nth-child(3)')
    const setDatabase = async (i: number, id: string) => {
      const inputs = document.querySelectorAll<HTMLSelectElement>(
        '.vault fieldset label select:first-child',
      )
      inputs[i].value = id
      inputs[i].dispatchEvent(new Event('change', { bubbles: true }))
      await pause(75)
    }
    await setDatabase(0, 'sample')
    await setDatabase(1, db.id)
    await click('dialog footer .primary')
    await until('.vault .codeblock', 'INSERT')
    const inputs = document.querySelectorAll<HTMLInputElement>('.vault input')
    input(inputs[0], 'categories')
    input(inputs[1], db.name)
    await snap(27)
    await click('dialog footer .primary')
    await until('.vault', '目标回读')
    await snap(29)
    await click('.vault .segments button:first-child')
    await click('dialog footer .primary')
    await until('.vault', '完整性检查通过')
    await click('.vault .segments button:nth-child(6)')
    await click('.sqliteDrill')
    await until('.taskCenter', '外键检查通过')
    await click('.perfReview summary')
    await until('.perfReview', '连接占用')
    const slow = await api.start(
      'sample',
      'profile-probe',
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000000) SELECT sum(i) FROM n',
      false,
    )
    try {
      await api.next(slow)
      await until('.perfList tbody', '完成')
      const slowRow = Array.from(document.querySelectorAll('.perfList tbody tr')).find(
        (row) => row.children[1]?.textContent === '查询' && row.children[2]?.textContent === '完成',
      )
      if (!slowRow || Number(slowRow.children[3].textContent?.replaceAll(',', '')) < 500)
        throw Error('慢查询没有正确计时')
      if (find('.perfReview')?.innerText.includes('sum(i)')) throw Error('诊断显示了 SQL')
    } finally {
      await api.cancel(slow)
    }
    await snap(38)
    await click('dialog header .icon')
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(3)')
    await until('dialog .prism', '可导出')
    await click('dialog footer button:nth-last-child(2)')
    await until('dialog .prism', '已导出配置')
    await click('dialog footer .primary')
    await until('dialog .prism', '即将追加')
    await click('dialog footer .primary')
    await until('dialog .prism', '尚未连接')
    if ((await api.profiles()).length !== 3) throw Error('bundle copy missing')
    return
  }
  if (stage === 'storage') {
    await click('.labDock button:first-child')
    await click('.labNav button:nth-child(4)')
    await click('.newVersion')
    input((await until('.versionName')) as HTMLInputElement, '发布前 · 1')
    await click('.commitVersion')
    await until('.versionTimeline', '发布前')
    const review = await api.previewDesign('sample', {
      schema: 'main',
      table: 'orders',
      action: 'add',
      column: '',
      name: '',
      fields: [{ name: 'source_channel', type: 'TEXT', nullable: true, primary: false, default: null }],
    })
    await api.applyDesign(review.token, 'orders', '')
    await click('.diffVersion')
    await until('.changeset', 'source_channel')
    await click('.migrationSQL')
    await until('.migrationText', 'ADD COLUMN "source_channel" TEXT')
    await snap(10)
    await click('.undoSQL')
    await until('.migrationText', '-- ALTER TABLE "main"."orders" DROP COLUMN "source_channel"')
    await snap(12)
    await click('dialog header .icon')
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!
    v.dispatch({
      changes: {
        from: 0,
        to: v.state.doc.length,
        insert:
          'SELECT a.id AS order_id, a.product, b.id AS related_id\nFROM orders a\nCROSS JOIN orders b\nCROSS JOIN categories c\nLIMIT 24000',
      },
    })
    await click(active + '.diskMode')
    await click('dialog input[type=checkbox]')
    await until('dialog', '3.5 GiB')
    await snap(32)
    await click('.confirmCache')
    await until('.cacheNav', '24,000')
    await click('[aria-label="缓存末页"]')
    await until(grid, '23751')
    const scroll = await until(active + '.gridScroll')
    scroll.scrollTop = scroll.scrollHeight
    scroll.dispatchEvent(new Event('scroll'))
    await until(active + 'tr[data-index="249"] .rowNum', '24000')
    await snap(11)
    await click('[aria-label="缓存首页"]')
    await until(active + 'tr[data-index="0"] .rowNum', '1')
    await click('.globalCache')
    const order = (await until('[aria-label="全局排序列"]')) as HTMLSelectElement
    order.value = '0'
    order.dispatchEvent(new Event('change', { bubbles: true }))
    await click('dialog input[type=checkbox]')
    input((await until('.globalFind')) as HTMLInputElement, 'Pencil')
    await snap(13)
    await click('.applyGlobal')
    await until('.globalCache', '已应用')
    await until(grid, 'Pencil')
    await snap(14)
    await click('.exportCache')
    await until('dialog', '流式导出缓存')
    await snap(36)
    await click('.writeExport')
    await until('dialog', '已导出')
    await click('dialog footer button:first-child')
    await click('[aria-label="释放磁盘缓存"]')
    if (find('.cacheNav') || find(grid)) throw Error('cache not released')
    await click(active + '.diskMode')
    await until('dialog', '128 MiB')
    if (find('dialog input:checked')) throw Error('retained extended mode')
    await click('dialog header .icon')
    return
  }
  if (stage === 'orbit') {
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(2)')
    await click('.newProject')
    input((await until('.groupForm input')) as HTMLInputElement, '订单分析')
    await click('.groupForm button[type=submit]')
    await click('[aria-label="新建文件夹"]')
    input((await until('.groupForm input')) as HTMLInputElement, '本地开发')
    await click('.groupForm button[type=submit]')
    const member = (await until('.projectMember select')) as HTMLSelectElement
    member.selectedIndex = 2
    member.dispatchEvent(new Event('change', { bubbles: true }))
    await pause(60)
    await click('.applyProjects')
    await until('.treeFolder', '本地开发')
    const v = EditorView.findFromDOM(await until(active + '.cm-content'))!
    v.dispatch({
      changes: {
        from: 0,
        to: v.state.doc.length,
        insert:
          'SELECT amount, COUNT(*) AS orders_count\nFROM orders\nGROUP BY amount\nORDER BY orders_count DESC',
      },
    })
    await click(active + '.findSQL')
    input((await until('.cm-search input[name=search]')) as HTMLInputElement, 'amount')
    input((await until('.cm-search input[name=replace]')) as HTMLInputElement, 'product')
    find('.cm-search input[name=replace]')!.dispatchEvent(new Event('change', { bubbles: true }))
    await click('.cm-search button[name=select]')
    if (v.state.selection.ranges.length !== 2) throw Error('multiple ranges missing')
    await click('.cm-search button[name=replaceAll]')
    if (
      v.state.doc.toString() !==
      'SELECT product, COUNT(*) AS orders_count\nFROM orders\nGROUP BY product\nORDER BY orders_count DESC'
    )
      throw Error('replace all failed')
    await click('.cm-search button[name=close]')
    v.dispatch({ selection: { anchor: 0 } })
    await click(active + 'button[title="执行计划"]')
    await until('.planStats', '扫描提示')
    await snap(8)
    await click('dialog header .icon')
    v.dispatch({
      changes: {
        from: 0,
        to: v.state.doc.length,
        insert: 'SELECT product, COUNT(*) AS orders_count\nFROM orders\nGROUP BY product',
      },
    })
    await click(active + 'button[title="执行计划"]')
    await click('.planHistory')
    await until('.planColumns', '基线')
    await snap(15)
    await click('dialog header .icon')
    await click(active + '.run')
    await until(active + '.gridHead', '20')
    await click(active + '.findSQL')
    input((await until('.cm-search input[name=search]')) as HTMLInputElement, 'product')
    input((await until('.cm-search input[name=replace]')) as HTMLInputElement, 'status')
    find('.cm-search input[name=search]')!.dispatchEvent(new Event('change', { bubbles: true }))
    await click('.cm-search button[name=select]')
    if (v.state.selection.ranges.length !== 2) throw Error('reopened search lost selection')
    await snap(9)
    await click(active + '.run')
    await until('.toast', '保留一个')
    await click('.cm-search button[name=close]')
    v.dispatch({ selection: { anchor: 0 } })
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(3)')
    await click('.bindDir')
    await until('.fileListing', 'Analytics.sql')
    await click('.keepProject')
    await click('.confirmProject')
    await until('.restoreProject')
    await snap(16)
    await click('.fileListing button')
    await until(active + '.cm-content', '999')
    if (find(grid)) throw Error('directory script executed')
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(3)')
    await click('.restoreProject')
    await until(active + '.cm-content', 'orders_count')
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: 'SELECT product,\nFROM orders\nWHERE (' },
    })
    await until(active + '.cm-lintRange-error')
    await click(active + '.sqlProblems')
    await until(active + '.cm-panel-lint', '逗号')
    await snap(17)
    await click('.preferences')
    await click('.editorPrefs')
    await snap(18)
    await click('dialog footer .primary')
    return
  }
  if (stage === 'atelier') {
    await click('.fileMenu')
    await click('.tabBar .popover button:first-child')
    await until(active + '.cm-content', '999')
    const ed = EditorView.findFromDOM(await until(active + '.cm-content'))!
    if (find(grid)) throw Error('file auto-run')
    await click('.fileMenu')
    await click('.tabBar .popover button:last-child')
    await click('dialog footer .primary')
    const sql =
      'SELECT id AS order_id, product, amount+1 AS amount FROM orders ORDER BY id DESC LIMIT 100'
    ed.dispatch({ changes: { from: 0, to: ed.state.doc.length, insert: sql } })
    await until('.unsaved')
    await pause(800)
    await pause(750)
    if ((await api.openSQL()).text !== sql) throw Error('auto-save failed')
    await click(active + '.run')
    await until(grid, '108642')
    await click('.resultDiff')
    await until('dialog .lensRows', '已变化')
    await snap(7)
    await click('dialog footer .primary')
    ed.dispatch({
      changes: {
        from: 0,
        to: ed.state.doc.length,
        insert: 'SELECT a.id,b.id FROM orders a CROSS JOIN orders b LIMIT 10000',
      },
    })
    await click(active + '.run')
    await until(active + '.gridHead', '10000')
    await click(active + '.pager .dropdown>button')
    await click(active + '.pager .popover button:last-child')
    const el = await until(active + '.gridScroll')
    el.scrollTop = el.scrollHeight
    el.dispatchEvent(new Event('scroll'))
    await until(active + 'tr[data-index="9999"]')
    const mounted = el.querySelectorAll('tbody tr').length
    if (mounted > 70) throw Error('unbounded rows')
    await Call.ByName('main.Probe.Step', 'continuous row count ' + mounted)
    el.scrollTop = 0
    el.dispatchEvent(new Event('scroll'))
    await until(active + 'tr[data-index="0"]')
    await pause(750)
    await pause(750)
    return
  }
  if (stage === 'objects') {
    await click('.labDock button:first-child')
    input((await until('dialog .searchCatalog')) as HTMLInputElement, 'paid_orders')
    await click('dialog .editDefinition')
    const editor = EditorView.findFromDOM(await until('dialog .cm-content', 'orders'))!
    const sql = "SELECT id, product, amount FROM orders WHERE status = '已支付' AND amount > 1234"
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: sql } })
    await pause(80)
    await click('dialog .viewNext')
    await until('dialog .viewDiff', '1234')
    await snap(6)
    if (!find('dialog .viewNext:disabled')) throw Error('view gate')
    input((await until('dialog .viewProof')) as HTMLInputElement, 'paid_orders')
    await pause(60)
    await click('dialog .viewNext')
    await until('dialog .inspectObj pre', '1234')
    return
  }
  if (stage === 'panes') {
    await click('.toggleSplit')
    const left = '.pane[data-slot="0"] ',
      right = '.pane[data-slot="1"] '
    const second = EditorView.findFromDOM(await until(right + '.cm-content'))!
    second.dispatch({
      changes: { from: 0, to: second.state.doc.length, insert: 'SELECT 912321 AS separate_window;' },
    })
    await click(right + '.run')
    await until(right + '.dataGrid tbody', '912321')
    await until(left + '.dataGrid tbody', '108642')
    await snap(5)
    await click('.rotateSplit')
    await until('.deck.stacked')
    await click('.toggleSplit')
    await until(active + '.dataGrid tbody', '912321')
    await click('.popOut')
    let opened = false
    for (let i = 0; i < 200; i++) {
      const count = await Call.ByName('main.Probe.WindowCount')
      if (count === 2) opened = true
      if (opened && count === 1) {
        await until(grid, '912321')
        return
      }
      await pause(60)
    }
    throw Error('window lifecycle failed')
  }
  if (stage === 'explorer') {
    await snap(0)
    await click('.labDock button:nth-child(2)')
    await until('dialog [data-node="orders"]', 'customer_id')
    await until('dialog .legend', '推测 5')
    if (!find('dialog svg.erLinks g.inferred')) throw Error('missing relationship')
    await click('dialog .arrangeER')
    await click('dialog [aria-label="导出本页 SVG"]')
    await until('dialog .erStatus', '已导出')
    await click('dialog [aria-label="适应画布"]')
    await snap(1)
    await click('.labNav .segments button:nth-child(5)')
    const flowSearch = await until('.flowCanvas input')
    input(flowSearch as HTMLInputElement, 'orders')
    await until('.flowCanvas nav', 'orders')
    await click('.flowCanvas nav button:first-child')
    await until('.flowHub', 'orders')
    await until('.flowWing.to', 'paid_orders')
    await click('.flowWing.to [data-related="paid_orders"]')
    await until('.flowWing.to', 'region_report')
    input(flowSearch as HTMLInputElement, '')
    await snap(37)
    await until('.flowHub', 'paid_orders')
    await until('.flowWing.from', 'orders')
    await click('.labNav button:nth-child(2)')
    await until('dialog [data-node="orders"]')
    await click('dialog [aria-label="放大"]')
    await click('dialog .saveER')
    await until('dialog .erStatus', '已保存到本机')
    await click('dialog .labNav button:first-child')
    await click('dialog .labNav button:nth-child(2)')
    await until('dialog .erStatus', '已恢复')
    await until('dialog [data-node="orders"]')
    await click('dialog [aria-label="清除已保存的布局"]')
    await click('dialog .clearER')
    await click('dialog .labNav button:nth-child(3)')
    await until('dialog .metricGrid', '总页数')
    const occluded = document.hidden
    if (occluded) {
      await until('dialog .observer', '0 / 60')
      await click('dialog .toggleMonitor')
      await until('dialog .observer', '已暂停')
      // Simulate foreground visibility for one tick in the isolated fixture only.
      await Call.ByName('main.Probe.Step', 'monitor: foreground visibility simulated')
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      await click('dialog .toggleMonitor')
    }
    await until('dialog .observer', '1 / 60')
    if (occluded) Reflect.deleteProperty(document, 'hidden')
    await snap(2)
    await click('dialog .toggleMonitor')
    await until('dialog .observer', '已暂停')
    await click('dialog .labNav button:first-child')
    input((await until('dialog .searchCatalog')) as HTMLInputElement, 'inventory')
    await until('dialog .attrTable', 'stock')
    await click('dialog .depends summary')
    await until('dialog .depends', '被引用')
    await click('dialog .depends summary')
    await snap(3)
    input((await until('dialog .renameObject')) as HTMLInputElement, 'stock_fixture')
    await pause(60)
    await click('dialog .renamePreview')
    await until('dialog .labReview pre', 'RENAME TO')
    if (!find('.doRename:disabled')) throw Error('unguarded rename')
    input((await until('dialog .renameProof')) as HTMLInputElement, 'inventory')
    await pause(60)
    await click('dialog .doRename')
    await until('.tableLink button[title="main.stock_fixture"]')
    await click('.labDock button:first-child')
    input((await until('dialog .searchCatalog')) as HTMLInputElement, 'stock_fixture')
    await until('dialog .attrTable', 'stock')
    const op = (await until('dialog select[aria-label="表操作"]')) as HTMLSelectElement
    op.value = 'view'
    op.dispatchEvent(new Event('change', { bubbles: true }))
    await click('dialog .attrTable button:first-child')
    input((await until('dialog .renameObject')) as HTMLInputElement, 'view_fixture')
    await pause(50)
    await click('dialog .renamePreview')
    await until('dialog .labReview pre', 'CREATE VIEW')
    input((await until('dialog .renameProof')) as HTMLInputElement, 'stock_fixture')
    await pause(60)
    await click('dialog .doRename')
    await until('dialog .inspectObj pre', 'stock_fixture')
    return
  }
  if (stage === 'snippets') {
    localStorage.removeItem('tablepilot.smoke.snippets')
    const editor = EditorView.findFromDOM(await until(active + '.cm-content'))!
    const sql = 'select id from orders',
      suffix = '; select 77;'
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: sql + suffix },
      selection: { anchor: 0, head: sql.length },
    })
    await click(active + '.formatBtn')
    await until(active + '.cm-content', 'SELECT')
    if (!editor.state.doc.toString().endsWith(suffix)) throw Error('format outside selection')
    await click(active + '.openSnippets')
    await snap(4)
    if (!document.activeElement?.matches('dialog .snippets input')) throw Error('search not focused')
    await click('dialog .newSnippet')
    input((await until('dialog .snippetName')) as HTMLInputElement, 'Orders test')
    await pause(60)
    await click('dialog .saveSnippet')
    await until('dialog .catalogNav', 'Orders test')
    await click('dialog [aria-label="关闭"]')
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: '' } })
    await click(active + '.openSnippets')
    await until('dialog .catalogNav', 'Orders test')
    await click('dialog .insertSnippet')
    await until(active + '.cm-content', 'orders')
    await until(grid, '108642')
    localStorage.removeItem('tablepilot.smoke.snippets')
    return
  }
  if (stage === 'sync' || stage === 'chunk') {
    for (const table of ['sync_src', 'sync_dst']) {
      const d = await api.previewDesign('sample', {
        schema: 'main',
        table,
        column: '',
        action: 'create',
        name: '',
        fields: [
          { name: 'id', type: 'INTEGER', primary: true, nullable: false, default: null },
          { name: 'label', type: 'TEXT', primary: false, nullable: true, default: null },
        ],
      })
      await api.applyDesign(d.token, table, '')
      const c = await api.openConsole('sample', 'fixture', '', false)
      const review = await api.previewSQL(
        c.token,
        'INSERT INTO ' +
          table +
          ' (id,label) VALUES ' +
          (table === 'sync_src' ? "(1,'fresh'),(2,NULL)" : "(1,'old'),(3,'extra')"),
      )
      await api.applyEdit(c.token, review.id, '', false)
    }
    await click('[aria-label="管理连接 商城示例"]')
    await click('dialog .refreshObjects')
    await click('.tableLink button[title="main.sync_src"]')
    await until(grid, 'fresh')
    await click(active + '.segments button:nth-child(2)')
    await click(active + '.compare')
    const target = (await until('dialog .compareTarget')) as HTMLSelectElement
    target.value = JSON.stringify(['main', 'sync_dst'])
    target.dispatchEvent(new Event('change', { bubbles: true }))
    await click('dialog .segments button:nth-child(2)')
    if (stage === 'chunk') {
      const el = (await until('dialog .chunkSize')) as HTMLSelectElement
      el.value = '50'
      el.dispatchEvent(new Event('change', { bubbles: true }))
      await pause(60)
    }
    await click('dialog .compareNow')
    await until('dialog .catalogList', '删除')
    if (!find('dialog .previewSync:disabled')) throw Error('default selection')
    for (let i = 1; i <= 3; i++) await click('dialog .catalogList label:nth-child(' + i + ') input')
    await click('dialog .previewSync')
    await until('dialog .catalogList', 'DELETE')
    input((await until('dialog .advanced>label:last-of-type input')) as HTMLInputElement, 'sync_dst')
    await pause(60)
    if (!find('dialog .applySync:disabled')) throw Error('unguarded delete')
    await click('dialog .advanced input[type=checkbox]')
    await click('dialog .applySync')
    if (stage === 'chunk') {
      await until('dialog .advanced', '已提交 3 行')
      await click('dialog .compareNow')
      await until('dialog .advanced', '0 差异')
      await click('dialog footer button')
    } else await until('.toast', '已同步 3 行')
    await click('.tableLink button[title="main.sync_dst"]')
    await until(grid, 'fresh')
    if (find(grid)?.innerText.includes('extra')) throw Error('delete failed')
    return
  }
  if (stage === 'relations' || stage === 'grid' || stage === 'studio' || stage === 'edit') {
    const order = await until('.tableLink button[title="main.orders"]')
    order.click()
    await until(active + '.segments')
    await until(grid, '108515')
  }
  async function click(s: string) {
    await Call.ByName('main.Probe.Step', s)
    const el = await until(s)
    if (el.matches(':disabled')) throw Error('disabled ' + s)
    el.click()
    await pause(80)
  }
  if (stage === 'scripts') {
    const editor = EditorView.findFromDOM(await until(active + '.cm-content'))!
    async function execute(text: string, action = '.scriptRun') {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: text },
        selection: { anchor: text.length },
      })
      await click(active + action)
    }
    await execute('SELECT 777; SELECT 888;')
    await until(grid, '888')
    await click(active + '.sets button:first-child')
    await until(grid, '777')
    await execute('SELECT 1; SELECT * FROM missing; SELECT 2')
    await until(active + '.sets .failure')
    if (find(active + '.sets button:nth-child(3)')) throw Error('script continued after failure')
    await execute('SELECT * FROM orders', '.tools button[title="执行计划"]')
    await until('dialog .graph .node', 'orders')
    await click('dialog .segments button:nth-child(2)')
    await until('dialog .plan tbody', 'orders')
    await click('dialog [aria-label="关闭"]')
    await pause(60)
    await click(active + '.consoleMode')
    await click('dialog .consoleConfirm')
    await until(active + '.cancelTx')
    await execute(
      "UPDATE orders SET product='script_value' WHERE id=108515; SELECT product FROM orders WHERE id=108515",
    )
    await until('dialog .sqlList', 'script_value')
    await click('dialog .consoleConfirm')
    await until(grid, 'script_value')
    await click(active + '.cancelTx')
    await click('dialog .consoleConfirm')
    await until(active + '.consoleMode', '只读')
    await execute('SELECT id, product FROM orders WHERE id=108515')
    await until(grid, '108515')
    if (find(grid)?.innerText.includes('script_value')) throw Error('script rollback failed')
    await click('.modeNav button:nth-child(3)')
    await click('.slowOpen')
    const threshold = (await until('dialog input[type=number]')) as HTMLInputElement
    const prev = threshold.value
    input(threshold, '0')
    await until('dialog .slowList button', 'P95')
    input(threshold, prev)
    return
  }
  if (stage === 'relations') {
    await click(active + '.segments button:nth-child(2)')
    await until(active + '.structure tbody', 'customer_id')
    await click(active + '.relations')
    input((await until('dialog .relationName')) as HTMLInputElement, 'idx_orders_smoke')
    await click('dialog .keys button:nth-child(2)')
    await click('dialog .relationNext')
    await until('dialog .codeblock', 'CREATE INDEX')
    await click('dialog .relationNext')
    await until('.toast', '结构已更新')
    await click(active + '.relations:not(:disabled)')
    await until('dialog .catalogList', 'idx_orders_smoke')
    await click('dialog .segments button:nth-child(2)')
    await until('dialog .advanced', '外键')
    await click('dialog footer button')
    await click(active + '.compare')
    const target = (await until('dialog .compareTarget')) as HTMLSelectElement
    target.selectedIndex = 1
    target.dispatchEvent(new Event('change', { bubbles: true }))
    await pause(50)
    await click('dialog .compareNow')
    await until('dialog .catalogList', 'customer_id')
    return
  }
  if (stage === 'grid') {
    await click(active + '.remotePager button[aria-label="下一页"]')
    await until(grid, '108565')
    await click(active + '.filterServer')
    input((await until('dialog .rule input')) as HTMLInputElement, '108540')
    await pause(40)
    await click('dialog .applyRules')
    await until(grid, '108540')
    if (find(grid)!.children.length !== 1) throw Error('filter not applied')
    await click(active + '.filterServer')
    await click('dialog .clearRules')
    await until(grid, '108515')
    await click(active + '.editStart')

    await click(active + '.remotePager button[aria-label="下一页"]')
    await until(grid, '108565')
    await click(active + '.remotePager button[aria-label="首页"]')
    await until(grid, '108515')
    await click(active + '.writeGrid tbody tr:first-child td:nth-child(4)')
    await click(active + '.bulkPaste')
    const area = await until('dialog textarea.pasteInput')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      '批量1\n批量2',
    )
    area.dispatchEvent(new Event('input', { bubbles: true }))
    await until('dialog .importSample', '批量2')
    await click('dialog .stageBulk')
    await until(grid, '批量2')
    await click(active + '.editPanel [aria-label="撤销"]')
    if (find(grid)?.innerText.includes('批量1')) throw Error('bulk undo failed')
    const pick = api.pickCSV
    api.pickCSV = async () => ({
      name: 'a.csv',
      base64: btoa(
        'id,customer_id,product,amount,status,created_at\n41,1,"CSV,quoted",102,paid,2026-12-23',
      ),
    })
    await click(active + '.importCSV')
    await click('dialog .pickCSV')
    await until('dialog .importSample', 'CSV,quoted')
    await click('dialog .stageBulk')
    api.pickCSV = pick
    await until(grid, 'CSV,quoted')
    await click(active + '.reviewBtn')
    await until('dialog .sqlList', 'INSERT')
    await click('dialog .applyBtn')
    await until(active + '.txCommit')
    await until(grid, 'CSV,quoted')
    await click(active + '.editTitle .danger')
    await click('dialog .confirmDiscard')
    await until(grid, '108515')
    return
  }
  if (stage === 'edit') {
    await checkEditing(2)
    return
  }
  if (stage === 'studio') {
    find(active + '.segments button:nth-child(2)')!.click()
    await until(active + '.structure tbody', 'customer_id')

    await click(active + '.designTable')
    input((await until('dialog .fieldName')) as HTMLInputElement, 'fixture_column')
    await pause(50)
    await click('dialog .designNext')
    await until('dialog .codeblock', 'ADD COLUMN')
    await click('dialog .designNext')
    await until(active + '.structure tbody', 'fixture_column')
    await click('[aria-label="管理连接 商城示例"]')
    await click('dialog .createTable')
    input((await until('dialog .tableName')) as HTMLInputElement, 'smoke_stream')
    input((await until('dialog .fieldList .spec:last-child .fieldName')) as HTMLInputElement, 'label')
    await pause(60)
    await click('dialog .designNext')
    await until('dialog .codeblock', 'CREATE TABLE')
    await click('dialog .designNext')
    await click('.tableLink button[title="main.smoke_stream"]')
    await until(active + '.gridHead', 'smoke_stream')
    await click(active + '.transferOpen')
    await click('dialog .segments button:nth-child(2)')
    await click('dialog .streamFile')
    await until('dialog .importSample', 'entry-1')
    await click('dialog .streamNext')
    await until('dialog .codeblock', 'INSERT')
    if (!find('dialog .streamNext:disabled')) throw Error('bulk import must require table name')
    input((await until('dialog .proof')) as HTMLInputElement, 'smoke_stream')
    await pause(60)
    const button = find('dialog .streamNext')!.getBoundingClientRect()
    if (button.bottom > innerHeight || button.top < 0)
      throw Error('stream confirmation outside viewport')
    await click('dialog .streamNext')
    await until(grid, 'entry-1')
    await click(active + '.transferOpen')
    await click('dialog .streamNext')
    await until('.toast', '已导出 620 行')
    return
  }
  if (stage === 'console') {
    find('[aria-label="新建连接"]')!.click()
    ;(await until('dialog .sources button:nth-child(3)')).click()
    const path = (await until('dialog input[placeholder*="绝对路径"]')) as HTMLInputElement
    input(path, (await api.profiles())[0].db)
    await pause(30)
    find('dialog footer button')!.click()
    await until('dialog .positive', '连接成功')
    find('dialog footer .primary')!.click()
    await until(active + '.targetName', 'orders.sqlite')
    const editor = EditorView.findFromDOM(await until(active + '.cm-content'))!

    const example = 'SELECT a.pro FROM orders AS a'
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: example },
      selection: { anchor: 12 },
    })
    editor.focus()
    startCompletion(editor)
    await until('.cm-tooltip-autocomplete', 'product')
    closeCompletion(editor)
    function execute(sql: string) {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: sql },
        selection: { anchor: sql.length },
      })
      find(active + '.run')!.click()
    }
    execute("SELECT '中文;分号'; SELECT 9007199254740993 AS id;")
    await until(grid, '9007199254740993')
    execute('SELECT 1; DELETE FROM orders;')
    await until(active + '.message.err', '只读')
    execute('SELECT 12345')
    await until(grid, '12345')
    await click(active + '.consoleMode')
    await click('dialog .consoleConfirm')
    await until(active + '.cancelTx')
    execute("UPDATE orders SET product='console-preview' WHERE id=108515")
    await until('dialog .consoleReview .sqlList', 'console-preview')
    await click('dialog .consoleConfirm')
    await until(active + '.commitTx:not(:disabled)')
    execute('SELECT product FROM orders WHERE id=108515')
    await until(grid, 'console-preview')
    await click(active + '.cancelTx')
    await click('dialog .consoleConfirm')
    await until(active + '.consoleMode', '只读')
    execute('SELECT id,product FROM orders WHERE id=108515')
    await until(grid, '108515')
    if (find(grid)?.innerText.includes('console-preview')) throw Error('console rollback failed')

    await click(active + '.consoleMode')
    await click('dialog .consoleConfirm')
    await until(active + '.cancelTx')
    execute(
      "INSERT INTO orders (id,customer_id,product,amount,status,created_at) VALUES (42,1,'committed',10,'paid','2026-12-23')",
    )
    await until('dialog .sqlList', 'INSERT')
    await click('dialog .consoleConfirm')
    await click(active + '.commitTx:not(:disabled)')
    await until('dialog .sqlList', 'committed')
    await click('dialog .consoleConfirm')
    await until(active + '.consoleMode', '只读')
    execute('SELECT product FROM orders WHERE id=42')
    await until(grid, 'committed')
    await click(active + '.consoleMode')
    await click('dialog .segments button:nth-child(2)')
    await click('dialog .consoleConfirm')
    await until(active + '.consoleMode', '单次写入')
    execute('DELETE FROM orders')
    await until(active + '.message.err', 'WHERE')
    execute('DELETE FROM orders WHERE id=42')
    await until('dialog .sqlList', 'DELETE')
    if (!find('dialog .consoleConfirm:disabled')) throw Error('delete not gated')
    await click('dialog input[type=checkbox]')
    await click('dialog .consoleConfirm')
    await until(active + '.consoleMode', '只读')
    execute('SELECT COUNT(*) FROM orders WHERE id=42')
    await until(grid, '0')
  }
  const pw = await Call.ByName('main.Probe.Password')
  for (const [kind, port, db] of pw
    ? [
        ['MySQL', '58462', 'tablepilot'],
        ['PostgreSQL', '58463', 'postgres'],
      ]
    : []) {
    if (kind !== stage) continue
    find('[aria-label="新建连接"]')!.click()
    await until('dialog .sources')
    if (kind === 'PostgreSQL') find('.sources button:nth-child(2)')!.click()
    await pause(80)
    const fields = document.querySelectorAll<HTMLInputElement>('dialog fieldset input')
    for (const [i, value] of [kind, '127.0.0.1', port, 'tablepilot', pw, db].entries()) {
      input(fields[i], value)
      await pause(30)
    }
    fields[6].click()
    await pause(40)
    find('dialog footer button')!.click()
    await until('dialog .positive', '连接成功')
    find('dialog footer .primary')!.click()
    await until(active + '.targetName', kind)
    const name = kind === 'MySQL' ? 'tablepilot' : 'public'
    ;(await until('.tableLink button[title="' + name + '.orders"]')).click()
    await until(grid, '9007199254740993')
    await until(grid, '中文')
    await until(grid, '123.45')
    await checkEditing(1)
    find(active + '.textBtn')!.click()
    await until(active + '.cm-content', 'SELECT')
    find(active + '.run')!.click()
    await until(grid, '9007199254740993')
    find(active + '.tools button[title="执行计划"]')!.click()
    await until('dialog .plan tbody')
    find('dialog header button')!.click()
    await pause(60)
    await click('.projectLabel')
    await click('.sidebar header .popover button:nth-last-child(4)')
    await click('.vault .segments button:nth-child(5)')
    await until('.nativeTool', kind === 'MySQL' ? 'mysqldump' : 'pg_dump')
    await snap(kind === 'MySQL' ? 30 : 31)
    await click('dialog header .icon')
  }
}
check().then(
  () => Call.ByName('main.Probe.Done', 'Native smoke passed'),
  (e) => Call.ByName('main.Probe.Done', String(e)),
)
