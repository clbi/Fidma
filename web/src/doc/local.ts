/**
 * Local persistence of file documents in IndexedDB (D-02), so a file that was
 * open reloads offline and unsent edits survive a page reload. The room
 * connection (D-03) syncs the same Y.Doc with the server; Yjs merges both.
 */
import { IndexeddbPersistence } from 'y-indexeddb'
import { FileDoc } from './file.ts'

/** Name of the IndexedDB database that holds one file. */
export function localDbName(fileId: string): string {
  return `fidma-file-${fileId}`
}

export interface LocalFile {
  file: FileDoc
  /** True when IndexedDB had content for this file. */
  restored: boolean
  /** Stops persisting and releases the FileDoc. Stored data is kept. */
  close(): Promise<void>
  /** Deletes the stored copy, for example after the file was deleted on the server. */
  clear(): Promise<void>
}

/**
 * Opens a file from IndexedDB and keeps storing every change to it. A file
 * not stored yet opens empty; it fills when the room syncs. Never call
 * FileDoc.create on an opened file: see its comment.
 */
export async function openLocalFile(fileId: string): Promise<LocalFile> {
  const file = new FileDoc()
  const persistence = new IndexeddbPersistence(localDbName(fileId), file.ydoc)
  await persistence.whenSynced
  try {
    file.checkVersion()
  } catch (err) {
    file.destroy()
    await persistence.destroy()
    throw err
  }
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    file.destroy()
    await persistence.destroy()
  }
  return {
    file,
    restored: file.ydoc.store.clients.size > 0,
    close,
    async clear() {
      closed = true
      file.destroy()
      await persistence.clearData()
    },
  }
}
