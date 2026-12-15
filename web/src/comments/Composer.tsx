import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { insertMention, mentionedIn, mentionQuery, suggest, type Mentionable } from './mentions.ts'

export interface ComposerProps {
  people: readonly Mentionable[]
  placeholder: string
  submitLabel: string
  initial?: string
  /** People already mentioned in `initial`. */
  initialMentions?: readonly Mentionable[]
  autoFocus?: boolean
  onSubmit: (body: string, mentions: string[]) => Promise<void> | void
  onCancel?: () => void
}

/**
 * A comment text box with @mention suggestions: typing "@" and part of a
 * name lists matching people; arrow keys pick, Enter or Tab inserts.
 * Mod+Enter sends, Escape cancels.
 */
export function Composer({
  people,
  placeholder,
  submitLabel,
  initial = '',
  initialMentions = [],
  autoFocus,
  onSubmit,
  onCancel,
}: ComposerProps) {
  const [text, setText] = useState(initial)
  const [caret, setCaret] = useState(initial.length)
  const [picked, setPicked] = useState<Mentionable[]>([...initialMentions])
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const listId = useId()
  // Where to put the caret once an inserted mention is rendered.
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (pendingCaret.current === null || !ref.current) return
    ref.current.focus()
    ref.current.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
  })

  const query = mentionQuery(text, caret)
  const options = query ? suggest(people, query.query) : []

  const pick = (person: Mentionable) => {
    if (!query) return
    const next = insertMention(text, query.start, caret, person)
    setText(next.text)
    setCaret(next.caret)
    setPicked((p) => (p.some((x) => x.userId === person.userId) ? p : [...p, person]))
    setActive(0)
    pendingCaret.current = next.caret
  }

  const submit = async () => {
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    try {
      await onSubmit(body, mentionedIn(body, picked))
      setText('')
      setCaret(0)
      setPicked([])
    } finally {
      setBusy(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Keep editor shortcuts (tools, delete) away from the text box.
    e.stopPropagation()
    if (options.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        pick(options[Math.min(active, options.length - 1)])
        return
      }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
      e.preventDefault()
      void submit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onCancel?.()
    }
  }

  return (
    <form
      className="relative flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <textarea
        ref={ref}
        value={text}
        autoFocus={autoFocus}
        rows={2}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-autocomplete="list"
        aria-controls={options.length > 0 ? listId : undefined}
        onChange={(e) => {
          setText(e.target.value)
          setCaret(e.target.selectionStart)
          setActive(0)
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        className="w-full resize-none rounded border border-slate-300 px-2 py-1 text-base text-slate-900 outline-none focus:border-sky-500 md:text-sm"
      />
      {options.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="People to mention"
          className="absolute left-0 top-full z-10 mt-1 w-full overflow-hidden rounded border border-slate-200 bg-white py-1 text-sm shadow-lg"
        >
          {options.map((p, i) => (
            <li key={p.userId} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
                className={`w-full px-2 py-1 text-left ${i === active ? 'bg-sky-100 text-sky-900' : 'text-slate-700'}`}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-1">
        {onCancel && (
          <button type="button" onClick={onCancel} className="rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-100">
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={!text.trim() || busy}
          className="rounded bg-sky-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-40"
        >
          {submitLabel}
        </button>
      </div>
    </form>
  )
}
