/**
 * Canvas 2D renderer (ADR 0002).
 *
 * Walks the page tree depth first and draws each node with its local matrix,
 * so nesting, opacity and clipping follow the tree through save/restore.
 *
 * Per node: fills (solid, gradients, images), then children (clipped when
 * the container clips its content; a mask node clips the siblings after it),
 * then strokes (aligned inside, centre or outside, with dashes, caps, joins
 * and arrow heads on lines). Text (C-05) and effects (C-07) plug in here.
 */
import type { FidmaNode, NodeId, Paint, SceneNode, StrokeCap, TextNode } from '../doc/schema'
import type { FontSource } from './fonts'
import type { ImageSource } from './images'
import { applyToPoint, multiply, scaling, type Matrix } from './math'
import {
  blendToComposite,
  colorToCss,
  fillPaints,
  gradientMatrix,
  isVisiblePaint,
  strokePaints,
  type Context2D,
  type PaintTarget,
} from './paint2d'
import { boxPath, nodePath, vectorStrokePath, type NodePath } from './paths'
import type { RenderFrame, Renderer, RenderStats } from './renderer'
import type { Scene } from './scene'
import { canvasMeasurer, cssFont, layoutText, type PieceStyle, type TextLayout, type TextMeasurer } from './text'

export { blendToComposite, colorToCss, type Context2D } from './paint2d'
export { clampRadii } from './paths'

/** The subset of a canvas element (or OffscreenCanvas) the renderer uses. */
export interface CanvasTarget {
  width: number
  height: number
  getContext(contextId: '2d'): Context2D | null
}

export interface Canvas2DOptions {
  /** Images for image paints; without it image fills are skipped. */
  images?: ImageSource
  /** Web font loading; without it text uses whatever fonts the browser has. */
  fonts?: FontSource
  /** Text measuring; defaults to the renderer's own context. */
  measurer?: TextMeasurer
}

/** Far enough to cover any canvas for the outside-stroke clip. */
const HUGE = 1e7

const CAP: Record<StrokeCap, CanvasLineCap> = {
  none: 'butt',
  round: 'round',
  square: 'square',
  'arrow-lines': 'butt',
  'arrow-equilateral': 'butt',
}

function cssFontOf(node: Pick<TextNode, 'style'>): string {
  return cssFont(node.style)
}

/** A line's own end caps win over strokeCap when both ends agree on round or square. */
function lineCapOf(node: SceneNode): StrokeCap {
  if (!('strokeCap' in node)) return 'none'
  if (node.type === 'line' && node.startCap === node.endCap && (node.startCap === 'round' || node.startCap === 'square')) {
    return node.startCap
  }
  return node.strokeCap
}

export class Canvas2DRenderer implements Renderer {
  private ctx: Context2D
  private dpr = 1
  private cssWidth: number
  private cssHeight: number
  private disposed = false
  private readonly target: CanvasTarget
  images: ImageSource | undefined
  fonts: FontSource | undefined
  private measurer: TextMeasurer | undefined
  /** Layouts by node object; nodes are immutable, so a changed node is a new key. */
  private layouts = new WeakMap<TextNode, TextLayout>()

  constructor(target: CanvasTarget, options: Canvas2DOptions = {}) {
    this.target = target
    this.images = options.images
    this.fonts = options.fonts
    this.measurer = options.measurer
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
    this.drawChildren(frame.scene, frame.scene.childrenOf(frame.pageId), frame.visible, stats)
    stats.ms = performance.now() - start
    return stats
  }

  dispose(): void {
    this.disposed = true
  }

  /** Drops cached text layouts, e.g. after a web font loaded. */
  clearTextCache(): void {
    this.layouts = new WeakMap()
  }

  /** The layout the renderer uses for a text node (for the text tool and selection outlines). */
  textLayout(node: TextNode): TextLayout {
    let layout = this.layouts.get(node)
    if (!layout) {
      this.fonts?.ensure(cssFontOf(node))
      for (const run of node.runs) if (run.style.fontFamily || run.style.fontWeight || run.style.italic !== undefined) {
        this.fonts?.ensure(cssFontOf({ ...node, style: { ...node.style, ...run.style } }))
      }
      this.measurer ??= canvasMeasurer(this.ctx)
      layout = layoutText(node, this.measurer)
      this.layouts.set(node, layout)
    }
    return layout
  }

  /** Size of the drawing surface in CSS pixels. */
  get size(): { width: number; height: number; dpr: number } {
    return { width: this.cssWidth, height: this.cssHeight, dpr: this.dpr }
  }

  private drawChildren(
    scene: Scene,
    children: readonly NodeId[],
    visible: ReadonlySet<NodeId> | undefined,
    stats: RenderStats,
  ): void {
    const { ctx } = this
    let masks = 0
    for (const child of children) {
      const node = scene.get(child)
      if (node && node.type !== 'page' && node.isMask && node.visible) {
        // A mask clips the siblings after it (until the end of the parent).
        ctx.save()
        masks++
        const outer = ctx.getTransform()
        ctx.transform(...scene.localMatrix(child))
        ctx.beginPath()
        const path = nodePath(ctx, node)
        ctx.setTransform(outer)
        if (path) ctx.clip(path.fillRule)
        continue
      }
      this.drawNode(scene, child, visible, stats)
    }
    for (let i = 0; i < masks; i++) ctx.restore()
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
      if (node.type === 'text') this.paintText(node)
      else this.paintFills(node)
      stats.drawn++
    }
    if (children.length > 0) {
      ctx.save()
      if (clips) {
        ctx.beginPath()
        boxPath(ctx, node.width, node.height, 'cornerRadius' in node ? node.cornerRadius : 0)
        ctx.clip()
      }
      this.drawChildren(scene, children, visible, stats)
      ctx.restore()
    }
    if (inView) this.paintStrokes(node)
    ctx.restore()
  }

  private paintText(node: TextNode): void {
    if (node.characters.length === 0) return
    const layout = this.textLayout(node)
    const { ctx } = this
    ctx.save()
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    const canSpace = 'letterSpacing' in ctx
    for (const line of layout.lines) {
      if (line.marker) this.drawGlyphs(layout, line.marker.text, line.marker.x, line.baseline, line.marker.style, canSpace)
      for (const piece of line.pieces) {
        if (!piece.isSpace) this.drawGlyphs(layout, piece.text, piece.x, line.baseline, piece.style, canSpace)
        if (piece.style.decoration !== 'none') {
          const t = Math.max(1, piece.style.fontSize / 16)
          const y = piece.style.decoration === 'underline' ? line.baseline + piece.style.fontSize * 0.12 : line.baseline - piece.style.fontSize * 0.3
          for (const paint of piece.style.fills) {
            if (!isVisiblePaint(paint) || !this.setTextFill(paint, layout)) continue
            ctx.fillRect(piece.x, y - t / 2, piece.width, t)
          }
        }
      }
    }
    ctx.restore()
  }

  private drawGlyphs(layout: TextLayout, text: string, x: number, y: number, style: PieceStyle, canSpace: boolean): void {
    const { ctx } = this
    ctx.font = style.font
    if (canSpace) ctx.letterSpacing = `${style.letterSpacing}px`
    for (const paint of style.fills) {
      if (!isVisiblePaint(paint) || !this.setTextFill(paint, layout)) continue
      if (canSpace || style.letterSpacing === 0) {
        ctx.fillText(text, x, y)
        continue
      }
      // No letterSpacing support: place characters one by one.
      let cx = x
      for (const ch of text) {
        ctx.fillText(ch, cx, y)
        cx += ctx.measureText(ch).width + style.letterSpacing
      }
    }
  }

  /** Sets fillStyle for text in node coordinates (the laid-out box). Image paints are not drawn on text. */
  private setTextFill(paint: Paint, box: { width: number; height: number }): boolean {
    const { ctx } = this
    if (paint.type === 'solid') {
      ctx.fillStyle = colorToCss(paint.color, paint.opacity)
      return true
    }
    if (paint.type === 'image') return false
    const m = gradientMatrix(paint, box.width, box.height)
    if (!m) return false
    const p = (x: number, y: number) => applyToPoint(m, { x, y })
    const c = p(0.5, 0.5)
    let g: CanvasGradient
    if (paint.type === 'linear-gradient') {
      const a = p(0, 0.5)
      const b = p(1, 0.5)
      g = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
    } else if (paint.type === 'angular-gradient' && typeof ctx.createConicGradient === 'function') {
      const e = p(1, 0.5)
      g = ctx.createConicGradient(Math.atan2(e.y - c.y, e.x - c.x), c.x, c.y)
    } else {
      const e = p(1, 0.5)
      g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, Math.hypot(e.x - c.x, e.y - c.y))
    }
    for (const stop of [...paint.stops].sort((a, b) => a.position - b.position)) {
      g.addColorStop(Math.min(1, Math.max(0, stop.position)), colorToCss(stop.color, paint.opacity))
    }
    ctx.fillStyle = g
    return true
  }

  private paintTarget(node: SceneNode, path: NodePath): PaintTarget {
    return { width: node.width, height: node.height, fillRule: path.fillRule, images: this.images }
  }

  private paintFills(node: SceneNode): void {
    if (!('fills' in node) || !node.fills.some(isVisiblePaint)) return
    const { ctx } = this
    ctx.beginPath()
    const path = nodePath(ctx, node)
    if (!path || !path.closed) return
    fillPaints(ctx, node.fills, this.paintTarget(node, path))
  }

  private paintStrokes(node: SceneNode): void {
    // Strokes on text (outlined glyphs) are not drawn yet.
    if (node.type === 'text') return
    if (!('strokes' in node) || node.strokeWeight <= 0 || !node.strokes.some(isVisiblePaint)) return
    const { ctx } = this
    ctx.beginPath()
    const path = node.type === 'vector' ? this.vectorStroke(node) : nodePath(ctx, node)
    if (!path) return
    const align = path.closed ? node.strokeAlign : 'center'
    const target = this.paintTarget(node, path)

    ctx.save()
    ctx.lineJoin = node.strokeJoin
    ctx.miterLimit = 4
    ctx.lineCap = CAP[lineCapOf(node)]
    ctx.lineWidth = align === 'center' ? node.strokeWeight : node.strokeWeight * 2
    ctx.setLineDash(node.strokeDashes.length > 0 ? node.strokeDashes : [])
    if (align === 'inside') {
      ctx.clip(path.fillRule)
    } else if (align === 'outside') {
      // Clip to everything except the shape, then draw the path again.
      ctx.beginPath()
      ctx.rect(-HUGE, -HUGE, 2 * HUGE, 2 * HUGE)
      nodePath(ctx, node)
      ctx.clip('evenodd')
      ctx.beginPath()
      nodePath(ctx, node)
    }
    strokePaints(ctx, node.strokes, target)
    ctx.restore()

    if (node.type === 'line') this.paintArrows(node, target)
  }

  private vectorStroke(node: Extract<SceneNode, { type: 'vector' }>): NodePath {
    vectorStrokePath(this.ctx, node.vectorNetwork)
    return { closed: node.vectorNetwork.regions.length > 0, fillRule: 'nonzero' }
  }

  /** Arrow heads at the ends of a line, in the stroke paints. */
  private paintArrows(node: Extract<SceneNode, { type: 'line' }>, target: PaintTarget): void {
    const { ctx } = this
    const ends: Array<[StrokeCap, number, number]> = [
      [node.startCap, 0, -1],
      [node.endCap, node.width, 1],
    ]
    for (const [cap, x, dir] of ends) {
      if (cap !== 'arrow-lines' && cap !== 'arrow-equilateral') continue
      const size = Math.max(6, node.strokeWeight * 3)
      ctx.save()
      ctx.beginPath()
      if (cap === 'arrow-lines') {
        const back = x - dir * size
        ctx.moveTo(back, -size * 0.6)
        ctx.lineTo(x, 0)
        ctx.lineTo(back, size * 0.6)
        ctx.lineWidth = node.strokeWeight
        ctx.lineJoin = 'miter'
        ctx.lineCap = 'round'
        ctx.setLineDash([])
        strokePaints(ctx, node.strokes, target)
      } else {
        const back = x - dir * size * 1.2
        ctx.moveTo(x + dir * node.strokeWeight * 0.5, 0)
        ctx.lineTo(back, -size * 0.7)
        ctx.lineTo(back, size * 0.7)
        ctx.closePath()
        fillPaints(ctx, node.strokes, target)
      }
      ctx.restore()
    }
  }
}
