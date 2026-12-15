import { useState, type ReactNode } from 'react'

export const field = 'w-full rounded border border-slate-200 px-2 py-1 text-xs text-slate-800 focus:border-sky-500 focus:outline-none'
export const iconButton = 'rounded px-1.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 disabled:opacity-40'

const round = (v: number) => String(Math.round(v * 100) / 100)

/**
 * A number input that commits on Enter or blur. `null` shows the
 * placeholder (for example "Mixed" or "Auto"); an empty input commits null.
 */
export function NumberField({
  label,
  value,
  onCommit,
  placeholder,
  title,
  hideLabel,
}: {
  label: string
  value: number | null
  onCommit: (v: number | null) => void
  placeholder?: string
  title?: string
  hideLabel?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === null ? '' : round(value))
  const commit = () => {
    if (draft === null) return
    const trimmed = draft.trim()
    const n = Number(trimmed)
    if (trimmed === '') onCommit(null)
    else if (Number.isFinite(n)) onCommit(n)
    setDraft(null)
  }
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[11px] text-slate-500" title={title}>
      <span className={hideLabel ? 'sr-only' : undefined}>{label}</span>
      <input
        className={field}
        inputMode="decimal"
        value={shown}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          if (e.key === 'Escape') setDraft(null)
        }}
      />
    </label>
  )
}

/** A text input that commits on Enter or blur. */
export function TextField({ label, value, onCommit, placeholder }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    onCommit(draft)
    setDraft(null)
  }
  return (
    <input
      aria-label={label}
      className={field}
      value={draft ?? value}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(null)
      }}
    />
  )
}

/** A panel section with a title and an optional action button (such as +). */
export function Section({ title, action, children }: { title: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-b border-slate-200 p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-slate-900">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}
