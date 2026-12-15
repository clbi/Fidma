// The in-app assistant (O-06) as a tab of the editor's right panel: a chat
// about the open file. Changes the model wants to make come back as
// proposals the user approves or declines before anything happens.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { assistantApi, messageText, type AssistantApi, type ChatMessage, type Pending, type ToolEvent } from './assistant.ts'

type Saved = { messages: ChatMessage[]; pending: Pending | null }

const storageKey = (fileId: string) => `fidma.assistant.${fileId}`

function load(fileId: string): Saved {
  try {
    const s = JSON.parse(sessionStorage.getItem(storageKey(fileId)) ?? '')
    if (Array.isArray(s.messages)) return s
  } catch {
    // nothing saved
  }
  return { messages: [], pending: null }
}

export interface AssistantPanelProps {
  fileId: string
  /** Selected node ids, sent as context. */
  selection: readonly string[]
  pageId?: string
  api?: AssistantApi
}

export function AssistantPanel({ fileId, selection, pageId, api = assistantApi }: AssistantPanelProps) {
  const [saved, setSaved] = useState<Saved>(() => load(fileId))
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState('')
  const [tools, setTools] = useState<ToolEvent[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [decisions, setDecisions] = useState<Record<string, boolean>>({})
  const bottom = useRef<HTMLDivElement>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    sessionStorage.setItem(storageKey(fileId), JSON.stringify(saved))
  }, [fileId, saved])
  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' })
  }, [saved, streaming, tools])
  useEffect(() => () => abort.current?.abort(), [])

  async function run(req: { messages: ChatMessage[]; pending?: Pending; decisions?: Record<string, boolean> }) {
    setBusy(true)
    setError('')
    setStreaming('')
    setTools([])
    abort.current = new AbortController()
    try {
      await api.send(
        fileId,
        { ...req, selection: [...selection], pageId },
        {
          onText: (d) => setStreaming((s) => s + d),
          onTool: (e) => setTools((list) => [...list.filter((x) => x.id !== e.id), e]),
          onDone: (messages, pending) => {
            setSaved({ messages, pending })
            setDecisions({})
          },
          onError: setError,
        },
        abort.current.signal,
      )
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
      setStreaming('')
      setTools([])
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    const text = input.trim()
    if (!text || busy || saved.pending) return
    setInput('')
    const messages: ChatMessage[] = [...saved.messages, { role: 'user', content: [{ text }] }]
    setSaved({ messages, pending: null })
    void run({ messages })
  }

  function decide() {
    if (!saved.pending) return
    const pending = saved.pending
    setSaved({ ...saved, pending: null })
    void run({ messages: saved.messages, pending, decisions })
  }

  function reset() {
    abort.current?.abort()
    setSaved({ messages: [], pending: null })
    setError('')
  }

  const shown = saved.messages.filter((m) => messageText(m))
  const proposals = saved.pending?.proposals ?? []
  const allDecided = proposals.every((p) => p.toolUseId in decisions)

  return (
    <section aria-label="Assistant" className="flex h-full flex-col text-slate-800">
      <div className="flex items-center border-b border-slate-200 px-3 py-1.5">
        <span className="text-xs text-slate-500">{selection.length > 0 ? `${selection.length} selected as context` : 'Ask about this file'}</span>
        <button type="button" onClick={reset} className="ml-auto rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100">
          New chat
        </button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3 text-xs">
        {shown.length === 0 && !busy && (
          <p className="text-slate-500">
            Ask about this file, or ask me to add, change or comment on layers. I only see what you can see, and I ask before I change anything.
          </p>
        )}
        {shown.map((m, i) => (
          <p
            key={i}
            className={`whitespace-pre-wrap break-words rounded-md px-2.5 py-1.5 ${m.role === 'user' ? 'ml-6 bg-blue-50' : 'mr-2 bg-slate-50'}`}
          >
            {messageText(m)}
          </p>
        ))}
        {tools.length > 0 && (
          <ul aria-label="Tool calls" className="space-y-0.5 text-slate-500">
            {tools.map((t) => (
              <li key={t.id}>
                {t.status === 'running' ? '… ' : '✓ '}
                {t.title}
                {t.status === 'error' && <span className="text-red-600"> failed</span>}
              </li>
            ))}
          </ul>
        )}
        {streaming && <p className="mr-2 whitespace-pre-wrap break-words rounded-md bg-slate-50 px-2.5 py-1.5">{streaming}</p>}
        {busy && !streaming && tools.length === 0 && <p className="text-slate-400">Thinking…</p>}
        {proposals.length > 0 && !busy && (
          <div role="group" aria-label="Proposed changes" className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-2">
            <p className="font-medium">The assistant wants to make {proposals.length === 1 ? 'this change' : 'these changes'}:</p>
            {proposals.map((p) => (
              <div key={p.toolUseId} className="rounded border border-amber-200 bg-white p-2">
                <p className="font-medium">{p.summary || p.title}</p>
                <details className="mt-1">
                  <summary className="cursor-pointer text-slate-500">Details</summary>
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[10px] text-slate-600">
                    {JSON.stringify(p.input, null, 1)}
                  </pre>
                </details>
                <div className="mt-2 flex gap-1.5">
                  <button
                    type="button"
                    aria-pressed={decisions[p.toolUseId] === true}
                    onClick={() => setDecisions({ ...decisions, [p.toolUseId]: true })}
                    className={`rounded px-2 py-0.5 font-medium ${
                      decisions[p.toolUseId] === true ? 'bg-green-600 text-white' : 'border border-slate-300 bg-white hover:bg-slate-50'
                    }`}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    aria-pressed={decisions[p.toolUseId] === false}
                    onClick={() => setDecisions({ ...decisions, [p.toolUseId]: false })}
                    className={`rounded px-2 py-0.5 font-medium ${
                      decisions[p.toolUseId] === false ? 'bg-slate-700 text-white' : 'border border-slate-300 bg-white hover:bg-slate-50'
                    }`}
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
            <button
              type="button"
              disabled={!allDecided}
              onClick={decide}
              className="w-full rounded bg-slate-900 px-2 py-1 font-medium text-white hover:bg-slate-700 disabled:opacity-50"
            >
              Continue
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-red-600">
            {error}
          </p>
        )}
        <div ref={bottom} />
      </div>
      <form onSubmit={submit} className="flex items-end gap-1.5 border-t border-slate-200 p-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) submit(e)
          }}
          rows={2}
          disabled={proposals.length > 0}
          placeholder={proposals.length > 0 ? 'Approve or decline the changes first' : 'Ask anything…'}
          aria-label="Message"
          className="flex-1 resize-none rounded border border-slate-300 px-2 py-1 text-xs outline-none focus:border-blue-500"
        />
        <button
          type="submit"
          disabled={busy || !input.trim() || proposals.length > 0}
          className="rounded bg-slate-900 px-2 py-1 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </section>
  )
}
