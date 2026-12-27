import { Call } from '@wailsio/runtime'
import { api } from '../src/bridge'

export async function measureQueryPhase(
  mark: string,
  grid: () => HTMLElement | null,
  run: () => void,
  dropReply: boolean,
) {
  const originalStart = api.start
  const originalPull = api.pull
  const originalFetch = globalThis.fetch
  let token = ''
  let bridgeSent = 0
  let startReply = 0
  let dataReply = 0
  let dropped = false
  const pulls: { sent: number; reply: number; rows: number; done: boolean }[] = []
  type Attempt = {
    id: string
    sent: number
    headers: number
    parseStart: number
    parseEnd: number
    batch: boolean
    discarded: boolean
  }
  const attempts: Attempt[] = []
  const responses: Attempt[] = []
  globalThis.fetch = async (url, init) => {
    const options =
      typeof init?.body === 'string' && new URL(String(url), location.href).pathname === '/wails/runtime'
        ? JSON.parse(init.body).args
        : null
    if (
      options?.methodName !== 'tablepilot/internal/desktop.Service.PullConsole' ||
      options.args[0] !== token
    )
      return originalFetch(url, init)
    const timing = {
      id: options['call-id'],
      sent: Date.now(),
      headers: 0,
      parseStart: 0,
      parseEnd: 0,
      batch: false,
      discarded: false,
    }
    attempts.push(timing)
    const response = await originalFetch(url, init)
    timing.headers = Date.now()
    const json = response.json.bind(response)
    response.json = async () => {
      timing.parseStart = Date.now()
      const result = await json()
      timing.parseEnd = Date.now()
      timing.batch = !!result?.batch
      if (dropReply && !dropped && result?.batch?.done) {
        dropped = true
        timing.discarded = true
        return new Promise<never>(() => {})
      }
      return result
    }
    return response
  }
  api.start = async (...args) => {
    bridgeSent = Date.now()
    token = await originalStart(...args)
    startReply = Date.now()
    return token
  }
  api.pull = async (...args) => {
    const sent = Date.now()
    const batch = await originalPull(...args)
    if (batch && args[0] === token) {
      const reply = Date.now()
      const accepted = attempts
        .slice()
        .reverse()
        .find((at) => at.sent >= sent && at.batch && !at.discarded)
      if (!accepted) throw Error('missing native pull timing')
      responses.push(accepted)
      pulls.push({ sent, reply, rows: batch.rows.length, done: batch.done })
      if (batch.done) dataReply = reply
    }
    return batch
  }
  let watcher: MutationObserver | undefined
  let deadline = 0
  const click = Date.now()
  try {
    const dom = await new Promise<number>((resolve, reject) => {
      watcher = new MutationObserver(() => {
        if (grid()?.textContent?.includes(mark)) resolve(Date.now())
      })
      watcher.observe(document.body, { childList: true, subtree: true, characterData: true })
      deadline = window.setTimeout(() => reject(Error('phase result did not render')), 22000)
      run()
    })
    if (!token || !dataReply || (dropReply && !dropped))
      throw Error('missing result timing or reply injection')
    return {
      token,
      click,
      bridgeSent,
      startReply,
      dataReply,
      dom,
      frame: null,
      pulls,
      responses,
      attempts,
    }
  } catch (error) {
    void Call.ByName(
      'main.Probe.Step',
      'query-incomplete ' + JSON.stringify({ mark, dataReply, attempts }),
    )
    throw error
  } finally {
    watcher?.disconnect()
    clearTimeout(deadline)
    api.start = originalStart
    api.pull = originalPull
    globalThis.fetch = originalFetch
  }
}
