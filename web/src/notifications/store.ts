/**
 * The signed-in person's notifications (K-03): loaded when shown, reloaded
 * every minute and when the window gets focus.
 */
import type { Notification, NotificationApi, NotificationSettings } from './api.ts'

export const POLL_MS = 60_000

export interface NotificationsState {
  items: readonly Notification[]
  unread: number
  settings: NotificationSettings | null
  error: string | null
}

export class NotificationsStore {
  private readonly api: NotificationApi
  private state: NotificationsState = { items: [], unread: 0, settings: null, error: null }
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly onFocus = () => void this.reload()

  constructor(api: NotificationApi) {
    this.api = api
  }

  get current(): NotificationsState {
    return this.state
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): void {
    if (this.timer) return
    void this.reload()
    this.timer = setInterval(() => void this.reload(), POLL_MS)
    if (typeof window !== 'undefined') window.addEventListener('focus', this.onFocus)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (typeof window !== 'undefined') window.removeEventListener('focus', this.onFocus)
  }

  async reload(): Promise<void> {
    try {
      const list = await this.api.list()
      this.set({ items: list.items, unread: list.unread, error: null })
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : String(err) })
    }
  }

  async loadSettings(): Promise<void> {
    try {
      this.set({ settings: await this.api.settings() })
    } catch {
      // The switch stays hidden.
    }
  }

  async markRead(ids: string[] | 'all'): Promise<void> {
    const now = new Date().toISOString()
    const marks = (n: Notification) => !n.readAt && (ids === 'all' || ids.includes(n.id))
    const marked = this.state.items.filter(marks).length
    this.set({
      items: this.state.items.map((n) => (marks(n) ? { ...n, readAt: now } : n)),
      unread: ids === 'all' ? 0 : Math.max(0, this.state.unread - marked),
    })
    try {
      await this.api.markRead(ids)
    } catch {
      await this.reload()
    }
  }

  async setEmail(email: boolean): Promise<void> {
    try {
      this.set({ settings: await this.api.setEmail(email) })
    } catch (err) {
      this.set({ error: err instanceof Error ? err.message : String(err) })
    }
  }

  private set(patch: Partial<NotificationsState>): void {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l()
  }
}
