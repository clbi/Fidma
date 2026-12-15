/**
 * Vector edit mode (E-06): double click a vector (or press Enter) to show its
 * points. Click or Shift+click points to select them, drag to move them, drag
 * a curve handle to bend (Alt breaks the mirror with the opposite handle),
 * Delete removes points, Escape or a click outside ends the mode.
 */
import { applyToPoint, invert, type Viewport } from '../canvas'
import type { NodeId, Vec2, VectorNetwork, VectorNode } from '../doc/schema.ts'
import { SELECTION_COLOR } from './overlay.ts'
import { writeNetwork } from './path-ops.ts'
import type { ToolContext } from './tools/types.ts'
import { deleteVertices, moveVertices, segmentBezier, setTangent, tangentOf, tangentsAt, vertexOf, type TangentRef } from './vector.ts'

/** Pick radius around points and handles, in CSS pixels. */
const PICK = 6

type Drag =
  | { kind: 'vertices'; base: VectorNetwork; start: Vec2; ids: number[] }
  | { kind: 'tangent'; base: VectorNetwork; ref: TangentRef }

export class VectorEditor {
  private readonly ctx: ToolContext & { onChange?: () => void }
  private id: NodeId | null = null
  private selected = new Set<number>()
  private drag: Drag | null = null

  constructor(ctx: ToolContext & { onChange?: () => void }) {
    this.ctx = ctx
  }

  get editing(): NodeId | null {
    return this.id
  }

  get selectedVertices(): number[] {
    return [...this.selected].sort((a, b) => a - b)
  }

  private node(): VectorNode | null {
    if (!this.id) return null
    const n = this.ctx.file.node(this.id)
    return n?.type === 'vector' ? n : null
  }

  start(id: NodeId): void {
    if (this.ctx.file.node(id)?.type !== 'vector') return
    this.id = id
    this.selected.clear()
    this.ctx.selection.set([id])
    this.ctx.onChange?.()
    this.ctx.invalidate()
  }

  stop(): void {
    if (!this.id) return
    const id = this.id
    this.id = null
    this.drag = null
    this.selected.clear()
    if (this.ctx.file.has(id)) this.ctx.selection.set([id])
    this.ctx.onChange?.()
    this.ctx.invalidate()
  }

  private toLocal(world: Vec2): Vec2 | null {
    if (!this.id) return null
    const inv = invert(this.ctx.scene.worldMatrix(this.id))
    return inv ? applyToPoint(inv, world) : null
  }

  private toWorld(local: Vec2): Vec2 {
    return applyToPoint(this.ctx.scene.worldMatrix(this.id!), local)
  }

  /** Distance in screen pixels between a world point and a local one. */
  private screenDistance(world: Vec2, local: Vec2): number {
    const w = this.toWorld(local)
    return Math.hypot(w.x - world.x, w.y - world.y) * this.ctx.zoom()
  }

  private visibleTangents(net: VectorNetwork): TangentRef[] {
    const out: TangentRef[] = []
    for (const v of this.selected) for (const t of tangentsAt(net, v)) out.push(t)
    return out
  }

  /** Handles a pointer down while editing; false when it ended the mode. */
  pointerDown(world: Vec2, shift: boolean): boolean {
    const node = this.node()
    if (!node) return false
    const net = node.vectorNetwork
    // Handles of selected points first: they sit on top.
    for (const ref of this.visibleTangents(net)) {
      const v = net.vertices[vertexOf(net, ref)]
      const t = tangentOf(net, ref)
      if ((t.x !== 0 || t.y !== 0) && this.screenDistance(world, { x: v.x + t.x, y: v.y + t.y }) <= PICK) {
        this.drag = { kind: 'tangent', base: net, ref }
        return true
      }
    }
    const hit = net.vertices.findIndex((v) => this.screenDistance(world, v) <= PICK)
    if (hit >= 0) {
      if (shift) {
        if (this.selected.has(hit)) this.selected.delete(hit)
        else this.selected.add(hit)
      } else if (!this.selected.has(hit)) {
        this.selected = new Set([hit])
      }
      this.drag = { kind: 'vertices', base: net, start: this.toLocal(world)!, ids: [...this.selected] }
      this.ctx.invalidate()
      return true
    }
    const local = this.toLocal(world)
    const margin = PICK / this.ctx.zoom()
    if (local && local.x >= -margin && local.y >= -margin && local.x <= node.width + margin && local.y <= node.height + margin) {
      if (!shift) this.selected.clear()
      this.ctx.invalidate()
      return true
    }
    this.stop()
    return false
  }

  pointerMove(world: Vec2, alt: boolean): void {
    const drag = this.drag
    const local = this.toLocal(world)
    if (!drag || !local || !this.id) return
    let net: VectorNetwork
    if (drag.kind === 'vertices') {
      net = moveVertices(drag.base, drag.ids, { x: local.x - drag.start.x, y: local.y - drag.start.y })
    } else {
      const v = drag.base.vertices[vertexOf(drag.base, drag.ref)]
      net = setTangent(drag.base, drag.ref, { x: local.x - v.x, y: local.y - v.y }, !alt)
    }
    this.ctx.file.update<'vector'>(this.id, { vectorNetwork: net })
  }

  pointerUp(): void {
    const node = this.node()
    if (this.drag && node) writeNetwork(this.ctx.file, node.id, node.vectorNetwork)
    this.drag = null
  }

  /** Deletes the selected points. True when there were some. */
  deleteSelected(): boolean {
    const node = this.node()
    if (!node || this.selected.size === 0) return false
    const net = deleteVertices(node.vectorNetwork, this.selected)
    this.selected.clear()
    if (net.segments.length === 0) {
      const id = node.id
      this.stop()
      this.ctx.selection.clear()
      this.ctx.file.remove(id)
      return true
    }
    writeNetwork(this.ctx.file, node.id, net)
    this.ctx.invalidate()
    return true
  }

  drawOverlay(ctx: CanvasRenderingContext2D, viewport: Viewport): void {
    const node = this.node()
    if (!node) return
    const net = node.vectorNetwork
    const s = (p: Vec2) => viewport.worldToScreen(this.toWorld(p))
    ctx.save()
    ctx.strokeStyle = SELECTION_COLOR
    ctx.lineWidth = 1
    for (const seg of net.segments) {
      const b = segmentBezier(net, seg)
      if (!b) continue
      const [p0, p1, p2, p3] = b.map(s)
      ctx.beginPath()
      ctx.moveTo(p0.x, p0.y)
      ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y)
      ctx.stroke()
    }
    for (const ref of this.visibleTangents(net)) {
      const t = tangentOf(net, ref)
      if (t.x === 0 && t.y === 0) continue
      const v = net.vertices[vertexOf(net, ref)]
      const a = s(v)
      const b = s({ x: v.x + t.x, y: v.y + t.y })
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.arc(b.x, b.y, 3, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
    net.vertices.forEach((v, i) => {
      const q = s(v)
      ctx.fillStyle = this.selected.has(i) ? SELECTION_COLOR : '#ffffff'
      ctx.fillRect(q.x - 3.5, q.y - 3.5, 7, 7)
      ctx.strokeRect(q.x - 3.5, q.y - 3.5, 7, 7)
    })
    ctx.restore()
  }
}
