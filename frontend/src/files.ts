import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Call, Events } from '@wailsio/runtime'
import { api, message } from './bridge'
import type { Tab } from './data'
export const dirtyFile = (t: Tab) => !!t.file && t.file.text !== t.text
export function useFiles(
  tabs: Tab[],
  setTabs: Dispatch<SetStateAction<Tab[]>>,
  child: boolean,
  activate: (id: string) => void,
  notify: (s: string) => void,
) {
  const [writing, setWriting] = useState<string[]>([])
  const jobs = useRef(new Set<string>()),
    latest = useRef(tabs)
  latest.current = tabs
  const blocked = tabs.find((t) => dirtyFile(t) || writing.includes(t.id))?.id || ''
  useEffect(() => {
    if (child) return
    void Call.ByName('main.QueryWindows.FileGuard', blocked).catch((e) => notify(message(e)))
  }, [blocked])
  useEffect(
    () =>
      Events.On('file-close-blocked', (e) => {
        if (child) return
        activate(Array.isArray(e.data) ? e.data[0] : e.data)
        notify('文件尚未保存，请保存或关闭对应标签后退出')
      }),
    [],
  )
  function automatic(t: Tab, on: boolean) {
    setTabs((list) =>
      list.map((x) => (x.id === t.id && x.file ? { ...x, file: { ...x.file, auto: on } } : x)),
    )
  }
  async function save(t: Tab, as = false, auto = false) {
    if (t.object || jobs.current.has(t.id)) return
    jobs.current.add(t.id)
    setWriting([...jobs.current])
    try {
      const f = await api.saveSQL(as ? '' : t.file?.token || '', t.text)
      if (!f.token) return
      if (as && t.file) void api.releaseSQL(t.file.token)
      if (!latest.current.some((x) => x.id === t.id)) {
        void api.releaseSQL(f.token)
        return
      }
      setTabs((list) =>
        list.map((x) =>
          x.id === t.id ? { ...x, title: f.name, file: { ...f, auto: !as && x.file?.auto } } : x,
        ),
      )
      if (!auto) notify('已保存 ' + f.name)
    } catch (e) {
      automatic(t, false)
      notify(message(e))
    } finally {
      jobs.current.delete(t.id)
      setWriting([...jobs.current])
    }
  }
  const timers = useRef(new Map<string, { text: string; timer: number }>())
  useEffect(() => {
    const wanted = tabs.filter((t) => t.file?.auto && dirtyFile(t) && !writing.includes(t.id))
    for (const [id, entry] of timers.current)
      if (!wanted.some((t) => t.id === id && t.text === entry.text)) {
        clearTimeout(entry.timer)
        timers.current.delete(id)
      }
    for (const t of wanted)
      if (!timers.current.has(t.id)) {
        timers.current.set(t.id, {
          text: t.text,
          timer: window.setTimeout(() => {
            timers.current.delete(t.id)
            const x = latest.current.find((x) => x.id === t.id)
            if (x?.file?.auto && x.text === t.text && dirtyFile(x)) void save(x, false, true)
          }, 1200),
        })
      }
  }, [tabs, writing])
  useEffect(
    () => () => {
      for (const v of timers.current.values()) clearTimeout(v.timer)
    },
    [],
  )
  return { writing, save, automatic }
}
