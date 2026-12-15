/**
 * Paints for Canvas 2D (C-04): solid colours, gradients and images, applied
 * to the current path. Gradients and images are defined in the node's unit
 * box (schema `GradientPaint.transform`, `ImagePaint`), so they are set up
 * under a transform from that box to node coordinates. The path itself was
 * built before, in node coordinates; Canvas keeps it when the transform
 * changes, so only the paint follows the new transform.
 */
import type { BlendMode, Color, GradientPaint, ImagePaint, Paint, WindingRule } from '../doc/schema'
import type { ImageSource } from './images'
import { invert, multiply, scaling, type Matrix } from './math'

/** The subset of CanvasRenderingContext2D the renderer uses. */
export type Context2D = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'setTransform'
  | 'getTransform'
  | 'transform'
  | 'clearRect'
  | 'fillRect'
  | 'beginPath'
  | 'closePath'
  | 'moveTo'
  | 'lineTo'
  | 'bezierCurveTo'
  | 'arcTo'
  | 'arc'
  | 'ellipse'
  | 'rect'
  | 'fill'
  | 'stroke'
  | 'clip'
  | 'setLineDash'
  | 'createLinearGradient'
  | 'createRadialGradient'
  | 'createConicGradient'
  | 'createPattern'
  | 'drawImage'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'lineJoin'
  | 'lineCap'
  | 'miterLimit'
  | 'globalAlpha'
  | 'globalCompositeOperation'
  | 'filter'
  | 'shadowColor'
  | 'shadowBlur'
  | 'shadowOffsetX'
  | 'shadowOffsetY'
  | 'fillText'
  | 'measureText'
  | 'font'
  | 'textBaseline'
  | 'textAlign'
  | 'letterSpacing'
>

export function colorToCss(c: Color, opacity = 1): string {
  const ch = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  const a = Math.min(1, Math.max(0, c.a * opacity))
  return `rgba(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)}, ${+a.toFixed(4)})`
}

export function blendToComposite(mode: BlendMode): GlobalCompositeOperation {
  return mode === 'normal' ? 'source-over' : mode
}

export function isVisiblePaint(paint: Paint): boolean {
  return paint.visible && paint.opacity > 0
}

/** Unit box of a node (0..1) to node coordinates. */
function unitBox(width: number, height: number): Matrix {
  return scaling(width || 1, height || 1)
}

/** Gradient space to node coordinates, or null when it collapses to nothing. */
export function gradientMatrix(paint: GradientPaint, width: number, height: number): Matrix | null {
  const m = multiply(unitBox(width, height), paint.transform)
  return invert(m) ? m : null
}

function gradientStyle(ctx: Context2D, paint: GradientPaint): CanvasGradient | null {
  let g: CanvasGradient
  switch (paint.type) {
    case 'linear-gradient':
      g = ctx.createLinearGradient(0, 0.5, 1, 0.5)
      break
    case 'radial-gradient':
    // A diamond gradient is drawn as radial until a renderer needs the exact shape.
    case 'diamond-gradient':
      g = ctx.createRadialGradient(0.5, 0.5, 0, 0.5, 0.5, 0.5)
      break
    case 'angular-gradient':
      if (typeof ctx.createConicGradient !== 'function') return null
      g = ctx.createConicGradient(0, 0.5, 0.5)
      break
  }
  const stops = [...paint.stops].sort((a, b) => a.position - b.position)
  for (const stop of stops) g.addColorStop(Math.min(1, Math.max(0, stop.position)), colorToCss(stop.color))
  return g
}

/** Where an image goes in node coordinates for its scale mode. */
export function imageRect(
  paint: ImagePaint,
  image: { width: number; height: number },
  w: number,
  h: number,
): Matrix | null {
  const iw = image.width || 1
  const ih = image.height || 1
  switch (paint.scaleMode) {
    case 'fill':
    case 'fit': {
      const s = paint.scaleMode === 'fill' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih)
      return [s, 0, 0, s, (w - iw * s) / 2, (h - ih * s) / 2]
    }
    case 'crop': {
      // transform maps the image's unit square to the node's unit box.
      const t = paint.transform ?? [1, 0, 0, 1, 0, 0]
      return multiply(multiply(unitBox(w, h), t), scaling(1 / iw, 1 / ih))
    }
    case 'tile': {
      const s = paint.tileScale ?? 1
      return [s, 0, 0, s, 0, 0]
    }
  }
}

export interface PaintTarget {
  width: number
  height: number
  fillRule: WindingRule
  images?: ImageSource
}

/** Fills the current path with every visible paint, bottom to top. */
export function fillPaints(ctx: Context2D, paints: readonly Paint[], target: PaintTarget): void {
  for (const paint of paints) {
    if (!isVisiblePaint(paint)) continue
    withBlend(ctx, paint.blendMode, () => applyPaint(ctx, paint, target, 'fill'))
  }
}

/** Strokes the current path with every visible paint, bottom to top. Line settings must be set. */
export function strokePaints(ctx: Context2D, paints: readonly Paint[], target: PaintTarget): void {
  for (const paint of paints) {
    if (!isVisiblePaint(paint)) continue
    withBlend(ctx, paint.blendMode, () => applyPaint(ctx, paint, target, 'stroke'))
  }
}

function applyPaint(ctx: Context2D, paint: Paint, target: PaintTarget, mode: 'fill' | 'stroke'): void {
  const paintIt = () => (mode === 'fill' ? ctx.fill(target.fillRule) : ctx.stroke())
  if (paint.type === 'solid') {
    const css = colorToCss(paint.color, paint.opacity)
    if (mode === 'fill') ctx.fillStyle = css
    else ctx.strokeStyle = css
    paintIt()
    return
  }
  if (paint.type === 'image') {
    drawImagePaint(ctx, paint, target, mode)
    return
  }
  const m = gradientMatrix(paint, target.width, target.height)
  if (!m) return
  const style = gradientStyle(ctx, paint)
  if (!style) return
  ctx.save()
  ctx.globalAlpha *= paint.opacity
  // The line width is in node units; undo the gradient transform's scale for it.
  const lw = ctx.lineWidth
  ctx.transform(...m)
  if (mode === 'fill') ctx.fillStyle = style
  else {
    ctx.strokeStyle = style
    const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
    ctx.lineWidth = lw / s
  }
  paintIt()
  ctx.restore()
}

function drawImagePaint(ctx: Context2D, paint: ImagePaint, target: PaintTarget, mode: 'fill' | 'stroke'): void {
  const image = target.images?.get(paint.assetHash)
  if (!image) return
  const m = imageRect(paint, image, target.width, target.height)
  if (!m || !invert(m)) return
  ctx.save()
  ctx.globalAlpha *= paint.opacity
  if (paint.scaleMode === 'tile' || mode === 'stroke') {
    const pattern = ctx.createPattern(image, paint.scaleMode === 'tile' ? 'repeat' : 'no-repeat')
    if (pattern) {
      const lw = ctx.lineWidth
      ctx.transform(...m)
      if (mode === 'fill') {
        ctx.fillStyle = pattern
        ctx.fill(target.fillRule)
      } else {
        ctx.lineWidth = lw / (Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1)
        ctx.strokeStyle = pattern
        ctx.stroke()
      }
    }
  } else {
    ctx.clip(target.fillRule)
    ctx.transform(...m)
    ctx.drawImage(image, 0, 0)
  }
  ctx.restore()
}

function withBlend(ctx: Context2D, mode: BlendMode | undefined, draw: () => void): void {
  if (!mode || mode === 'normal') {
    draw()
    return
  }
  const prev = ctx.globalCompositeOperation
  ctx.globalCompositeOperation = blendToComposite(mode)
  draw()
  ctx.globalCompositeOperation = prev
}
