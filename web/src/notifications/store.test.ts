import { describe as group, expect, test, vi } from 'vitest'
import { describe, type Notification, type NotificationApi } from './api.ts'
import { NotificationsStore } from './store.ts'

const note = (id: string, over: Partial<Notification> = {}): Notification => ({
  id,
  kind: 'mention',
  createdAt: '2026-12-15T10:00:00Z',
  readAt: null,
  actorId: 'a',
  actorName: 'Ada',
  resource: 'files',
  resourceId: 'f',
  resourceName: 'Landing',
  threadId: 't',
  commentId: 'c',
  role: null,
  excerpt: 'hi',
  link: '/file/f?comment=t',
  ...over,
})

function fake(): NotificationApi & { marked: unknown[] } {
  const marked: unknown[] = []
  return {
    marked,
    list: async () => ({ unread: 2, items: [note('1'), note('2'), note('3', { readAt: '2026-12-15T11:00:00Z' })] }),
    markRead: async (ids) => {
      marked.push(ids)
    },
    settings: async () => ({ email: true, emailAvailable: true }),
    setEmail: async (email) => ({ email, emailAvailable: true }),
  }
}

group('notifications', () => {
  test('texts', () => {
    expect(describe(note('1'))).toBe('Ada mentioned you in Landing')
    expect(describe(note('1', { kind: 'reply' }))).toBe('Ada replied in Landing')
    expect(describe(note('1', { kind: 'share', resource: 'projects', role: 'editor' }))).toBe('Ada made you an editor of the project Landing')
  })

  test('marking read updates the count at once', async () => {
    const api = fake()
    const s = new NotificationsStore(api)
    await s.reload()
    expect(s.current.unread).toBe(2)
    await s.markRead(['1', '3'])
    expect(s.current.unread).toBe(1)
    expect(s.current.items[0].readAt).not.toBeNull()
    await s.markRead('all')
    expect(s.current.unread).toBe(0)
    expect(api.marked).toEqual([['1', '3'], 'all'])
  })

  test('settings', async () => {
    const s = new NotificationsStore(fake())
    await s.loadSettings()
    await s.setEmail(false)
    expect(s.current.settings).toEqual({ email: false, emailAvailable: true })
  })

  test('polls while started', async () => {
    vi.useFakeTimers()
    const api = fake()
    const list = vi.spyOn(api, 'list')
    const s = new NotificationsStore(api)
    s.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list).toHaveBeenCalledTimes(2)
    s.stop()
    vi.useRealTimers()
  })
})
