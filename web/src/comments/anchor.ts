/**
 * Where comment pins go (K-02). A pin on a node keeps its place in the
 * node's own coordinates (from its top left corner, before rotation), so
 * it moves, scales and turns with the node; a pin whose node is gone, or
 * on the empty canvas, stays at its page point.
 */
import { applyToPoint, invert, type Scene } from '../canvas'
import type { NodeId, Vec2 } from '../doc/schema.ts'

export interface CommentAnchor {
  pageId: string
  x: number
  y: number
  nodeId?: string | null
  offsetX?: number
  offsetY?: number
}

/** The anchor for a pin placed at `world` on `pageId`, on `nodeId` when given. */
export function anchorAt(scene: Scene, pageId: NodeId, world: Vec2, nodeId: NodeId | null): CommentAnchor {
  const at = { pageId, x: round(world.x), y: round(world.y) }
  if (!nodeId || !scene.has(nodeId)) return at
  const inverse = invert(scene.worldMatrix(nodeId))
  if (!inverse) return at
  const local = applyToPoint(inverse, world)
  return { ...at, nodeId, offsetX: round(local.x), offsetY: round(local.y) }
}

/** The world point of a pin now. */
export function pinPoint(scene: Scene, anchor: CommentAnchor): Vec2 {
  if (anchor.nodeId && scene.has(anchor.nodeId)) {
    return applyToPoint(scene.worldMatrix(anchor.nodeId), { x: anchor.offsetX ?? 0, y: anchor.offsetY ?? 0 })
  }
  return { x: anchor.x, y: anchor.y }
}

function round(n: number): number {
  return Math.round(n * 100) / 100
}
