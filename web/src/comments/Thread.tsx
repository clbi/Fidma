import { useState } from 'react'
import type { Comment, CommentThread } from './api.ts'
import { Composer } from './Composer.tsx'
import { splitMentions } from './mentions.ts'
import type { CommentsStore } from './store.ts'

function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Comment text with its @mentions highlighted. */
export function CommentText({ comment }: { comment: Comment }) {
  const parts = splitMentions(
    comment.body,
    comment.mentions.map((m) => m.name),
  )
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-slate-800">
      {parts.map((p, i) =>
        p.mention ? (
          <span key={i} className="font-medium text-sky-700">
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  )
}

export interface ThreadViewProps {
  thread: CommentThread
  store: CommentsStore
  /** The signed-in user, to offer editing their own comments. */
  me: string | null
  canComment: boolean
  /** Whether the caller may delete others' comments and threads (editors). */
  canManage: boolean
  onClose?: () => void
}

/** A thread with its comments, resolve and delete actions, and a reply box. */
export function ThreadView({ thread, store, me, canComment, canManage, onClose }: ThreadViewProps) {
  const [editing, setEditing] = useState<string | null>(null)
  const people = store.current.people
  const [first] = thread.comments
  const mayDeleteThread = canManage || (first?.authorId != null && first.authorId === me)
  return (
    <section aria-label={`Comment thread ${thread.number}`} className="flex flex-col gap-2">
      <header className="flex items-center gap-1">
        <span className="text-xs font-semibold text-slate-500">#{thread.number}</span>
        {thread.resolvedAt && <span className="rounded bg-emerald-100 px-1 text-[11px] text-emerald-800">Resolved</span>}
        <span className="flex-1" />
        {canComment && (
          <button
            type="button"
            onClick={() => void store.resolve(thread.id, !thread.resolvedAt)}
            className="rounded px-1.5 py-0.5 text-xs text-slate-600 hover:bg-slate-100"
          >
            {thread.resolvedAt ? 'Reopen' : 'Resolve'}
          </button>
        )}
        {canComment && mayDeleteThread && (
          <button
            type="button"
            onClick={() => void store.deleteThread(thread.id)}
            className="rounded px-1.5 py-0.5 text-xs text-red-600 hover:bg-red-50"
          >
            Delete
          </button>
        )}
        {onClose && (
          <button type="button" aria-label="Close thread" onClick={onClose} className="rounded px-1.5 text-slate-500 hover:bg-slate-100">
            ×
          </button>
        )}
      </header>
      <ol className="flex max-h-72 flex-col gap-2 overflow-auto">
        {thread.comments.map((c, i) => {
          const mine = c.authorId != null && c.authorId === me
          return (
            <li key={c.id} className="flex flex-col gap-0.5">
              <div className="flex items-baseline gap-1 text-xs">
                <span className="truncate font-semibold text-slate-900">{c.authorName || 'Deleted user'}</span>
                <span className="shrink-0 text-slate-400">{formatTime(c.createdAt)}</span>
                {c.editedAt && <span className="text-slate-400">(edited)</span>}
                <span className="flex-1" />
                {canComment && mine && editing !== c.id && (
                  <button type="button" onClick={() => setEditing(c.id)} className="text-slate-500 hover:underline">
                    Edit
                  </button>
                )}
                {canComment && i > 0 && (mine || canManage) && (
                  <button type="button" onClick={() => void store.deleteComment(thread.id, c.id)} className="text-red-600 hover:underline">
                    Delete
                  </button>
                )}
              </div>
              {editing === c.id ? (
                <Composer
                  people={people}
                  placeholder="Edit comment"
                  submitLabel="Save"
                  initial={c.body}
                  initialMentions={c.mentions.map((m) => ({ userId: m.userId, name: m.name }))}
                  autoFocus
                  onCancel={() => setEditing(null)}
                  onSubmit={async (body, mentions) => {
                    await store.edit(thread.id, c.id, body, mentions)
                    setEditing(null)
                  }}
                />
              ) : (
                <CommentText comment={c} />
              )}
            </li>
          )
        })}
      </ol>
      {canComment && (
        <Composer
          key={thread.id}
          people={people}
          placeholder="Reply"
          submitLabel="Reply"
          onSubmit={(body, mentions) => store.reply(thread.id, body, mentions)}
        />
      )}
    </section>
  )
}
