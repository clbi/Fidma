/**
 * Pen tool (E-06). Click to add a corner point, drag to pull out curve
 * handles, click the first point to close the path, and Enter or Escape to
 * finish an open path. Shift snaps the new point to 45° from the last one.
 * The path is drawn on the overlay while it grows and becomes a vector node
 * when it is finished.
 */
import { applyToPoint, type Rect, type Viewport } from '../../canvas'
import type { NodeId, Vec2, VectorNetwork } from '../../doc/schema.ts'
import { SELECTION_COLOR } from '../overlay.ts'
import { normalizeNetwork } from '../vector.ts'
import { containerAt, nextName, toParent } from './create.ts'
import { DRAG_THRESHOLD, type CanvasTool, type ToolContext, type ToolPointer } from './types.ts'

/** Pixels around the first point where a click closes the path. */
const CLOSE_RADIUS = 8

interface PenPoint {
  /** Parent coordinates. */
  at: Vec2
  /** Outgoing handle relative to the point; the incoming one mirrors it. */
  handle: Vec2
}

interface Path {
  parent: NodeId
  points: PenPoint[]
}

/** The network of a pen path, in parent coordinates. */
export function penNetwork(points: readonly PenPoint[], closed: boolean): VectorNetwork {
  const net: VectorNetwork = { vertices: points.map((p) => ({ x: p.at.x, y: p.at.y })), segments: [], regions: [] }
  const count = closed ? points.length : points.length - 1
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % points.length
    const h = points[j].handle
    net.segments.push({ start: i, end: j, tangentStart: { ...points[i].handle }, tangentEnd: { x: -h.x, y: -h.y } })
  }
  if (closed) net.regions.push({ windingRule: 'nonzero', loops: [net.segments.map((_, i) => i)] })
  return net
}

function snap45(from: Vec2, to: Vec2): Vec2 {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const len = Math.hypot(dx, dy)
  return { x: from.x + Math.cos(angle) * len, y: from.y + Math.sin(angle) * len }
}

export class PenTool implements CanvasTool {
  private readonly ctx: ToolContext
  private path: Path | null = null
  /** The pointer is down on the newest point, pulling its handle. */
  private dragging: { start: ToolPointer } | null = null
  private cursor: Vec2 | null = null
  readonly hover = null
  readonly marquee: Rect | null = null

  constructor(ctx: ToolContext) {
    this.ctx = ctx
  }

  get transforming(): boolean {
    return false
  }

  get gesture(): string {
    return this.path ? 'drawing' : 'idle'
  }

  /** Points of the path being drawn, in parent coordinates (for tests). */
  get points(): readonly PenPoint[] {
    return this.path?.points ?? []
  }

  down(p: ToolPointer): void {
    if (!this.path) {
      const parent = containerAt(this.ctx, p.world)
      this.path = { parent, points: [] }
    }
    const path = this.path
    const local = toParent(this.ctx, path.parent, p.world)
    const first = path.points[0]
    if (first && path.points.length >= 2) {
      const firstWorld = applyToPoint(this.ctx.scene.worldMatrix(path.parent), first.at)
      if (Math.hypot(firstWorld.x - p.world.x, firstWorld.y - p.world.y) * this.ctx.zoom() <= CLOSE_RADIUS) {
        this.commit(true)
        return
      }
    }
    const last = path.points.at(-1)
    path.points.push({ at: p.shift && last ? snap45(last.at, local) : local, handle: { x: 0, y: 0 } })
    this.dragging = { start: p }
    this.ctx.invalidate()
  }

  move(p: ToolPointer): void {
    if (!this.path) return
    const local = toParent(this.ctx, this.path.parent, p.world)
    this.cursor = local
    if (this.dragging) {
      const d = this.dragging.start
      if (Math.hypot(p.screen.x - d.screen.x, p.screen.y - d.screen.y) >= DRAG_THRESHOLD) {
        const point = this.path.points.at(-1)!
        point.handle = { x: local.x - point.at.x, y: local.y - point.at.y }
      }
    }
    this.ctx.invalidate()
  }

  up(): void {
    this.dragging = null
    this.ctx.invalidate()
  }

  cancel(): void {
    this.dragging = null
  }

  leave(): void {
    this.cursor = null
    this.ctx.invalidate()
  }

  finish(opts: { keepTool?: boolean } = {}): boolean {
    if (!this.path) return false
    this.commit(false, opts.keepTool)
    return true
  }

  /** Turns the path into a vector node (if it has a segment) and selects it. */
  private commit(closed: boolean, keepTool = false): void {
    const path = this.path
    this.path = null
    this.dragging = null
    this.cursor = null
    if (path && path.points.length >= 2) {
      const fit = normalizeNetwork(penNetwork(path.points, closed))
      const node = this.ctx.file.addNode('vector', { parentId: path.parent }, {
        name: nextName(this.ctx, 'vector'),
        x: fit.offset.x,
        y: fit.offset.y,
        width: fit.width,
        height: fit.height,
        vectorNetwork: fit.net,
      })
      this.ctx.selection.set([node.id])
    }
    if (!keepTool) this.ctx.setTool?.('move')
    this.ctx.invalidate()
  }

  drawOverlay(ctx: CanvasRenderingContext2D, viewport: Viewport): void {
    const path = this.path
    if (!path || path.points.length === 0) return
    const m = this.ctx.scene.worldMatrix(path.parent)
    const s = (p: Vec2) => viewport.worldToScreen(applyToPoint(m, p))
    const add = (a: Vec2, b: Vec2) => ({ x: a.x + b.x, y: a.y + b.y })
    const pts = path.points
    ctx.save()
    ctx.strokeStyle = SELECTION_COLOR
    ctx.lineWidth = 1.5
    ctx.beginPath()
    const start = s(pts[0].at)
    ctx.moveTo(start.x, start.y)
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      const c1 = s(add(a.at, a.handle))
      const c2 = s({ x: b.at.x - b.handle.x, y: b.at.y - b.handle.y })
      const e = s(b.at)
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, e.x, e.y)
    }
    // Rubber band to the pointer.
    const last = pts.at(-1)!
    if (this.cursor && !this.dragging) {
      const c1 = s(add(last.at, last.handle))
      const e = s(this.cursor)
      ctx.bezierCurveTo(c1.x, c1.y, e.x, e.y, e.x, e.y)
    }
    ctx.stroke()
    // Points and the newest point's handles.
    ctx.fillStyle = '#ffffff'
    ctx.lineWidth = 1
    for (const p of pts) {
      const q = s(p.at)
      ctx.fillRect(q.x - 3, q.y - 3, 6, 6)
      ctx.strokeRect(q.x - 3, q.y - 3, 6, 6)
    }
    if (last.handle.x !== 0 || last.handle.y !== 0) {
      const q = s(last.at)
      for (const h of [add(last.at, last.handle), { x: last.at.x - last.handle.x, y: last.at.y - last.handle.y }]) {
        const r = s(h)
        ctx.beginPath()
        ctx.moveTo(q.x, q.y)
        ctx.lineTo(r.x, r.y)
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(r.x, r.y, 3, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    }
    ctx.restore()
  }
}
