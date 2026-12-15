/**
 * Line and arrow tools (E-04): drag from start to end, or click for a
 * 100-long horizontal line. Shift snaps the angle to 45°. A line node runs
 * from its origin along its width, turned by its rotation; its height is 0.
 */
import type { Rect } from '../../canvas'
import type { NodeId, Vec2 } from '../../doc/schema.ts'
import { normalizeAngle } from '../transform.ts'
import { containerAt, nextName, toParent } from './create.ts'
import { CLICK_SIZE } from './shape.ts'
import { DRAG_THRESHOLD, type CanvasTool, type ToolContext, type ToolPointer } from './types.ts'

export type LineKind = 'line' | 'arrow'

type State =
  | { kind: 'idle' }
  | { kind: 'press'; start: ToolPointer; parent: NodeId; origin: Vec2 }
  | { kind: 'draw'; parent: NodeId; origin: Vec2; id: NodeId }

/** Placement of a line from `a` to `b` in parent coordinates. */
export function linePlacement(a: Vec2, b: Vec2, opts: { shift?: boolean } = {}) {
  let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  if (opts.shift) angle = Math.round(angle / 45) * 45
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  return { x: a.x, y: a.y, width: length, height: 0, rotation: normalizeAngle(angle) }
}

export class LineTool implements CanvasTool {
  readonly kind: LineKind
  private readonly ctx: ToolContext
  private state: State = { kind: 'idle' }
  readonly hover = null
  readonly marquee: Rect | null = null

  constructor(kind: LineKind, ctx: ToolContext) {
    this.kind = kind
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
      const id = this.create(s.parent, linePlacement(s.origin, toParent(this.ctx, s.parent, p.world), p))
      this.state = { kind: 'draw', parent: s.parent, origin: s.origin, id }
      return
    }
    if (s.kind === 'draw' && this.ctx.file.has(s.id)) {
      this.ctx.file.update<'line'>(s.id, linePlacement(s.origin, toParent(this.ctx, s.parent, p.world), p))
    }
  }

  up(p: ToolPointer): void {
    const s = this.state
    this.state = { kind: 'idle' }
    if (s.kind === 'press') {
      this.create(s.parent, { x: s.origin.x, y: s.origin.y, width: CLICK_SIZE, height: 0, rotation: 0 })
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

  private create(parent: NodeId, placement: ReturnType<typeof linePlacement>): NodeId {
    const arrow = this.kind === 'arrow'
    const node = this.ctx.file.addNode('line', { parentId: parent }, {
      ...placement,
      name: arrow ? nextArrowName(this.ctx) : nextName(this.ctx, 'line'),
      endCap: arrow ? 'arrow-lines' : 'none',
    })
    this.ctx.selection.set([node.id])
    this.ctx.invalidate()
    return node.id
  }
}

function nextArrowName(ctx: ToolContext): string {
  let count = 0
  for (const node of ctx.file.nodes()) if (node.type === 'line' && node.endCap !== 'none') count++
  return `Arrow ${count + 1}`
}
