import { Clipboard } from '@wailsio/runtime'
import { Braces, Check, ChevronDown, Clock3, Copy, Hash, KeyRound, Type, X } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { siMysql, siPostgresql, siSqlite } from 'simple-icons'
import type { Kind } from './data'

export { Wing as Brand } from './Wing'
export function DBIcon({ kind, size = 19 }: { kind: Kind; size?: number }) {
  const icon = {
    MySQL: siMysql,
    PostgreSQL: siPostgresql,

    SQLite: siSqlite,
  }[kind]
  const color = { MySQL: '#1486ae', PostgreSQL: '#427cae', SQLite: '#3790c7' }[kind]
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ color }}>
      <path
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={kind === 'MySQL' ? 0.65 : 0}
        d={icon.path}
      />
    </svg>
  )
}
export function Icon({
  label,
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon ' + className} title={label} aria-label={label} {...props}>
      {children}
    </button>
  )
}
export function FieldIcon({
  name,
  type = '',
  pk = false,
}: {
  name: string
  type?: string
  pk?: boolean
}) {
  if (pk) return <KeyRound size={14} color="var(--gold)" />
  if (/date|_at|time|login/i.test(name + type)) return <Clock3 size={14} className="muted" />
  if (/amount|price|decimal/i.test(name + type)) return <span className="typeTag">.0</span>
  if (/int|_id$|^id$|quantity|count/i.test(name + type)) return <Hash size={14} className="muted" />
  if (/json/i.test(type)) return <Braces size={14} />
  return <Type size={14} className="muted" />
}
export function Dialog({
  title,
  close,
  children,
  wide = false,
  busy = false,
}: {
  title: string
  close: () => void
  children: React.ReactNode
  wide?: boolean
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onClick={(e) => {
        if (!busy && e.target === ref.current) close()
      }}
      className={wide ? 'wide' : ''}
    >
      <section>
        {title && (
          <header>
            <b>{title}</b>
            <Icon label="关闭" disabled={busy} onClick={close}>
              <X />
            </Icon>
          </header>
        )}
        {children}
      </section>
    </dialog>
  )
}
export function SelectMenu({
  label,
  items,
  choose,
  align = 'right',
}: {
  label: React.ReactNode
  items: [string, React.ReactNode, boolean?][]
  choose: (s: string) => void
  align?: string
}) {
  const [open, set] = useState(false),
    ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const click = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) set(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') set(false)
    }
    document.addEventListener('pointerdown', click)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', click)
      document.removeEventListener('keydown', esc)
    }
  }, [])
  return (
    <div className="dropdown" ref={ref}>
      <button aria-expanded={open} onClick={() => set(!open)}>
        {label}
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className={'popover ' + align}>
          {items.map(([id, text, checked]) => (
            <button
              key={id}
              onClick={() => {
                set(false)
                choose(id)
              }}
            >
              {text}
              {checked && <Check size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
export function CopyButton({ value, notify }: { value: string; notify: (msg: string) => void }) {
  return (
    <Icon label="复制内容" onClick={() => copy(value, notify)}>
      <Copy />
    </Icon>
  )
}
export async function copy(value: string, notify: (msg: string) => void) {
  try {
    await Clipboard.SetText(value)
    notify('已复制到剪贴板')
  } catch {
    notify('无法访问系统剪贴板')
  }
}
