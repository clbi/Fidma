/**
 * Comments of an open file (K-02): the threads, what the person is doing
 * with them (an open thread, a pin being placed) and the calls that change
 * them. Others' changes arrive when their presence says they changed
 * comments (the commentsAt awareness field), and by polling as a fallback.
 */
import type { Presence } from '../editor/presence.ts'
import type { CommentAnchor } from './anchor.ts'
import type { CommentApi, CommentThread, FileRole } from './api.ts'
import type { Mentionable } from './mentions.ts'

/** How often to reload comments while they are shown, in ms. */
export const POLL_MS = 30_000

export type CommentFilter = 'open' | 'all'

export interface CommentsState {
  threads: readonly CommentThread[]
  loaded: boolean
  error: string | null
  /** The caller's role on the file; null until known. */
  role: FileRole | null
  people: readonly Mentionable[]
  /** The thread shown in a popover. */
  open: string | null
  /** A new pin being written, before it is saved. */
  draft: CommentAnchor | null
  filter: CommentFilter
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class CommentsStore {
  readonly fileId: string
  private readonly api: CommentApi
  private readonly presence: Presence | null
  private state: CommentsState = {
    threads: [],
    loaded: false,
    error: null,
    role: null,
    people: [],
    open: null,
    draft: null,
    filter: 'open',
  }
  private readonly listeners = new Set<() => void>()
  private seen = new Map<number, number>()
  private poll: ReturnType<typeof setInterval> | null = null
  private stopPresence: (() => void) | null = null
  private loading: Promise<void> | null = null

  constructor(api: CommentApi, fileId: string, presence: Presence | null = null) {
    this.api = api
    this.fileId = fileId
    this.presence = presence
  }

  get current(): CommentsState {
    return this.state
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Whether the caller may write comments. */
  get canComment(): boolean {
    const role = this.state.role
    return role === 'commenter' || role === 'editor' || role === 'owner'
  }

  /** Loads comments, role and people, and keeps the comments current until stop. */
  start(): void {
    if (this.poll) return
    void this.reload()
    this.api.role(this.fileId).then(
      (role) => this.set({ role }),
      () => this.set({ role: 'viewer' }),
    )
    this.api.people(this.fileId).then(
      (people) => this.set({ people }),
      () => {},
    )
    this.poll = setInterval(() => void this.reload(), POLL_MS)
    if (this.presence) {
      const presence = this.presence
      for (const p of presence.snapshot.others) this.seen.set(p.clientId, p.commentsAt)
      this.stopPresence = presence.subscribe(() => {
        let changed = false
        for (const p of presence.snapshot.others) {
          if ((this.seen.get(p.clientId) ?? 0) < p.commentsAt) changed = true
          this.seen.set(p.clientId, p.commentsAt)
        }
        if (changed) void this.reload()
      })
    }
  }

  stop(): void {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    this.stopPresence?.()
    this.stopPresence = null
  }

  /** Reloads the threads; concurrent calls share one request. */
  reload(): Promise<void> {
    if (this.loading) return this.loading
    this.loading = this.api
      .list(this.fileId)
      .then(
        (threads) => {
          const open = this.state.open && threads.some((t) => t.id === this.state.open) ? this.state.open : null
          this.set({ threads, loaded: true, error: null, open })
        },
        (err: unknown) => this.set({ error: message(err), loaded: true }),
      )
      .finally(() => {
        this.loading = null
      })
    return this.loading
  }

  /** Threads to show: by the filter, newest first. */
  visible(): CommentThread[] {
    return this.state.threads.filter((t) => this.state.filter === 'all' || !t.resolvedAt || t.id === this.state.open)
  }

  setFilter(filter: CommentFilter): void {
    this.set({ filter })
  }

  openThread(id: string | null): void {
    this.set({ open: id, draft: null })
  }

  /** Starts a new pin at `anchor`. */
  place(anchor: CommentAnchor): void {
    if (!this.canComment) return
    this.set({ draft: anchor, open: null })
  }

  cancelDraft(): void {
    this.set({ draft: null })
  }

  async create(body: string, mentions: string[]): Promise<void> {
    const anchor = this.state.draft
    if (!anchor) return
    const thread = await this.run(() => this.api.create(this.fileId, anchor, body, mentions))
    if (thread) this.set({ draft: null, open: thread.id })
  }

  async reply(threadId: string, body: string, mentions: string[]): Promise<void> {
    await this.run(() => this.api.reply(this.fileId, threadId, body, mentions))
  }

  async resolve(threadId: string, resolved: boolean): Promise<void> {
    const thread = await this.run(() => this.api.resolve(this.fileId, threadId, resolved))
    if (thread && resolved && this.state.filter === 'open') this.set({ open: null })
  }

  async move(threadId: string, anchor: CommentAnchor): Promise<void> {
    await this.run(() => this.api.move(this.fileId, threadId, anchor))
  }

  async edit(threadId: string, commentId: string, body: string, mentions: string[]): Promise<void> {
    await this.run(() => this.api.edit(this.fileId, threadId, commentId, body, mentions))
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.run(async () => {
      await this.api.deleteThread(this.fileId, threadId)
      this.set({ threads: this.state.threads.filter((t) => t.id !== threadId), open: this.state.open === threadId ? null : this.state.open })
      return null
    })
  }

  async deleteComment(threadId: string, commentId: string): Promise<void> {
    await this.run(async () => {
      await this.api.deleteComment(this.fileId, threadId, commentId)
      return this.api.list(this.fileId).then((threads) => {
        this.set({ threads })
        return null
      })
    })
  }

  /** Runs a change, puts the returned thread in place and tells the others. */
  private async run(work: () => Promise<CommentThread | null>): Promise<CommentThread | null> {
    try {
      const thread = await work()
      if (thread) {
        const rest = this.state.threads.filter((t) => t.id !== thread.id)
        this.set({ threads: [thread, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), error: null })
      }
      this.presence?.publish({ commentsAt: Date.now() })
      return thread
    } catch (err) {
      this.set({ error: message(err) })
      return null
    }
  }

  private set(patch: Partial<CommentsState>): void {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }
}
