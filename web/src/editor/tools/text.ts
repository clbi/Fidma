/**
 * Text tool (E-05): click to start a text that grows in width, or drag a box
 * for text that wraps at the box width and grows in height. Clicking an
 * existing text edits it. Editing itself is the TextEditor's job.
 */
import type { Rect } from '../../canvas'
import { DEFAULT_TEXT_STYLE, type NodeId, type Vec2 } from '../../doc/schema.ts'
import { containerAt, nextName, toParent } from './create.ts'
import { drawBox } from './shape.ts'
import { DRAG_THRESHOLD, type CanvasTool, type ToolContext, type ToolPointer } from './types.ts'

type State =
  | { kind: 'idle' }
  | { kind: 'press'; start: ToolPointer; parent: NodeId; origin: Vec2 }
  | { kind: 'draw'; start: ToolPointer; parent: NodeId; origin: Vec2; box: ReturnType<typeof drawBox> }

/** Height of one line of default text, for a new empty text node. */
const LINE_HEIGHT = Math.ceil(DEFAULT_TEXT_STYLE.fontSize * 1.2)

export class TextTool implements CanvasTool {
  private readonly ctx: ToolContext
  private state: State = { kind: 'idle' }
  readonly hover = null

  constructor(ctx: ToolContext) {
    this.ctx = ctx
  }

  /** The box being dragged, shown like a marquee. */
  get marquee(): Rect | null {
    if (this.state.kind !== 'draw') return null
    const m = this.ctx.scene.worldMatrix(this.state.parent)
    const { x, y, width, height } = this.state.box
    // Parent coordinates to world (frames under the pointer are rarely rotated; this keeps it simple).
    const tl = { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] }
    return { minX: tl.x, minY: tl.y, maxX: tl.x + width, maxY: tl.y + height }
  }

  get transforming(): boolean {
    return false
  }

  get gesture(): string {
    return this.state.kind
  }

  down(p: ToolPointer): void {
    const hit = this.ctx.index.hitTestPoint(p.world, this.ctx.pageId())
    if (hit && this.ctx.scene.get(hit)?.type === 'text') {
      this.ctx.setTool?.('move')
      this.ctx.editText?.(hit, p.world)
      return
    }
    const parent = containerAt(this.ctx, p.world)
    this.state = { kind: 'press', start: p, parent, origin: toParent(this.ctx, parent, p.world) }
  }

  move(p: ToolPointer): void {
    const s = this.state
    if (s.kind === 'idle') return
    if (s.kind === 'press' && Math.hypot(p.screen.x - s.start.screen.x, p.screen.y - s.start.screen.y) < DRAG_THRESHOLD) return
    this.state = { kind: 'draw', start: s.start, parent: s.parent, origin: s.origin, box: drawBox(s.origin, toParent(this.ctx, s.parent, p.world)) }
    this.ctx.invalidate()
  }

  up(): void {
    const s = this.state
    this.state = { kind: 'idle' }
    if (s.kind === 'idle') return
    const fields =
      s.kind === 'draw' && s.box.width >= 2
        ? { x: s.box.x, y: s.box.y, width: s.box.width, height: Math.max(LINE_HEIGHT, s.box.height), autoResize: 'height' as const }
        : { x: s.origin.x, y: s.origin.y, width: 1, height: LINE_HEIGHT, autoResize: 'width' as const }
    const node = this.ctx.file.addNode('text', { parentId: s.parent }, { ...fields, name: nextName(this.ctx, 'text') })
    this.ctx.selection.set([node.id])
    this.ctx.setTool?.('move')
    this.ctx.editText?.(node.id, 'all')
    this.ctx.invalidate()
  }

  cancel(): void {
    this.state = { kind: 'idle' }
    this.ctx.invalidate()
  }

  leave(): void {}
}
