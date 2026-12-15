import { expect, test, vi } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { createFileOpener, openEditorFile, seedIfEmpty } from './open-file.ts'
import type { RoomState } from '../doc/room.ts'

test('an empty file gets one page, once', () => {
  const file = new FileDoc()
  seedIfEmpty(file)
  seedIfEmpty(file)
  expect(file.pages()).toHaveLength(1)
})

test('opening the same file twice shares one FileDoc', async () => {
  const [a, b] = await Promise.all([openEditorFile('shared'), openEditorFile('shared')])
  expect(a.file).toBe(b.file)
  expect(a.file.pages()).toHaveLength(1)
  a.close()
  b.close()
})

function fakeRoom(file: FileDoc, seedOnSync = true) {
  let state: RoomState = { status: 'connecting', readOnly: false, pending: 0, peers: [] }
  const listeners = new Set<(s: RoomState) => void>()
  const room = {
    destroyed: false,
    get current() {
      return state
    },
    onState(l: (s: RoomState) => void) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    destroy() {
      room.destroyed = true
    },
    sync() {
      if (seedOnSync) file.initialize()
      state = { ...state, status: 'synced' }
      for (const l of listeners) l(state)
    },
  }
  return room
}

test('a local file is seeded and joins no room', async () => {
  const join = vi.fn()
  const open = createFileOpener({ isServerFile: async () => false, joinRoom: join })
  const opened = await open('local-1')
  expect(opened.room).toBeUndefined()
  expect(opened.file.pages()).toHaveLength(1)
  expect(join).not.toHaveBeenCalled()
  opened.close()
})

test('a server file with no local copy waits for the room and is not seeded locally', async () => {
  let room: ReturnType<typeof fakeRoom> | undefined
  const open = createFileOpener({
    isServerFile: async () => true,
    joinRoom: (_id, file) => {
      room = fakeRoom(file)
      return room
    },
  })
  const opening = open('server-1')
  await vi.waitFor(() => expect(room).toBeDefined())
  room!.sync()
  const opened = await opening
  expect(opened.room).toBe(room)
  expect(opened.file.pages()).toHaveLength(1)
  opened.close()
  await new Promise((r) => setTimeout(r, 0))
  expect(room!.destroyed).toBe(true)
})

test('a server file with a local copy opens before the room syncs', async () => {
  const local = new FileDoc()
  seedIfEmpty(local)
  const open = createFileOpener({
    isServerFile: async () => true,
    openStored: async () => ({ file: local, close: () => {} }),
    joinRoom: (_id, file) => fakeRoom(file),
  })
  const opened = await open('server-2')
  expect(opened.file).toBe(local)
  expect(opened.room?.current.status).toBe('connecting')
  opened.close()
})

test('opening fails when a server file never syncs', async () => {
  let room: ReturnType<typeof fakeRoom> | undefined
  const open = createFileOpener({
    isServerFile: async () => true,
    joinRoom: (_id, file) => (room = fakeRoom(file)),
    syncTimeout: 10,
  })
  await expect(open('server-3')).rejects.toThrow(/did not answer/)
  expect(room!.destroyed).toBe(true)
})
