/**
 * The logic behind the layers panel (E-08): the rows of the layer tree, drop
 * targets for drag and drop, and moving layers to a new place in the tree
 * without moving them on the canvas.
 */
import { applyToPoint, invert, type Scene } from '../canvas'
import type { FileDoc, NodePatch } from '../doc/file.ts'
import { CONTAINER_TYPES, isDerivedId, type FidmaNode, type NodeId, type NodeType } from '../doc/schema.ts'
import { normalizeAngle, unflippedMatrix } from './transform.ts'

export interface LayerRow {
  id: NodeId
  name: string
  type: NodeType
  depth: number
  /** Has children that can be expanded. */
  hasChildren: boolean
  expanded: boolean
  visible: boolean
  locked: boolean
}

/** The tree under a page as rows, top-most layer first, children under expanded parents. */
export function layerRows(file: FileDoc, pageId: NodeId, expanded: ReadonlySet<NodeId>): LayerRow[] {
  const rows: LayerRow[] = []
  const walk = (parentId: NodeId, depth: number) => {
    const children = file.children(parentId)
    for (let i = children.length - 1; i >= 0; i--) {
      const node = children[i]
      if (node.type === 'page') continue
      const kids = file.children(node.id).length > 0
      const open = kids && expanded.has(node.id)
      rows.push({
        id: node.id,
        name: node.name,
        type: node.type,
        depth,
        hasChildren: kids,
        expanded: open,
        visible: node.visible,
        locked: node.locked,
      })
      if (open) walk(node.id, depth + 1)
    }
  }
  walk(pageId, 0)
  return rows
}

/** The ancestors of the nodes, below the page: what to expand so they show. */
export function ancestorsToExpand(file: FileDoc, ids: Iterable<NodeId>): NodeId[] {
  const out = new Set<NodeId>()
  for (const id of ids) {
    for (let p = file.parentOf(id); p !== null; p = file.parentOf(p)) {
      if (file.node(p)?.type === 'page') break
      out.add(p)
    }
  }
  return [...out]
}

/**
 * Where dropped layers go: into `parentId`, just above the sibling `above`
 * (null: at the bottom, under every sibling).
 */
export interface DropTarget {
  parentId: NodeId
  above: NodeId | null
}

export type DropPosition = 'before' | 'after' | 'inside'

/** Which part of a row the pointer is over: top quarter before, bottom quarter after, else inside a container. */
export function dropPosition(offsetY: number, height: number, container: boolean): DropPosition {
  const f = height > 0 ? offsetY / height : 0.5
  if (!container) return f < 0.5 ? 'before' : 'after'
  if (f < 0.25) return 'before'
  if (f > 0.75) return 'after'
  return 'inside'
}

/**
 * The drop target for dropping on a row. Rows list the top-most layer first,
 * so 'before' (above the row) means above that layer in the stack. Dropping
 * after an expanded container puts the layers at the top of its children.
 */
export function dropTarget(file: FileDoc, row: LayerRow, position: DropPosition): DropTarget | null {
  const parentId = file.parentOf(row.id)
  if (!parentId) return null
  if (position === 'inside' || (position === 'after' && row.expanded)) {
    if (!CONTAINER_TYPES.has(row.type)) return null
    const kids = file.children(row.id)
    return {
      parentId: row.id,
      above: kids.length > 0 ? kids[kids.length - 1].id : null,
    }
  }
  if (position === 'before') return { parentId, above: row.id }
  const siblings = file.children(parentId)
  const i = siblings.findIndex((n) => n.id === row.id)
  return { parentId, above: i > 0 ? siblings[i - 1].id : null }
}

/** Whether the layers may go to the target: not into themselves or their descendants. */
export function canDrop(file: FileDoc, ids: readonly NodeId[], target: DropTarget): boolean {
  // Layers inside instances come from the main component and stay where they are (S-01).
  if (isDerivedId(target.parentId) || file.node(target.parentId)?.type === 'instance') return false
  return ids.length > 0 && ids.every((id) => !isDerivedId(id) && !file.isAncestor(id, target.parentId))
}

/**
 * Moves layers to the target, keeping their stacking order among themselves
 * and their place on the canvas. Returns false when nothing could move.
 */
export function moveLayers(file: FileDoc, scene: Scene, ids: readonly NodeId[], target: DropTarget): boolean {
  if (!canDrop(file, ids, target)) return false
  const moving = new Set(ids)
  // Bottom to top, so each one goes just above the previous.
  const ordered = [...ids].filter((id) => scene.has(id)).sort((a, b) => scene.paintOrder(a) - scene.paintOrder(b))
  // The target sibling may itself be moving; go down to one that stays.
  let above = target.above
  if (above !== null && moving.has(above)) {
    const siblings = file.children(target.parentId).map((n) => n.id)
    let i = siblings.indexOf(above)
    while (i >= 0 && moving.has(siblings[i])) i--
    above = i >= 0 ? siblings[i] : null
  }
  const newParentWorld = scene.get(target.parentId)?.type === 'page' ? null : scene.worldMatrix(target.parentId)
  // One transaction per layer: the tree is derived after each, and the next
  // position depends on it. Callers group them into one undo step.
  for (const id of ordered) {
    const node = scene.get(id)
    if (!node || node.type === 'page') continue
    const siblings = file
      .children(target.parentId)
      .filter((n) => n.id !== id)
      .map((n) => n.id)
    const position = above === null ? 0 : siblings.indexOf(above) + 1
    const oldParent = file.parentOf(id)
    file.transact(() => {
      file.move(id, { parentId: target.parentId, position })
      if (oldParent !== target.parentId) {
        // Keep the layer where it was on the canvas.
        const world = unflippedMatrix(scene, id)
        const origin = { x: world[4], y: world[5] }
        const inv = newParentWorld ? invert(newParentWorld) : null
        const local = inv ? applyToPoint(inv, origin) : origin
        const oldParentWorld = oldParent && scene.get(oldParent)?.type !== 'page' ? scene.worldMatrix(oldParent) : null
        const turn = angleOf(oldParentWorld) - angleOf(newParentWorld)
        file.update(id, {
          x: local.x,
          y: local.y,
          rotation: normalizeAngle(node.rotation + turn),
        } as NodePatch<'rectangle'>)
      }
    })
    above = id
  }
  return true
}

function angleOf(m: readonly number[] | null): number {
  return m ? (Math.atan2(m[1], m[0]) * 180) / Math.PI : 0
}

/** Flips visible or locked on the nodes: all on when any is off (for locked: all off when any is on). */
export function toggleFlag(file: FileDoc, ids: readonly NodeId[], flag: 'visible' | 'locked'): void {
  const nodes = ids.map((id) => file.node(id)).filter((n): n is FidmaNode => !!n && n.type !== 'page')
  if (nodes.length === 0) return
  const value = flag === 'visible' ? !nodes.every((n) => n.visible) : !nodes.every((n) => n.locked)
  file.transact(() => {
    for (const n of nodes) file.update(n.id, { [flag]: value })
  })
}

/** Default layer names to show for a type when the name is empty. */
export function layerLabel(row: Pick<LayerRow, 'name' | 'type'>): string {
  return row.name || row.type.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())
}
