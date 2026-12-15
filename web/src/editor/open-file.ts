/**
 * Opens a file for the editor. Until the files API (F-07) and the room
 * (D-03) exist, files live only in this browser: IndexedDB when it is there,
 * memory otherwise. A file with no pages gets one, with a few shapes to try
 * selection on, until the shape tools (E-04) land.
 */
import { FileDoc } from '../doc/file.ts'
import { openLocalFile } from '../doc/local.ts'
import { DOC_KEYS, SCHEMA_VERSION, solid } from '../doc/schema.ts'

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

/** Gives an empty file its first page and sample shapes. */
export function seedIfEmpty(file: FileDoc): void {
  if (file.pages().length > 0) return
  // The page in its own transaction: the tree is derived after each one.
  const page = file.transact(() => {
    file.ydoc.getMap(DOC_KEYS.meta).set('schemaVersion', SCHEMA_VERSION)
    return file.addPage({ name: 'Page 1' })
  })
  // A frame enters the tree when its transaction ends, so its children follow in the next one.
  const frame = file.addNode('frame', { parentId: page.id }, { name: 'Frame', x: 80, y: 80, width: 360, height: 240 })
  file.transact(() => {
    file.addNode('rectangle', { parentId: frame.id }, {
      name: 'Card', x: 24, y: 24, width: 140, height: 96, cornerRadius: 8,
      fills: [solid({ r: 0.05, g: 0.6, b: 1, a: 1 })],
    })
    file.addNode('ellipse', { parentId: frame.id }, {
      name: 'Dot', x: 200, y: 120, width: 80, height: 80,
      fills: [solid({ r: 1, g: 0.75, b: 0.2, a: 1 })],
    })
    file.addNode('rectangle', { parentId: page.id }, {
      name: 'Rectangle', x: 520, y: 120, width: 160, height: 120, rotation: 15,
      fills: [solid({ r: 0.55, g: 0.35, b: 0.95, a: 1 })],
    })
    file.addNode('ellipse', { parentId: page.id }, { name: 'Ellipse', x: 560, y: 320, width: 120, height: 120 })
  })
}
