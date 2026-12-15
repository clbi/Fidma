/**
 * Copy, cut and paste of layers through the system clipboard (D-06 in the
 * editor). Listens to the document's copy, cut and paste events, so the
 * browser's own shortcuts and menu items work; events aimed at a text field
 * (including the text editor's hidden textarea) are left alone.
 *
 * Paste puts the nodes on the current page, or into the one selected frame.
 * Pasted into the place they were copied from, they keep their position when
 * it is in view; elsewhere they are centred in the view or in the frame.
 * Paste in place (Mod+Shift+V) uses the last copy made in this tab, since
 * browsers paste plain text on that shortcut.
 */
import type { Rect } from '../canvas'
import {
  copyNodes,
  cutNodes,
  pasteInPlace,
  pasteNodes,
  readFromDataTransfer,
  writeToDataTransfer,
  type ClipboardData,
} from '../doc/clipboard.ts'
import type { FileDoc } from '../doc/file.ts'
import { canHaveChildren, type NodeId } from '../doc/schema.ts'
import type { Selection } from './selection.ts'

export interface ClipboardBindingOptions {
  file: FileDoc
  /** Id of the open file, so paste can tell a copy from this file. */
  fileId: string | null
  selection: Selection
  pageId: () => NodeId
  /** The world rect on screen. */
  visible: () => Rect
  /** True while edits are not allowed (view-only file). */
  readOnly?: () => boolean
  /** True while a mode owns the keyboard, such as text editing. */
  busy?: () => boolean
}

/** Last copy made in this tab, shared by every open file for paste in place. */
let lastCopy: ClipboardData | null = null

export interface ClipboardBinding {
  /** Pastes the last copy of this tab at its original coordinates. */
  pasteInPlace(): NodeId[]
  dispose(): void
}

export function bindClipboard(target: Document | HTMLElement, options: ClipboardBindingOptions): ClipboardBinding {
  const { file, fileId, selection } = options
  const readOnly = () => options.readOnly?.() ?? false
  const ignored = (event: ClipboardEvent) =>
    event.defaultPrevented || isEditableTarget(event.target) || (options.busy?.() ?? false) || !event.clipboardData

  const onCopy = (event: Event) => {
    const e = event as ClipboardEvent
    if (ignored(e) || selection.size === 0) return
    const data = copyNodes(file, selection.list, fileId)
    if (data.roots.length === 0) return
    lastCopy = data
    writeToDataTransfer(e.clipboardData!, data)
    e.preventDefault()
  }

  const onCut = (event: Event) => {
    const e = event as ClipboardEvent
    if (ignored(e) || selection.size === 0) return
    if (readOnly()) {
      onCopy(event)
      return
    }
    const ids = selection.list.filter((id) => file.has(id))
    const data = cutNodes(file, ids, fileId)
    if (data.roots.length === 0) return
    lastCopy = data
    selection.clear()
    writeToDataTransfer(e.clipboardData!, data)
    e.preventDefault()
  }

  const onPaste = (event: Event) => {
    const e = event as ClipboardEvent
    if (ignored(e) || readOnly()) return
    const data = readFromDataTransfer(e.clipboardData!)
    if (!data) return
    e.preventDefault()
    const ids = paste(data)
    if (ids.length > 0) selection.set(ids)
  }

  function paste(data: ClipboardData): NodeId[] {
    const parentId = pasteParent(file, selection, options.pageId(), data, fileId)
    const bounds = rootBounds(data)
    let offset = { x: 0, y: 0 }
    if (bounds) {
      const sameSpot = data.sourceFileId === fileId && data.sourceParentId === parentId
      if (parentId === options.pageId()) {
        if (!(sameSpot && intersects(bounds, options.visible()))) offset = centreOn(bounds, options.visible())
      } else if (!sameSpot) {
        const frame = file.node(parentId) as { width?: number; height?: number } | null
        const inner = { minX: 0, minY: 0, maxX: frame?.width ?? 0, maxY: frame?.height ?? 0 }
        offset = centreOn(bounds, inner)
      }
    }
    return pasteNodes(file, data, { parentId, offset })
  }

  target.addEventListener('copy', onCopy)
  target.addEventListener('cut', onCut)
  target.addEventListener('paste', onPaste)
  return {
    pasteInPlace() {
      if (!lastCopy || readOnly()) return []
      const ids = pasteInPlace(file, lastCopy, options.pageId(), fileId)
      if (ids.length > 0) selection.set(ids)
      return ids
    },
    dispose() {
      target.removeEventListener('copy', onCopy)
      target.removeEventListener('cut', onCut)
      target.removeEventListener('paste', onPaste)
    },
  }
}

/** Forgets the tab's last copy (tests). */
export function resetLastCopy(): void {
  lastCopy = null
}

/** The one selected frame (not one being pasted), else the page. */
function pasteParent(file: FileDoc, selection: Selection, pageId: NodeId, data: ClipboardData, fileId: string | null): NodeId {
  if (selection.size !== 1) return pageId
  const [id] = selection.list
  const node = file.node(id)
  if (!node || node.type !== 'frame' || !canHaveChildren(node.type)) return pageId
  // Copying a frame and pasting it with the frame still selected puts the copy next to it.
  if (data.sourceFileId === fileId && data.roots.includes(id)) return file.parentOf(id) ?? pageId
  return id
}

/** Bounds of the copied roots in their parent's coordinates, ignoring rotation. */
function rootBounds(data: ClipboardData): Rect | null {
  const roots = new Set(data.roots)
  let rect: Rect | null = null
  for (const node of data.nodes) {
    if (!roots.has(node.id)) continue
    const n = node as { x?: number; y?: number; width?: number; height?: number }
    const x = n.x ?? 0
    const y = n.y ?? 0
    const r = { minX: x, minY: y, maxX: x + (n.width ?? 0), maxY: y + (n.height ?? 0) }
    rect = rect
      ? { minX: Math.min(rect.minX, r.minX), minY: Math.min(rect.minY, r.minY), maxX: Math.max(rect.maxX, r.maxX), maxY: Math.max(rect.maxY, r.maxY) }
      : r
  }
  return rect
}

function intersects(a: Rect, b: Rect): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
}

function centreOn(bounds: Rect, area: Rect): { x: number; y: number } {
  return {
    x: Math.round((area.minX + area.maxX) / 2 - (bounds.minX + bounds.maxX) / 2),
    y: Math.round((area.minY + area.maxY) / 2 - (bounds.minY + bounds.maxY) / 2),
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false
  const el = target as HTMLElement
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}
