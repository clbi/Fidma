import { describe, expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { isServerFile, openEditorFile, roomSockets, seedIfEmpty } from './open-file.ts'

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

describe('server files', () => {
  test('a server file joins its room and gets its first page when the room cannot be reached', async () => {
    const urls: string[] = []
    roomSockets.create = (url) => {
      urls.push(url)
      const socket = {
        binaryType: '',
        readyState: 3,
        onopen: null,
        onmessage: null,
        onclose: null as ((ev: { code: number; reason: string }) => void) | null,
        onerror: null,
        send() {},
        close() {},
      }
      setTimeout(() => socket.onclose?.({ code: 1006, reason: '' }), 0)
      return socket
    }
    try {
      const id = '0b0b0b0b-1111-4222-8333-444455556666'
      expect(isServerFile(id)).toBe(true)
      expect(isServerFile('scratch')).toBe(false)
      const opened = await openEditorFile(id)
      expect(urls[0]).toMatch(/\/rooms\/0b0b0b0b-1111-4222-8333-444455556666$/)
      expect(opened.room).toBeDefined()
      expect(opened.file.pages()).toHaveLength(1)
      opened.close()
    } finally {
      delete roomSockets.create
    }
  })
})
