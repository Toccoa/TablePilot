import type { Batch } from './data'

const responseDeadline = 2500
const missedResponses = 4

type Pull = PromiseLike<{ batch: Batch | null }> & { cancel(): void | PromiseLike<void> }

// A timeout retries only this result sequence. SQL remains owned by its job,
// and only one returned batch is ever appended by the caller.
export async function receiveQueryBatch(pull: () => Pull, active: () => boolean): Promise<Batch | null> {
  let missed = 0
  while (active()) {
    const request = pull()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const response = await Promise.race([
        request,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(resolve, responseDeadline)
        }),
      ])
      if (response === undefined) {
        void Promise.resolve(request.cancel()).catch(() => {})
        if (++missed >= missedResponses && active()) {
          throw Error('查询结果回传超时，已停止等待。请检查窗口状态后重试。')
        }
        continue
      }
      if (!active()) return null
      if (response.batch) return response.batch
      missed = 0
      await new Promise((resolve) => setTimeout(resolve, 75))
    } finally {
      clearTimeout(timer)
    }
  }
  return null
}
