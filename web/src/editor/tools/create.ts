/** Helpers shared by the tools that draw new nodes (E-04). */
import { applyToPoint, invert } from '../../canvas'
import { CONTAINER_TYPES, NODE_DEFAULTS, type NodeId, type NodeType, type Vec2 } from '../../doc/schema.ts'
import type { ToolContext } from './types.ts'

/** Types a drawn node may be placed in: frames and their kin, not groups (they size to their children). */
function acceptsDrawing(type: NodeType): boolean {
  return CONTAINER_TYPES.has(type) && type !== 'group' && type !== 'page'
}

/** The topmost frame under a world point, or the page: where a node drawn there goes. */
export function containerAt(ctx: ToolContext, world: Vec2): NodeId {
  const page = ctx.pageId()
  for (const id of ctx.index.hitTestPointAll(world, page)) {
    for (let cur: NodeId | null = id; cur !== null && cur !== page; cur = ctx.scene.parentOf(cur)) {
      const node = ctx.scene.get(cur)
      if (node && acceptsDrawing(node.type)) return cur
    }
  }
  return page
}

/** A world point in a parent's coordinates. */
export function toParent(ctx: ToolContext, parent: NodeId, world: Vec2): Vec2 {
  const inv = invert(ctx.scene.worldMatrix(parent))
  return inv ? applyToPoint(inv, world) : world
}

/** "Rectangle 3": the type's default name and the next free number. */
export function nextName(ctx: ToolContext, type: NodeType): string {
  const base = NODE_DEFAULTS[type].name
  let count = 0
  for (const node of ctx.file.nodes()) if (node.type === type) count++
  return `${base} ${count + 1}`
}
