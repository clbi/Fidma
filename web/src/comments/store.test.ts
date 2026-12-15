import { afterEach, describe, expect, test, vi } from 'vitest'
import type { CommentApi, CommentThread } from './api.ts'
import { CommentsStore } from './store.ts'

function fakeApi(role: 'viewer' | 'commenter' = 'commenter') {
  let threads: CommentThread[] = []
  let n = 0
  const thread = (id: string) => threads.find((t) => t.id === id)!
  const comment = (threadId: string, body: string) => ({
    id: `c${++n}`, threadId, authorId: 'me', authorName: 'Me', body, mentions: [], createdAt: new Date(n * 1000).toISOString(), editedAt: null,
  })
  const api: CommentApi = {
    role: async () => role,
    people: async () => [{ userId: 'u2', name: 'Bo' }],
    list: vi.fn(async () => threads.map((t) => ({ ...t }))),
    create: async (fileId, anchor, body) => {
      const t: CommentThread = { id: `t${++n}`, fileId, number: threads.length + 1, anchor, createdAt: new Date(n * 1000).toISOString(), resolvedAt: null, resolvedBy: null, comments: [] }
      t.comments.push(comment(t.id, body))
      threads = [t, ...threads]
      return t
    },
    reply: async (_f, id, body) => {
      thread(id).comments.push(comment(id, body))
      thread(id).resolvedAt = null
      return { ...thread(id) }
    },
    resolve: async (_f, id, resolved) => {
      thread(id).resolvedAt = resolved ? new Date().toISOString() : null
      return { ...thread(id) }
    },
    move: async (_f, id) => thread(id),
    edit: async (_f, id) => thread(id),
    deleteThread: async (_f, id) => {
      threads = threads.filter((t) => t.id !== id)
    },
    deleteComment: async () => {},
  }
  return api
}

const stores: CommentsStore[] = []
afterEach(() => stores.splice(0).forEach((s) => s.stop()))

async function started(api: CommentApi) {
  const s = new CommentsStore(api, 'f')
  stores.push(s)
  s.start()
  await vi.waitFor(() => expect(s.current.role).not.toBeNull())
  return s
}

describe('CommentsStore', () => {
  test('place, post, reply, resolve and hide resolved', async () => {
    const s = await started(fakeApi())
    expect(s.canComment).toBe(true)
    s.place({ pageId: 'p', x: 1, y: 2 })
    expect(s.current.draft).toEqual({ pageId: 'p', x: 1, y: 2 })
    await s.create('Hello', [])
    expect(s.current.draft).toBeNull()
    const [t] = s.current.threads
    expect(s.current.open).toBe(t.id)
    await s.reply(t.id, 'Again', [])
    expect(s.current.threads[0].comments).toHaveLength(2)
    await s.resolve(t.id, true)
    expect(s.current.open).toBeNull()
    expect(s.visible()).toHaveLength(0)
    s.setFilter('all')
    expect(s.visible()).toHaveLength(1)
    await s.deleteThread(t.id)
    expect(s.current.threads).toHaveLength(0)
  })

  test('viewers cannot place pins', async () => {
    const s = await started(fakeApi('viewer'))
    expect(s.canComment).toBe(false)
    s.place({ pageId: 'p', x: 0, y: 0 })
    expect(s.current.draft).toBeNull()
  })

  test('errors are shown, not thrown', async () => {
    const api = fakeApi()
    api.reply = async () => {
      throw new Error('nope')
    }
    const s = await started(api)
    await s.reply('t', 'x', [])
    expect(s.current.error).toBe('nope')
  })
})
