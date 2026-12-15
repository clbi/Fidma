/**
 * Clipboard (D-06): copy, cut and paste of nodes inside a file and between
 * files, through the system clipboard.
 *
 * Copied nodes travel as JSON inside text/html (browsers only let pages put
 * text/plain, text/html and image/png on the clipboard), so they survive a
 * trip through another tab or window of Fidma. Pasting SVG text turns it
 * into vectors (svg.ts).
 */
import type { FileDoc } from './file.ts'
import {
  SCHEMA_VERSION,
  canHaveChildren,
  indexesBetween,
  newNodeId,
  normalizeNode,
  type NodeId,
  type SceneNode,
} from './schema.ts'
import { parseSvg } from './svg.ts'

/** What is on the clipboard: whole subtrees of scene nodes. */
export interface ClipboardData {
  fidma: 1
  schemaVersion: number
  /** The file the nodes were copied from, so paste can tell "same file". */
  sourceFileId: string | null
  /** The parent the roots were copied from, for paste in place. */
  sourceParentId: NodeId | null
  /** Ids of the copied roots, in sibling order. */
  roots: NodeId[]
  /** Every copied node, roots first, parents before children. */
  nodes: SceneNode[]
}

/** Where pasted nodes go. */
export interface PasteTarget {
  /** A page or container. */
  parentId: NodeId
  /** Position among its children; default on top (last). */
  position?: number
  /** Added to the roots' x and y. */
  offset?: { x: number; y: number }
}

/**
 * Copies nodes with everything under them. A selected node inside another
 * selected node is copied once, with its ancestor. Roots keep their order in
 * the tree.
 */
export function copyNodes(file: FileDoc, ids: readonly NodeId[], sourceFileId: string | null = null): ClipboardData {
  const selected = new Set(ids.filter((id) => file.node(id) && file.node(id)!.type !== 'page'))
  const roots: NodeId[] = []
  for (const id of selected) {
    let parent = file.parentOf(id)
    let covered = false
    while (parent !== null) {
      if (selected.has(parent)) {
        covered = true
        break
      }
      parent = file.parentOf(parent)
    }
    if (!covered) roots.push(id)
  }
  const order = treeOrder(file)
  roots.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))

  const nodes: SceneNode[] = []
  for (const root of roots) {
    // The content of an instance is derived from its main component (S-01): copy the instance only.
    const walk = (id: NodeId) => {
      const node = file.node(id) as SceneNode
      nodes.push(structuredClone({ ...node, parentId: id === root ? file.parentOf(id) : node.parentId }) as SceneNode)
      if (node.type === 'instance') return
      for (const child of file.children(id)) walk(child.id)
    }
    walk(root)
  }
  const parents = new Set(roots.map((id) => file.parentOf(id)))
  return {
    fidma: 1,
    schemaVersion: SCHEMA_VERSION,
    sourceFileId,
    sourceParentId: parents.size === 1 ? [...parents][0] : null,
    roots,
    nodes,
  }
}

/** Copies, then deletes the copied nodes, as one transaction. */
export function cutNodes(file: FileDoc, ids: readonly NodeId[], sourceFileId: string | null = null): ClipboardData {
  const data = copyNodes(file, ids, sourceFileId)
  file.transact(() => {
    for (const id of data.roots) file.remove(id)
  })
  return data
}

/**
 * Pastes clipboard nodes under a target with new ids, as one transaction.
 * Returns the ids of the new roots, in order.
 */
export function pasteNodes(file: FileDoc, data: ClipboardData, target: PasteTarget): NodeId[] {
  const parent = file.node(target.parentId)
  if (!parent || !canHaveChildren(parent.type)) throw new Error(`cannot paste into ${target.parentId}`)
  if (data.roots.length === 0) return []

  const ids = new Map<NodeId, NodeId>()
  for (const node of data.nodes) ids.set(node.id, newNodeId())
  const rootSet = new Set(data.roots)

  const siblings = file.children(target.parentId).map((n) => n.index)
  const position = Math.min(Math.max(target.position ?? siblings.length, 0), siblings.length)
  const indexes = indexesBetween(
    position > 0 ? siblings[position - 1] : null,
    position < siblings.length ? siblings[position] : null,
    data.roots.length,
  )
  const rootIndex = new Map(data.roots.map((id, i) => [id, indexes[i]]))
  const dx = target.offset?.x ?? 0
  const dy = target.offset?.y ?? 0

  const nodes: SceneNode[] = []
  for (const source of data.nodes) {
    const isRoot = rootSet.has(source.id)
    const parentId = isRoot ? target.parentId : ids.get(source.parentId ?? '')
    if (!parentId) continue // A child whose parent was not copied: malformed data.
    const record: Record<string, unknown> = {
      ...structuredClone(source),
      id: ids.get(source.id)!,
      parentId,
      index: isRoot ? rootIndex.get(source.id)! : source.index,
    }
    if (isRoot) {
      record.x = (source.x ?? 0) + dx
      record.y = (source.y ?? 0) + dy
    }
    // An instance of a component copied along points to the copy.
    if (source.type === 'instance' && source.componentFileId === null && ids.has(source.componentId)) {
      record.componentId = ids.get(source.componentId)
    }
    const node = normalizeNode(record)
    if (node && node.type !== 'page') nodes.push(node)
  }
  file.insertNodes(nodes)
  return data.roots.map((id) => ids.get(id)!).filter((id) => file.has(id))
}

/**
 * Paste in place: under the parent the nodes were copied from when it is in
 * this file, else on `fallbackParentId`, at the same coordinates.
 */
export function pasteInPlace(file: FileDoc, data: ClipboardData, fallbackParentId: NodeId, sourceFileId: string | null = null): NodeId[] {
  const sameFile = data.sourceFileId === sourceFileId
  const parentId =
    sameFile && data.sourceParentId && file.node(data.sourceParentId) && file.tree().parentOf.has(data.sourceParentId)
      ? data.sourceParentId
      : sameFile && data.sourceParentId && file.tree().pages.includes(data.sourceParentId)
        ? data.sourceParentId
        : fallbackParentId
  return pasteNodes(file, data, { parentId })
}

function treeOrder(file: FileDoc): Map<NodeId, number> {
  const order = new Map<NodeId, number>()
  for (const page of file.tree().pages) for (const id of file.subtree(page)) order.set(id, order.size)
  return order
}

// ---------------------------------------------------------------------------
// System clipboard
// ---------------------------------------------------------------------------

const MARKER = 'data-fidma-clipboard'

/** Encodes clipboard data as HTML that survives the system clipboard. */
export function encodeClipboardHtml(data: ClipboardData): string {
  const json = JSON.stringify(data)
  const base64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)))
  return `<meta charset="utf-8"><span ${MARKER}="${base64}"></span>`
}

/** Reads clipboard data from HTML written by encodeClipboardHtml; null otherwise. */
export function decodeClipboardHtml(html: string): ClipboardData | null {
  const match = new RegExp(`${MARKER}="([A-Za-z0-9+/=]*)"`).exec(html)
  if (!match) return null
  try {
    const bytes = Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0))
    const data = JSON.parse(new TextDecoder().decode(bytes)) as ClipboardData
    if (data.fidma !== 1 || !Array.isArray(data.nodes) || !Array.isArray(data.roots)) return null
    if (data.schemaVersion > SCHEMA_VERSION) return null
    return data
  } catch {
    return null
  }
}

/** A short text version of the copy, for pasting into other apps. */
function plainText(data: ClipboardData): string {
  const byId = new Map(data.nodes.map((n) => [n.id, n]))
  return data.roots.map((id) => byId.get(id)?.name || byId.get(id)?.type || '').join('\n')
}

/** Puts clipboard data on a copy or cut event (call preventDefault yourself). */
export function writeToDataTransfer(dt: DataTransfer, data: ClipboardData): void {
  dt.setData('text/html', encodeClipboardHtml(data))
  dt.setData('text/plain', plainText(data))
}

/**
 * Reads what a paste event carries: Fidma nodes, or SVG text turned into
 * vectors. Null when it holds neither.
 */
export function readFromDataTransfer(dt: DataTransfer): ClipboardData | null {
  const html = dt.getData('text/html')
  const fromHtml = html ? decodeClipboardHtml(html) : null
  if (fromHtml) return fromHtml
  const text = dt.getData('image/svg+xml') || dt.getData('text/plain')
  if (text && /<svg[\s>]/i.test(text)) return parseSvg(text)
  return null
}
