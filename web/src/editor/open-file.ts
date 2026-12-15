/**
 * Opens a file for the editor. Every file is kept in this browser's
 * IndexedDB (memory when there is none). A file of the server (its id is a
 * UUID, from the file browser) also joins its room (D-03), which syncs it
 * with the server and other people. A file with no pages gets its first
 * page; a server file only after its room synced, or when it cannot be
 * reached, so it never gets a second first page.
 */
import { FileDoc } from '../doc/file.ts'
import { openLocalFile } from '../doc/local.ts'
import { RoomClient, roomUrl, type RoomSocket } from '../doc/room.ts'
import { DOC_KEYS, SCHEMA_VERSION } from '../doc/schema.ts'
import { Presence } from './presence.ts'

export interface OpenFile {
  file: FileDoc
  /** The file's room, for files of the server. */
  room?: RoomClient
  /** Who else is in the file's room (K-01). */
  presence?: Presence
  close: () => void
}

export type FileOpener = (fileId: string) => Promise<OpenFile>

interface Shared {
  opened: Promise<Omit<OpenFile, 'close'> & { close: () => void }>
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
    room: opened.room,
    presence: opened.presence,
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

const SERVER_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether a file id names a file of the server (a UUID) rather than one only in this browser. */
export function isServerFile(fileId: string): boolean {
  return SERVER_FILE.test(fileId)
}

/** How long to wait for a room to sync before showing a file that is still empty. */
export const SYNC_WAIT_MS = 5000

/** For tests: how rooms connect. */
export const roomSockets: { create?: (url: string) => RoomSocket } = {}

async function openFresh(fileId: string): Promise<OpenFile> {
  let file: FileDoc
  let closeLocal: () => void
  if (typeof indexedDB === 'undefined') {
    file = new FileDoc()
    closeLocal = () => file.destroy()
  } else {
    const local = await openLocalFile(fileId)
    file = local.file
    closeLocal = () => void local.close()
  }
  const canConnect = typeof WebSocket !== 'undefined' || roomSockets.create !== undefined
  if (!isServerFile(fileId) || !canConnect) {
    seedIfEmpty(file)
    return { file, close: closeLocal }
  }
  const room = new RoomClient({ url: roomUrl(fileId), file, createSocket: roomSockets.create })
  room.connect()
  if (file.pages().length === 0) await firstSync(room)
  if (!room.current.readOnly) seedIfEmpty(file)
  const presence = new Presence(room)
  return {
    file,
    room,
    presence,
    close: () => {
      presence.destroy()
      room.destroy()
      closeLocal()
    },
  }
}

/** Resolves when the room synced, went offline, or after SYNC_WAIT_MS. */
function firstSync(room: RoomClient): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const timer = setTimeout(done, SYNC_WAIT_MS)
    const stop = room.onState((state) => {
      if (state.status === 'synced' || state.status === 'offline' || state.status === 'closed') done()
    })
  })
}

/** Gives an empty file its first page. */
export function seedIfEmpty(file: FileDoc): void {
  if (file.pages().length > 0) return
  file.transact(() => {
    file.ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION)
    file.addPage({ name: 'Page 1' })
  })
}
