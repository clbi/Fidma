/**
 * Version history in the client (D-07): load a version for preview and
 * restore it into the live file.
 *
 * The server keeps versions as bundles of Yjs updates (see the
 * getFileVersionContent operation). A version is previewed in its own
 * FileDoc, apart from the live one. Restoring writes the difference into
 * the live document as an ordinary edit by this person: everyone in the
 * room sees it, and it can be undone.
 */
import * as Y from 'yjs'
import { api, throwIfError, type Schemas } from '../api/client.ts'
import { FileDoc } from './file.ts'
import { DOC_KEYS, RECORD_KEYS } from './schema.ts'

export type FileVersion = Schemas['FileVersion']

/** Splits a version bundle into its Yjs updates. */
export function decodeBundle(bundle: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength)
  let at = 0
  while (at < bundle.length) {
    if (at + 4 > bundle.length) throw new Error('truncated version bundle')
    const n = view.getUint32(at)
    at += 4
    if (at + n > bundle.length) throw new Error('truncated version bundle')
    out.push(bundle.subarray(at, at + n))
    at += n
  }
  return out
}

/** Encodes Yjs updates as a version bundle (tests, export). */
export function encodeBundle(updates: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(updates.reduce((n, u) => n + 4 + u.length, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const u of updates) {
    view.setUint32(at, u.length)
    out.set(u, at + 4)
    at += 4 + u.length
  }
  return out
}

/** The file as it was at a version, in a FileDoc of its own. */
export function decodeVersion(bundle: Uint8Array): FileDoc {
  const doc = new Y.Doc()
  doc.transact(() => {
    for (const update of decodeBundle(bundle)) Y.applyUpdate(doc, update)
  })
  return new FileDoc(doc)
}

/**
 * Makes the live file equal to `version`, as one transaction made through
 * the live FileDoc (so it is one undo step). Nodes the version lacks are
 * deleted, nodes it has are added or have their fields set, and the page
 * list, file settings and records (styles, variables, libraries) are copied. Returns whether anything changed.
 */
export function restoreVersion(file: FileDoc, version: FileDoc): boolean {
  const live = file.ydoc
  const from = version.ydoc
  const liveNodes = live.getMap<Y.Map<unknown>>(DOC_KEYS.nodes)
  const fromNodes = from.getMap<Y.Map<unknown>>(DOC_KEYS.nodes)
  const livePages = live.getArray<string>(DOC_KEYS.pages)
  const fromPages = from.getArray<string>(DOC_KEYS.pages)
  const liveMeta = live.getMap<unknown>(DOC_KEYS.meta)
  const fromMeta = from.getMap<unknown>(DOC_KEYS.meta)
  let changed = false

  file.transact(() => {
    for (const id of [...liveNodes.keys()]) {
      if (!fromNodes.has(id)) {
        liveNodes.delete(id)
        changed = true
      }
    }
    for (const [id, source] of fromNodes) {
      if (!(source instanceof Y.Map)) continue
      let target = liveNodes.get(id)
      if (!(target instanceof Y.Map)) {
        target = new Y.Map<unknown>()
        for (const [k, v] of source) target.set(k, clone(v))
        liveNodes.set(id, target)
        changed = true
        continue
      }
      if (copyMap(source, target)) changed = true
    }
    if (copyMap(fromMeta, liveMeta)) changed = true
    for (const key of RECORD_KEYS) {
      if (copyMap(from.getMap<unknown>(DOC_KEYS[key]), live.getMap<unknown>(DOC_KEYS[key]))) changed = true
    }
    const pages = fromPages.toArray()
    if (JSON.stringify(pages) !== JSON.stringify(livePages.toArray())) {
      livePages.delete(0, livePages.length)
      livePages.insert(0, pages)
      changed = true
    }
  })
  return changed
}

/** Makes `target` hold the same keys and values as `source`. */
function copyMap(source: Y.Map<unknown>, target: Y.Map<unknown>): boolean {
  let changed = false
  for (const key of [...target.keys()]) {
    if (!source.has(key)) {
      target.delete(key)
      changed = true
    }
  }
  for (const [key, value] of source) {
    if (JSON.stringify(target.get(key)) !== JSON.stringify(value)) {
      target.set(key, clone(value))
      changed = true
    }
  }
  return changed
}

function clone<T>(value: T): T {
  return typeof value === 'object' && value !== null ? (JSON.parse(JSON.stringify(value)) as T) : value
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

/** Versions of a file, newest first. */
export async function listVersions(fileId: string, limit = 50): Promise<FileVersion[]> {
  return throwIfError(await api.GET('/files/{fileId}/versions', { params: { path: { fileId }, query: { limit } } }))
}

/** Saves the file's stored state as a named version. */
export async function saveVersion(fileId: string, name: string): Promise<FileVersion> {
  return throwIfError(await api.POST('/files/{fileId}/versions', { params: { path: { fileId } }, body: { name } }))
}

/** Names a version; a named checkpoint becomes a named version. */
export async function renameVersion(fileId: string, versionId: number, name: string): Promise<FileVersion> {
  return throwIfError(
    await api.PATCH('/files/{fileId}/versions/{versionId}', { params: { path: { fileId, versionId } }, body: { name } }),
  )
}

/** Deletes a named version. */
export async function deleteVersion(fileId: string, versionId: number): Promise<void> {
  throwIfError(await api.DELETE('/files/{fileId}/versions/{versionId}', { params: { path: { fileId, versionId } } }))
}

/** Loads a version for preview. */
export async function loadVersion(fileId: string, versionId: number): Promise<FileDoc> {
  const res = await api.GET('/files/{fileId}/versions/{versionId}/content', {
    params: { path: { fileId, versionId } },
    parseAs: 'arrayBuffer',
  })
  return decodeVersion(new Uint8Array(throwIfError(res) as ArrayBuffer))
}

/**
 * Restores a version: saves the current state as a named version first, so
 * the restore can itself be undone from the history, then writes the
 * version into the live file.
 */
export async function restoreFromServer(file: FileDoc, fileId: string, version: FileVersion, label: string): Promise<boolean> {
  const target = await loadVersion(fileId, version.id)
  await saveVersion(fileId, label)
  return restoreVersion(file, target)
}
