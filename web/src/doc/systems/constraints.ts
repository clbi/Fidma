/**
 * Constraints (S-04).
 *
 * When a frame (component, instance) is resized, each child follows its
 * constraints: keep its distance to the left/top (min), right/bottom (max)
 * or both (stretch), stay centred, or scale with the frame. Children of
 * groups always scale. Children of auto layout frames are laid out instead
 * (layout.ts), except absolute ones.
 *
 * The ConstraintLayer remembers the size of every container, so at the end
 * of a local transaction it knows how much a container grew and moves its
 * children in the same transaction (one undo step). A child that grows in
 * turn moves its own children in the next round.
 */
import type { FileChange, FileDoc, FileLayer } from '../file.ts'
import { isDerivedId, type ConstraintType, type FidmaNode, type NodeId, type SceneNode } from '../schema.ts'
import { isAutoLayout, inFlow, type Box } from './layout.ts'

export interface Size {
  width: number
  height: number
}

function axis(type: ConstraintType, start: number, size: number, oldParent: number, newParent: number): [number, number] {
  const delta = newParent - oldParent
  switch (type) {
    case 'max':
      return [start + delta, size]
    case 'center':
      return [start + delta / 2, size]
    case 'stretch':
      return [start, Math.max(0, size + delta)]
    case 'scale': {
      const k = oldParent === 0 ? 1 : newParent / oldParent
      return [start * k, size * k]
    }
    default:
      return [start, size]
  }
}

const round = (v: number) => Math.round(v * 100) / 100

/**
 * The box of a child after its parent went from `from` to `to`. A rotated
 * child keeps its size and moves by the change of its bounding box.
 */
export function constrain(child: SceneNode, from: Size, to: Size, scaleAll = false): Box {
  const h = scaleAll ? 'scale' : child.constraints.horizontal
  const v = scaleAll ? 'scale' : child.constraints.vertical
  if (child.rotation === 0) {
    const [x, width] = axis(h, child.x, child.width, from.width, to.width)
    const [y, height] = axis(v, child.y, child.height, from.height, to.height)
    return { x: round(x), y: round(y), width: round(width), height: round(height) }
  }
  // Move the rotated child's anchor point as its bounding box would move.
  const [x] = axis(h === 'stretch' || h === 'scale' ? 'center' : h, child.x, 0, from.width, to.width)
  const [y] = axis(v === 'stretch' || v === 'scale' ? 'center' : v, child.y, 0, from.height, to.height)
  return { x: round(x), y: round(y), width: child.width, height: child.height }
}

/** Whether a node's children follow constraints when it is resized. */
export function hasConstrainedChildren(node: FidmaNode | null): boolean {
  return !!node && (node.type === 'frame' || node.type === 'component' || node.type === 'component-set' || node.type === 'instance' || node.type === 'group')
}

/** Whether a child is placed by its constraints (not by auto layout). */
export function followsConstraints(parent: FidmaNode, child: SceneNode): boolean {
  return !isAutoLayout(parent) || !inFlow(child)
}

/** New boxes of the children of a resized container, only those that changed. */
export function constrainChildren(parent: SceneNode, children: readonly SceneNode[], from: Size): Map<NodeId, Partial<Box>> {
  const out = new Map<NodeId, Partial<Box>>()
  if (from.width === parent.width && from.height === parent.height) return out
  const to = { width: parent.width, height: parent.height }
  for (const child of children) {
    if (!followsConstraints(parent, child)) continue
    const box = constrain(child, from, to, parent.type === 'group')
    const patch: Partial<Box> = {}
    let any = false
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (Math.abs(box[key] - child[key]) > 1e-6) {
        patch[key] = box[key]
        any = true
      }
    }
    if (any) out.set(child.id, patch)
  }
  return out
}

/** Applies constraints in a file (see the module comment). */
export class ConstraintLayer implements FileLayer {
  private readonly file: FileDoc
  private sizes: Map<NodeId, Size> | null = null

  constructor(file: FileDoc) {
    this.file = file
  }

  private known(): Map<NodeId, Size> {
    if (!this.sizes) {
      this.sizes = new Map()
      for (const id of this.file.storedIds()) this.remember(id)
    }
    return this.sizes
  }

  private remember(id: NodeId): void {
    const node = this.file.storedNode(id)
    if (node && node.type !== 'page' && hasConstrainedChildren(node)) this.sizes!.set(id, { width: node.width, height: node.height })
    else this.sizes!.delete(id)
  }

  commit(touched: ReadonlyMap<NodeId, ReadonlySet<string>>): void {
    const sizes = this.known()
    for (const [id, fields] of touched) {
      if (isDerivedId(id) || id.startsWith('*') || !(fields.has('width') || fields.has('height'))) continue
      const from = sizes.get(id)
      const node = this.file.storedNode(id)
      if (!from || !node || node.type === 'page' || !hasConstrainedChildren(node)) continue
      const children = this.file.children(id).filter((c): c is SceneNode => c.type !== 'page' && !isDerivedId(c.id))
      const patches = constrainChildren(node, children, from)
      for (const [child, patch] of patches) this.file.update<'rectangle'>(child, patch)
    }
  }

  changed(change: FileChange): void {
    if (!this.sizes) return
    for (const id of change.removed) this.sizes.delete(id)
    for (const id of change.changed) if (!isDerivedId(id)) this.remember(id)
  }
}
