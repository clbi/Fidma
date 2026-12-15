/**
 * Frame, rectangle, ellipse, polygon and star tools (E-04): drag to draw a
 * box, or click for a 100 × 100 node. Shift draws a square (or circle), Alt
 * draws from the center. The node goes into the frame under the start point,
 * or onto the page, and is selected; the tool then returns to Move.
 */
import type { Rect } from '../../canvas'
import type { NodeId, Vec2 } from '../../doc/schema.ts'
import { containerAt, nextName, toParent } from './create.ts'
import { DRAG_THRESHOLD, type CanvasTool, type ToolContext, type ToolPointer } from './types.ts'

export type ShapeType = 'frame' | 'rectangle' | 'ellipse' | 'polygon' | 'star'

/** Size of a node made by a click. */
export const CLICK_SIZE = 100

type State =
  | { kind: 'idle' }
  | { kind: 'press'; start: ToolPointer; parent: NodeId; origin: Vec2 }
  | { kind: 'draw'; parent: NodeId; origin: Vec2; id: NodeId }

/** The box from `origin` to `p` (both in parent coordinates), with Shift and Alt applied. */
export function drawBox(origin: Vec2, p: Vec2, opts: { shift?: boolean; alt?: boolean } = {}) {
  let dx = p.x - origin.x
  let dy = p.y - origin.y
  if (opts.shift) {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    dx = side * (Math.sign(dx) || 1)
    dy = side * (Math.sign(dy) || 1)
  }
  const x0 = opts.alt ? origin.x - dx : origin.x
  const y0 = opts.alt ? origin.y - dy : origin.y
  const x1 = origin.x + dx
  const y1 = origin.y + dy
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }
}

export class ShapeTool implements CanvasTool {
  readonly type: ShapeType
  private readonly ctx: ToolContext
  private state: State = { kind: 'idle' }
  readonly hover = null
  readonly marquee: Rect | null = null

  constructor(type: ShapeType, ctx: ToolContext) {
    this.type = type
    this.ctx = ctx
  }

  get transforming(): boolean {
    return this.state.kind === 'draw'
  }

  get gesture(): string {
    return this.state.kind
  }

  down(p: ToolPointer): void {
    const parent = containerAt(this.ctx, p.world)
    this.state = { kind: 'press', start: p, parent, origin: toParent(this.ctx, parent, p.world) }
  }

  move(p: ToolPointer): void {
    const s = this.state
    if (s.kind === 'press') {
      if (Math.hypot(p.screen.x - s.start.screen.x, p.screen.y - s.start.screen.y) < DRAG_THRESHOLD) return
      const id = this.create(s.parent, drawBox(s.origin, toParent(this.ctx, s.parent, p.world), p))
      this.state = { kind: 'draw', parent: s.parent, origin: s.origin, id }
      return
    }
    if (s.kind === 'draw' && this.ctx.file.has(s.id)) {
      this.ctx.file.update<ShapeType>(s.id, drawBox(s.origin, toParent(this.ctx, s.parent, p.world), p))
    }
  }

  up(p: ToolPointer): void {
    const s = this.state
    this.state = { kind: 'idle' }
    if (s.kind === 'press') {
      this.create(s.parent, { x: s.origin.x, y: s.origin.y, width: CLICK_SIZE, height: CLICK_SIZE })
    } else if (s.kind === 'draw') {
      this.move(p)
    }
    if (s.kind !== 'idle') this.ctx.setTool?.('move')
    this.ctx.invalidate()
  }

  cancel(): void {
    this.state = { kind: 'idle' }
    this.ctx.invalidate()
  }

  leave(): void {}

  private create(parent: NodeId, box: { x: number; y: number; width: number; height: number }): NodeId {
    const node = this.ctx.file.addNode(this.type, { parentId: parent }, { ...box, name: nextName(this.ctx, this.type) })
    this.ctx.selection.set([node.id])
    this.ctx.invalidate()
    return node.id
  }
}
