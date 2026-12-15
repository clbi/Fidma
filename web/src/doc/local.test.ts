import 'fake-indexeddb/auto'
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FileVersionError } from './file.ts'
import { localDbName, openLocalFile } from './local.ts'
import { DOC_KEYS, SCHEMA_VERSION } from './schema.ts'
import { IndexeddbPersistence } from 'y-indexeddb'

describe('local persistence', () => {
  test('a file reloads from IndexedDB', async () => {
    const first = await openLocalFile('reload')
    expect(first.restored).toBe(false)
    const file = first.file
    file.transact(() => {
      file.ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION)
      const page = file.addPage({ name: 'Offline page' })
      file.addNode('rectangle', { parentId: page.id }, { name: 'Box' })
    })
    await first.close()

    const second = await openLocalFile('reload')
    expect(second.restored).toBe(true)
    const [page] = second.file.pages()
    expect(page.name).toBe('Offline page')
    expect(second.file.children(page.id).map((n) => n.name)).toEqual(['Box'])
    await second.close()
  })

  test('clear deletes the stored copy', async () => {
    const opened = await openLocalFile('clear')
    opened.file.addPage()
    await opened.clear()
    const again = await openLocalFile('clear')
    expect(again.restored).toBe(false)
    await again.close()
  })

  test('refuses a stored file from a newer schema', async () => {
    const ydoc = new Y.Doc()
    const store = new IndexeddbPersistence(localDbName('newer'), ydoc)
    await store.whenSynced
    ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION + 1)
    await store.destroy()
    await expect(openLocalFile('newer')).rejects.toBeInstanceOf(FileVersionError)
  })
})
