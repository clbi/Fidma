/**
 * Canvas 2D renderer (ADR 0002).
 *
 * Walks the page tree depth first and draws each node with its local matrix,
 * so nesting, opacity and clipping follow the tree through save/restore.
 * C-01 draws the box shapes (frame, rectangle, component, instance, image
 * placeholder) and ellipses with solid fills and strokes. Gradients, images,
 * stroke alignment, dashes and the remaining node types come in C-04 to C-07.
 */
import type { BlendMode, Color, CornerRadii, FidmaNode, NodeId, Paint, SceneNode } from '../doc/schema'
import { multiply, scaling, type Matrix } from './math'
import type { RenderFrame, Renderer, RenderStats } from './renderer'
import type { Scene } from './scene'

/** The subset of a canvas element (or OffscreenCanvas) the renderer uses. */
export interface CanvasTarget {
  width: number
  height: number
  getContext(contextId: '2d'): Context2D | null
}

/** The subset of CanvasRenderingContext2D the renderer uses. */
export type Context2D = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'setTransform'
  | 'transform'
  | 'clearRect'
  | 'fillRect'
  | 'beginPath'
  | 'closePath'
  | 'moveTo'
  | 'lineTo'
  | 'arcTo'
  | 'arc'
  | 'ellipse'
  | 'rect'
  | 'fill'
  | 'stroke'
  | 'clip'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineJoin'
  | 'globalAlpha'
  | 'globalCompositeOperation'
>

/** Node types drawn as a (rounded) box. */
const BOX_TYPES = new Set(['frame', 'rectangle', 'image', 'component', 'component-set', 'instance'])

export function colorToCss(c: Color, opacity = 1): string {
  const ch = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  const a = Math.min(1, Math.max(0, c.a * opacity))
  return `rgba(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)}, ${+a.toFixed(4)})`
}

export function blendToComposite(mode: BlendMode): GlobalCompositeOperation {
  return mode === 'normal' ? 'source-over' : mode
}

/** Corner radii clamped so opposite corners never overlap. */
export function clampRadii(radius: number | CornerRadii, width: number, height: number): CornerRadii {
  const r: CornerRadii = typeof radius === 'number' ? [radius, radius, radius, radius] : [...radius]
  const w = Math.abs(width)
  const h = Math.abs(height)
  for (let i = 0; i < 4; i++) r[i] = Math.max(0, r[i])
  // CSS-style scaling: shrink all radii by the worst ratio.
  const ratio = (side: number, sum: number) => (sum > 0 ? side / sum : Infinity)
  const f = Math.min(1, ratio(w, r[0] + r[1]), ratio(w, r[3] + r[2]), ratio(h, r[0] + r[3]), ratio(h, r[1] + r[2]))
  return f < 1 ? (r.map((v) => v * f) as CornerRadii) : r
}

function boxPath(ctx: Context2D, w: number, h: number, radius: number | CornerRadii): void {
  ctx.beginPath()
  const [tl, tr, br, bl] = clampRadii(radius, w, h)
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    ctx.rect(0, 0, w, h)
    return
  }
  ctx.moveTo(tl, 0)
  ctx.arcTo(w, 0, w, h, tr)
  ctx.arcTo(w, h, 0, h, br)
  ctx.arcTo(0, h, 0, 0, bl)
  ctx.arcTo(0, 0, w, 0, tl)
  ctx.closePath()
}

function ellipsePath(ctx: Context2D, w: number, h: number, arcStart: number, arcEnd: number, inner: number): void {
  const rx = Math.abs(w) / 2
  const ry = Math.abs(h) / 2
  const cx = w / 2
  const cy = h / 2
  const full = Math.abs(arcEnd - arcStart) >= 2 * Math.PI - 1e-9
  ctx.beginPath()
  if (full && inner <= 0) {
    ctx.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI)
    return
  }
  ctx.ellipse(cx, cy, rx, ry, 0, arcStart, arcEnd)
  if (inner > 0) {
    // Ring or ring sector: the inner edge runs back the other way.
    ctx.ellipse(cx, cy, rx * inner, ry * inner, 0, arcEnd, arcStart, true)
  } else {
    ctx.lineTo(cx, cy)
  }
  ctx.closePath()
}

function hasCorners(node: SceneNode): node is Extract<SceneNode, { cornerRadius: unknown }> {
  return 'cornerRadius' in node
}

export class Canvas2DRenderer implements Renderer {
  private ctx: Context2D
  private dpr = 1
  private cssWidth: number
  private cssHeight: number
  private disposed = false
  private readonly target: CanvasTarget

  constructor(target: CanvasTarget) {
    this.target = target
    const ctx = target.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D is not available')
    this.ctx = ctx
    this.cssWidth = target.width
    this.cssHeight = target.height
  }

  resize(width: number, height: number, dpr: number): void {
    this.cssWidth = width
    this.cssHeight = height
    this.dpr = dpr > 0 ? dpr : 1
    this.target.width = Math.max(1, Math.round(width * this.dpr))
    this.target.height = Math.max(1, Math.round(height * this.dpr))
  }

  render(frame: RenderFrame): RenderStats {
    if (this.disposed) throw new Error('renderer is disposed')
    const start = performance.now()
    const { ctx } = this
    const stats: RenderStats = { drawn: 0, culled: 0, ms: 0 }

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, this.target.width, this.target.height)
    const page = frame.scene.page(frame.pageId)
    if (page && frame.background !== false) {
      ctx.fillStyle = colorToCss(page.backgroundColor)
      ctx.fillRect(0, 0, this.target.width, this.target.height)
    }
    if (!page) {
      stats.ms = performance.now() - start
      return stats
    }

    const base: Matrix = multiply(scaling(this.dpr), frame.view)
    ctx.setTransform(...base)
    for (const child of frame.scene.childrenOf(frame.pageId)) {
      this.drawNode(frame.scene, child, frame.visible, stats)
    }
    stats.ms = performance.now() - start
    return stats
  }

  dispose(): void {
    this.disposed = true
  }

  /** Size of the drawing surface in CSS pixels. */
  get size(): { width: number; height: number; dpr: number } {
    return { width: this.cssWidth, height: this.cssHeight, dpr: this.dpr }
  }

  private drawNode(scene: Scene, id: NodeId, visible: ReadonlySet<NodeId> | undefined, stats: RenderStats): void {
    const node = scene.get(id) as FidmaNode | undefined
    if (!node || node.type === 'page' || !node.visible) return
    const inView = !visible || visible.has(id)
    const clips = 'clipsContent' in node && node.clipsContent
    const children = scene.childrenOf(id)
    if (!inView) {
      stats.culled++
      // A clipping container outside the view hides all its children too.
      if (clips || children.length === 0) return
    }
    if (node.opacity <= 0) return

    const { ctx } = this
    ctx.save()
    ctx.transform(...scene.localMatrix(id))
    ctx.globalAlpha *= node.opacity
    if (node.blendMode !== 'normal') ctx.globalCompositeOperation = blendToComposite(node.blendMode)

    if (inView) {
      this.paintShape(node)
      stats.drawn++
    }
    if (children.length > 0) {
      if (clips) {
        boxPath(ctx, node.width, node.height, hasCorners(node) ? node.cornerRadius : 0)
        ctx.clip()
      }
      for (const child of children) this.drawNode(scene, child, visible, stats)
    }
    ctx.restore()
  }

  /** Builds the node's outline as the current path; false when the type has none yet. */
  private shapePath(node: SceneNode): boolean {
    if (BOX_TYPES.has(node.type)) {
      boxPath(this.ctx, node.width, node.height, hasCorners(node) ? node.cornerRadius : 0)
      return true
    }
    if (node.type === 'ellipse') {
      ellipsePath(this.ctx, node.width, node.height, node.arcStart, node.arcEnd, node.innerRadius)
      return true
    }
    return false
  }

  private paintShape(node: SceneNode): void {
    if (!('fills' in node)) return
    const fills = node.fills.filter(isVisibleSolid)
    const strokes = node.strokeWeight > 0 ? node.strokes.filter(isVisibleSolid) : []
    if (fills.length === 0 && strokes.length === 0) return
    if (!this.shapePath(node)) return
    const { ctx } = this
    // Paints are listed bottom to top.
    for (const paint of fills) {
      withPaintBlend(ctx, paint, () => {
        ctx.fillStyle = colorToCss(paint.color, paint.opacity)
        ctx.fill()
      })
    }
    if (strokes.length > 0) {
      ctx.lineWidth = node.strokeWeight
      ctx.lineJoin = node.strokeJoin
      for (const paint of strokes) {
        withPaintBlend(ctx, paint, () => {
          ctx.strokeStyle = colorToCss(paint.color, paint.opacity)
          ctx.stroke()
        })
      }
    }
  }
}

function isVisibleSolid(paint: Paint): paint is Extract<Paint, { type: 'solid' }> {
  return paint.visible && paint.type === 'solid' && paint.opacity > 0
}

function withPaintBlend(ctx: Context2D, paint: Paint, draw: () => void): void {
  if (!paint.blendMode || paint.blendMode === 'normal') {
    draw()
    return
  }
  const prev = ctx.globalCompositeOperation
  ctx.globalCompositeOperation = blendToComposite(paint.blendMode)
  draw()
  ctx.globalCompositeOperation = prev
}
