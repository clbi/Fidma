/**
 * Opens a file for the editor. A file the server knows (F-07) is kept in
 * IndexedDB for offline reload and joins the file's room (D-03), which syncs
 * it with the server and other people. Any other id is a file that lives only
 * in this browser: IndexedDB when it is there, memory otherwise. A local file
 * with no pages gets its first page; a server file gets it from the room.
 */
import { api } from '../api/client.ts'
import { FileDoc } from '../doc/file.ts'
import { openLocalFile } from '../doc/local.ts'
import { RoomClient, roomUrl, type RoomState } from '../doc/room.ts'
import { DOC_KEYS, SCHEMA_VERSION } from '../doc/schema.ts'

/** The parts of a room the editor uses; RoomClient implements it. */
export interface EditorRoom {
  readonly current: RoomState
  onState(listener: (state: RoomState) => void): () => void
}

export interface OpenFile {
  file: FileDoc
  /** The file's room; absent for a file that lives only in this browser. */
  room?: EditorRoom
  close: () => void
}

export type FileOpener = (fileId: string) => Promise<OpenFile>

export interface FileOpenerOptions {
  /** Whether the server has a file with this id; false when it cannot tell. */
  isServerFile?: (fileId: string) => Promise<boolean>
  /** Opens the IndexedDB copy, or a memory doc when IndexedDB is missing. */
  openStored?: (fileId: string) => Promise<{ file: FileDoc; close: () => void }>
  /** Joins the room of a server file. */
  joinRoom?: (fileId: string, file: FileDoc) => EditorRoom & { destroy(): void }
  /** How long to wait for the first sync of a server file with no local copy. */
  syncTimeout?: number
}

interface Opened {
  file: FileDoc
  room?: EditorRoom
  close: () => void
}

interface Shared {
  opened: Promise<Opened>
  users: number
}

/** Creates a file opener; the editor uses openEditorFile, tests pass fakes. */
export function createFileOpener(options: FileOpenerOptions = {}): FileOpener {
  const isServerFile = options.isServerFile ?? serverHasFile
  const openStored = options.openStored ?? openStoredFile
  const joinRoom = options.joinRoom ?? joinFileRoom
  const syncTimeout = options.syncTimeout ?? 10_000

  async function openFresh(fileId: string): Promise<Opened> {
    const [stored, onServer] = await Promise.all([openStored(fileId), isServerFile(fileId)])
    if (!onServer) {
      seedIfEmpty(stored.file)
      return stored
    }
    const room = joinRoom(fileId, stored.file)
    const close = () => {
      room.destroy()
      stored.close()
    }
    // With no local copy there is nothing to show before the first sync.
    if (stored.file.pages().length === 0) {
      try {
        await firstSync(room, syncTimeout)
      } catch (err) {
        close()
        throw err
      }
    }
    return { file: stored.file, room, close }
  }

  /**
   * Open files by id. React mounts the editor twice in development, and the
   * second mount must get the same FileDoc, or both would seed an empty file.
   */
  const shared = new Map<string, Shared>()

  return async (fileId) => {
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
      room: opened.room,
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
}

export const openEditorFile: FileOpener = createFileOpener()

/** Resolves once the room has synced and the file has its first page. */
function firstSync(room: EditorRoom, timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let stop = () => {}
    const timer = setTimeout(() => {
      stop()
      reject(new Error('the server did not answer; try again when you are online'))
    }, timeout)
    const check = (state: RoomState) => {
      if (state.status !== 'synced') return
      clearTimeout(timer)
      stop()
      resolve()
    }
    stop = room.onState(check)
    check(room.current)
  })
}

async function serverHasFile(fileId: string): Promise<boolean> {
  try {
    const { response } = await api.GET('/files/{fileId}', { params: { path: { fileId } } })
    return response.ok
  } catch {
    // No server (offline or a static preview): the file can only be local.
    return false
  }
}

async function openStoredFile(fileId: string): Promise<{ file: FileDoc; close: () => void }> {
  if (typeof indexedDB === 'undefined') {
    const file = new FileDoc()
    return { file, close: () => file.destroy() }
  }
  const local = await openLocalFile(fileId)
  return { file: local.file, close: () => void local.close() }
}

function joinFileRoom(fileId: string, file: FileDoc): RoomClient {
  const room = new RoomClient({ url: roomUrl(fileId), file })
  room.connect()
  return room
}

/** Gives an empty file its first page. */
export function seedIfEmpty(file: FileDoc): void {
  if (file.pages().length > 0) return
  file.transact(() => {
    file.ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION)
    file.addPage({ name: 'Page 1' })
  })
}
