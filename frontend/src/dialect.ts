import type { Kind } from './data'
import type { resolveSymbol, Identity, projectRefs } from './symbols'
import { problems } from './sqlSense'
type Reply = {
  found?: ReturnType<typeof projectRefs>
  id: number
  symbol?: ReturnType<typeof resolveSymbol>
  error?: string
  at?: number
}
let worker: Worker | undefined,
  serial = 0
const waiting = new Map<number, (r: Reply) => void>()
function reset() {
  worker?.terminate()
  worker = undefined
  waiting.forEach((cb, id) => cb({ id, error: '方言解析暂不可用，请缩短语句再试' }))
}
export function syntax(doc: string, kind: Kind, pos?: number, target?: Identity): Promise<Reply> {
  if (doc.length > 262144) return Promise.resolve({ id: 0, error: '脚本超过 256K 字符' })
  return new Promise((resolve) => {
    if (!worker) {
      worker = new Worker(new URL('./dialect.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }) => waiting.get(data.id)?.(data)
      worker.onerror = reset
    }
    const id = ++serial,
      timer = setTimeout(reset, 4000)
    waiting.set(id, (r) => {
      clearTimeout(timer)
      waiting.delete(id)
      resolve(r)
    })
    worker.postMessage({ id, doc, pos, kind, target })
  })
}
export async function diagnostics(doc: string, kind: Kind) {
  const local = problems(doc, kind)
  if (local.length || !doc.trim())
    return local.map((d) => ({ ...d, severity: 'error' as const, source: 'SQL' }))
  const { at, error } = await syntax(doc, kind)
  const from = Math.min(at ?? 0, doc.length - 1)
  return error
    ? [{ from, to: from + 1, message: error, severity: 'warning' as const, source: kind }]
    : []
}
