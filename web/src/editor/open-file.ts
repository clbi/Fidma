/**
 * Opens a file for the editor. Until the files API (F-07) and the room
 * (D-03) exist, files live only in this browser: IndexedDB when it is there,
 * memory otherwise. A file with no pages gets its first page.
 */
import { FileDoc } from '../doc/file.ts'
import { openLocalFile } from '../doc/local.ts'
import { DOC_KEYS, SCHEMA_VERSION } from '../doc/schema.ts'

export interface OpenFile {
  file: FileDoc
  close: () => void
}

export type FileOpener = (fileId: string) => Promise<OpenFile>

interface Shared {
  opened: Promise<{ file: FileDoc; close: () => void }>
  users: number
}

/**
 * Open files by id. React mounts the editor twice in development, and the
 * second mount must get the same FileDoc, or both would seed an empty file.
 */
const shared = new Map<string, Shared>()

export const openEditorFile: FileOpener = async (fileId) => {
  let entry = shared.get(fileId)
  if (!entry) {
    entry = { opened: openFresh(fileId), users: 0 }
    shared.set(fileId, entry)
  }
  entry.users++
  const current = entry
  const opened = await current.opened.catch((err: unknown) => {
    if (shared.get(fileId) === current) shared.delete(fileId)
    throw err
  })
  let closed = false
  return {
    file: opened.file,
    close: () => {
      if (closed) return
      closed = true
      current.users--
      // Close a moment later, so an immediate remount reuses the open file.
      setTimeout(() => {
        if (current.users > 0 || shared.get(fileId) !== current) return
        shared.delete(fileId)
        opened.close()
      }, 0)
    },
  }
}

async function openFresh(fileId: string): Promise<{ file: FileDoc; close: () => void }> {
  if (typeof indexedDB === 'undefined') {
    const file = new FileDoc()
    seedIfEmpty(file)
    return { file, close: () => file.destroy() }
  }
  const local = await openLocalFile(fileId)
  seedIfEmpty(local.file)
  return { file: local.file, close: () => void local.close() }
}

/** Gives an empty file its first page. */
export function seedIfEmpty(file: FileDoc): void {
  if (file.pages().length > 0) return
  file.transact(() => {
    file.ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION)
    file.addPage({ name: 'Page 1' })
  })
}
