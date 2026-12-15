/**
 * Finds the node under a point in present mode (O-04): the deepest visible
 * node of a screen whose box contains the point, honouring clipping frames.
 */
import { applyToPoint, invert, type Scene } from '../../canvas'
import type { NodeId, Vec2 } from '../../doc/schema.ts'

/** Extra reach for lines and very thin shapes, in world units. */
const THIN = 4

function inside(scene: Scene, id: NodeId, world: Vec2): boolean {
  const node = scene.get(id)
  if (!node || node.type === 'page') return false
  const inv = invert(scene.worldMatrix(id))
  if (!inv) return false
  const p = applyToPoint(inv, world)
  const padX = node.width < THIN ? THIN : 0
  const padY = node.height < THIN ? THIN : 0
  return p.x >= -padX && p.y >= -padY && p.x <= node.width + padX && p.y <= node.height + padY
}

/** The deepest node of the subtree at `rootId` under a world point, or null. */
export function hitTest(scene: Scene, rootId: NodeId, world: Vec2): NodeId | null {
  const visit = (id: NodeId): NodeId | null => {
    const node = scene.get(id)
    if (!node || node.type === 'page' || !node.visible) return null
    const own = inside(scene, id, world)
    if ('clipsContent' in node && node.clipsContent && !own) return null
    const children = scene.childrenOf(id)
    for (let i = children.length - 1; i >= 0; i--) {
      const hit = visit(children[i])
      if (hit) return hit
    }
    return own ? id : null
  }
  return visit(rootId)
}
