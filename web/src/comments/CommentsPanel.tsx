import { useSyncExternalStore } from 'react'
import type { CommentThread } from './api.ts'
import type { CommentsStore } from './store.ts'

export interface CommentsPanelProps {
  store: CommentsStore
  /** Shows a thread's pin on the canvas. */
  onShow: (thread: CommentThread) => void
}

/** The comments list (K-02), shown in the right panel in comment mode. */
export function CommentsPanel({ store, onShow }: CommentsPanelProps) {
  const state = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.current,
  )
  const threads = store.visible()
  return (
    <aside aria-label="Comments" className="flex w-64 shrink-0 flex-col border-l border-slate-200 bg-white text-sm">
      <header className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <h2 className="flex-1 text-xs font-semibold text-slate-900">Comments</h2>
        <label className="flex items-center gap-1 text-xs text-slate-600">
          <input
            type="checkbox"
            checked={state.filter === 'all'}
            onChange={(e) => store.setFilter(e.target.checked ? 'all' : 'open')}
          />
          Show resolved
        </label>
      </header>
      {!store.canComment && state.role && (
        <p className="border-b border-slate-100 px-3 py-2 text-xs text-slate-500">You can read comments but not write them.</p>
      )}
      {store.canComment && (
        <p className="border-b border-slate-100 px-3 py-2 text-xs text-slate-500">Click on the canvas to add a comment.</p>
      )}
      <ul className="flex-1 overflow-auto">
        {!state.loaded && <li className="p-3 text-slate-400">Loading…</li>}
        {state.loaded && threads.length === 0 && <li className="p-3 text-slate-400">No comments yet</li>}
        {threads.map((t) => {
          const [first] = t.comments
          const replies = t.comments.length - 1
          return (
            <li key={t.id}>
              <button
                type="button"
                aria-current={state.open === t.id}
                onClick={() => onShow(t)}
                className={`flex w-full flex-col gap-0.5 border-b border-slate-100 px-3 py-2 text-left hover:bg-slate-50 ${
                  state.open === t.id ? 'bg-sky-50' : ''
                }`}
              >
                <span className="flex items-center gap-1 text-xs">
                  <span className="font-semibold text-slate-500">#{t.number}</span>
                  <span className="font-semibold text-slate-900">{first?.authorName || 'Deleted user'}</span>
                  {t.resolvedAt && <span className="rounded bg-emerald-100 px-1 text-[11px] text-emerald-800">Resolved</span>}
                </span>
                <span className="line-clamp-2 text-slate-700">{first?.body}</span>
                {replies > 0 && (
                  <span className="text-xs text-slate-500">
                    {replies} {replies === 1 ? 'reply' : 'replies'}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </aside>
  )
}
