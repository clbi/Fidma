// Team libraries (S-06).
//
// A file publishes its components (and component sets), styles and
// variables; the server keeps the latest publish. Another file enables the
// library by storing a LibrarySnapshot in its `libraries` record map. The
// snapshot is a copy, so the file keeps working when the library changes or
// goes away; an update replaces the snapshot with the newer publish.
//
// Instances of library components carry `componentFileId` (S-01), and styles
// and variables are looked up in enabled libraries after the file's own
// (S-05), so enabling is all it takes for them to show.
import type { FileDoc } from '../file.ts'
import type { FidmaNode, LibrarySnapshot, NodeId, SceneNode } from '../schema.ts'
import { INSTANCE_PATH_SEPARATOR } from '../schema.ts'

/** What a file publishes: the fields of a LibrarySnapshot that hold content. */
export type LibraryContent = Pick<LibrarySnapshot, 'nodes' | 'styles' | 'variables' | 'variableCollections'>

/** The library as the server lists it (LibrarySummary). */
export interface LibraryInfo {
  fileId: string
  name: string
  description?: string
  version: number
  publishedAt: string
  publishedByName: string
  components: number
  styles: number
  variables: number
}

const isComponentRoot = (n: FidmaNode | null): boolean => n?.type === 'component' || n?.type === 'component-set'

/**
 * The content a file publishes as library `fileId`: every component and
 * component set with the nodes under it, and the file's own styles,
 * variables and collections. Instances inside components that point at the
 * file's own components get `componentFileId: fileId`, so they resolve in the
 * files that enable the library.
 */
export function libraryContent(file: FileDoc, fileId: string): LibraryContent {
  const children = new Map<NodeId, NodeId[]>()
  const roots: NodeId[] = []
  for (const id of file.storedIds()) {
    if (id.includes(INSTANCE_PATH_SEPARATOR)) continue
    const node = file.storedNode(id)
    if (!node) continue
    if (node.parentId) {
      const list = children.get(node.parentId)
      if (list) list.push(id)
      else children.set(node.parentId, [id])
    }
    if (isComponentRoot(node) && !(node.parentId && insideComponent(file, node.parentId))) roots.push(id)
  }
  const nodes: SceneNode[] = []
  const visit = (id: NodeId) => {
    const node = file.storedNode(id)
    if (!node || node.type === 'page') return
    const copy = { ...node } as SceneNode
    if (copy.type === 'instance' && copy.componentFileId === null) copy.componentFileId = fileId
    nodes.push(copy)
    for (const child of children.get(id) ?? []) visit(child)
  }
  for (const id of roots.sort()) visit(id)
  return {
    nodes,
    styles: file.records('styles'),
    variables: file.records('variables'),
    variableCollections: file.records('variableCollections'),
  }
}

function insideComponent(file: FileDoc, id: NodeId): boolean {
  for (let n = file.storedNode(id); n; n = n.parentId ? file.storedNode(n.parentId) : null) {
    if (isComponentRoot(n)) return true
  }
  return false
}

/** Whether the file has anything to publish. */
export function hasPublishableContent(content: LibraryContent): boolean {
  return content.nodes.some(isComponentRoot) || content.styles.length > 0 || content.variables.length > 0
}

/** The snapshot a file stores when it enables (or updates) a library. */
export function toSnapshot(info: LibraryInfo, content: LibraryContent): LibrarySnapshot {
  return {
    id: info.fileId,
    name: info.name,
    version: info.version,
    publishedAt: info.publishedAt,
    nodes: content.nodes,
    styles: content.styles,
    variables: content.variables,
    variableCollections: content.variableCollections,
  }
}

/** Enables a library in the file, or updates it to this publish. */
export function enableLibrary(file: FileDoc, snapshot: LibrarySnapshot): void {
  file.putRecord('libraries', snapshot)
}

/**
 * Disables a library. Instances of its components and references to its
 * styles and variables stay, but show nothing from it until it is enabled
 * again; usesOf counts them first.
 */
export function disableLibrary(file: FileDoc, fileId: string): void {
  file.removeRecord('libraries', fileId)
}

/** Enabled libraries, by name. */
export function enabledLibraries(file: FileDoc): LibrarySnapshot[] {
  return file.records('libraries').sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
}

/** Enabled libraries that have a newer publish on the server. */
export function librariesWithUpdates(file: FileDoc, published: readonly LibraryInfo[]): LibraryInfo[] {
  return published.filter((info) => {
    const snapshot = file.record('libraries', info.fileId)
    return snapshot !== null && info.version > snapshot.version
  })
}

/** Nodes of the file that use the library: instances of its components and references to its styles and variables. */
export function usesOf(file: FileDoc, fileId: string): number {
  const snapshot = file.record('libraries', fileId)
  if (!snapshot) return 0
  const ids = new Set<string>([...snapshot.styles.map((s) => s.id), ...snapshot.variables.map((v) => v.id)])
  let count = 0
  for (const id of file.storedIds()) {
    const node = file.storedNode(id) as (FidmaNode & Record<string, unknown>) | null
    if (!node) continue
    if (node.type === 'instance' && node.componentFileId === fileId) {
      count++
      continue
    }
    if (ids.size > 0 && referencesAny(node, ids)) count++
  }
  return count
}

function referencesAny(node: Record<string, unknown>, ids: Set<string>): boolean {
  for (const key of ['fillStyleId', 'strokeStyleId', 'effectStyleId', 'textStyleId', 'gridStyleId']) {
    const v = node[key]
    if (typeof v === 'string' && ids.has(v)) return true
  }
  const bound = node.boundVariables
  if (bound && typeof bound === 'object') {
    for (const v of Object.values(bound as Record<string, unknown>)) {
      if (typeof v === 'string' && ids.has(v)) return true
    }
  }
  return false
}

/** The library's components and component sets that place an instance: sets show once, with their first variant. */
export function libraryComponents(snapshot: LibrarySnapshot): Array<{ id: NodeId; name: string; description: string }> {
  const out: Array<{ id: NodeId; name: string; description: string }> = []
  const byParent = new Map<NodeId, SceneNode[]>()
  for (const n of snapshot.nodes) {
    if (n.type !== 'component' || !n.parentId) continue
    const list = byParent.get(n.parentId)
    if (list) list.push(n)
    else byParent.set(n.parentId, [n])
  }
  const sets = new Set(snapshot.nodes.filter((n) => n.type === 'component-set').map((n) => n.id))
  for (const n of snapshot.nodes) {
    if (n.type === 'component-set') {
      const first = (byParent.get(n.id) ?? []).sort((a, b) => (a.index < b.index ? -1 : a.index > b.index ? 1 : 0))[0]
      if (first) out.push({ id: first.id, name: n.name, description: n.description })
    } else if (n.type === 'component' && !(n.parentId && sets.has(n.parentId))) {
      out.push({ id: n.id, name: n.name, description: n.description })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
}
