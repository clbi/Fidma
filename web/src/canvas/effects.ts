/**
 * Effects for Canvas 2D (C-07): drop shadows, inner shadows, layer blur and
 * background blur.
 *
 * A node with effects is drawn into a layer (an offscreen canvas in device
 * pixels covering the node's content), then composited:
 *
 *   1. background blur: what is already drawn behind the node, blurred,
 *      clipped to the node's outline;
 *   2. drop shadows, from the layer's alpha (so they follow any content);
 *   3. the layer itself, with the node's opacity and blend mode, blurred for
 *      a layer blur;
 *   4. inner shadows, from the inverted alpha, kept inside the layer.
 *
 * Effect sizes are in node units and scale with the zoom. Canvas shadows are
 * drawn by moving the source far off the canvas and offsetting its shadow
 * back, so only the shadow lands.
 */
import type { Effect, ShadowEffect } from '../doc/schema'
import type { Rect } from './math'
import { blendToComposite, colorToCss, type Context2D } from './paint2d'

/** An offscreen canvas for layers. */
export interface LayerCanvas {
  width: number
  height: number
  getContext(contextId: '2d'): Context2D | null
}

export type LayerFactory = (width: number, height: number) => LayerCanvas | null

export const defaultLayerFactory: LayerFactory = (width, height) => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height) as unknown as LayerCanvas
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c as unknown as LayerCanvas
}

/** Largest layer side, in device pixels. Bigger content is cut to the visible area first. */
export const MAX_LAYER = 8192

export function visibleEffects(effects: readonly Effect[]): Effect[] {
  return effects.filter((e) => e.visible && (e.type === 'layer-blur' || e.type === 'background-blur' ? e.radius > 0 : true))
}

/** How far effects reach outside the content, in node units. */
export function effectMargin(effects: readonly Effect[]): number {
  let m = 0
  for (const e of effects) {
    if (e.type === 'drop-shadow') m = Math.max(m, e.radius + Math.abs(e.spread) + Math.max(Math.abs(e.offset.x), Math.abs(e.offset.y)))
    else if (e.type === 'layer-blur') m = Math.max(m, e.radius)
  }
  return m
}

/** Canvas `filter` support (Safari before 18 has none: blurs are skipped there). */
export function supportsFilter(ctx: Context2D): boolean {
  return 'filter' in ctx && typeof ctx.filter === 'string'
}

export interface Layer {
  canvas: LayerCanvas
  ctx: Context2D
  /** Device-pixel rectangle the layer covers. */
  rect: Rect
}

export function createLayer(factory: LayerFactory, rect: Rect): Layer | null {
  const w = Math.ceil(rect.maxX - rect.minX)
  const h = Math.ceil(rect.maxY - rect.minY)
  if (w <= 0 || h <= 0 || w > MAX_LAYER || h > MAX_LAYER) return null
  const canvas = factory(w, h)
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return null
  return { canvas, ctx, rect }
}

/** Draws a drop shadow of the layer's content onto `ctx` (device space). */
export function drawDropShadow(ctx: Context2D, layer: Layer, effect: ShadowEffect, scale: number, away: number): void {
  const { rect, canvas } = layer
  const w = rect.maxX - rect.minX
  const h = rect.maxY - rect.minY
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (effect.blendMode && effect.blendMode !== 'normal') ctx.globalCompositeOperation = blendToComposite(effect.blendMode)
  ctx.shadowColor = colorToCss(effect.color)
  ctx.shadowBlur = effect.radius * scale
  ctx.shadowOffsetX = away + effect.offset.x * scale
  ctx.shadowOffsetY = effect.offset.y * scale
  // Spread: grow the source around its centre (exact for boxes, close for other shapes).
  const s = effect.spread * scale
  const sw = Math.max(0, w + 2 * s)
  const sh = Math.max(0, h + 2 * s)
  ctx.drawImage(canvas as CanvasImageSource, rect.minX - s - away, rect.minY - s, sw, sh)
  ctx.restore()
}

/**
 * Draws inner shadows into the layer: the shadow of everything outside the
 * content, kept where the content is.
 */
export function drawInnerShadows(
  factory: LayerFactory,
  layer: Layer,
  effects: readonly ShadowEffect[],
  scale: number,
): void {
  if (effects.length === 0) return
  const { canvas, rect } = layer
  const w = Math.ceil(rect.maxX - rect.minX)
  const h = Math.ceil(rect.maxY - rect.minY)
  for (const effect of effects) {
    // Room around the inverse so blur and offset have something to pull in.
    const pad = Math.ceil(effect.radius * scale + Math.abs(effect.spread * scale) + Math.max(Math.abs(effect.offset.x), Math.abs(effect.offset.y)) * scale) + 2
    const inverse = createLayer(factory, { minX: 0, minY: 0, maxX: w + 2 * pad, maxY: h + 2 * pad })
    const shadow = createLayer(factory, { minX: 0, minY: 0, maxX: w, maxY: h })
    if (!inverse || !shadow) return
    inverse.ctx.fillStyle = '#000'
    inverse.ctx.fillRect(0, 0, w + 2 * pad, h + 2 * pad)
    inverse.ctx.globalCompositeOperation = 'destination-out'
    // Spread shrinks the content, so the inverse grows.
    const s = effect.spread * scale
    inverse.ctx.drawImage(canvas as CanvasImageSource, pad + s, pad + s, Math.max(0, w - 2 * s), Math.max(0, h - 2 * s))

    const away = w + 2 * pad + 10
    shadow.ctx.shadowColor = colorToCss(effect.color)
    shadow.ctx.shadowBlur = effect.radius * scale
    shadow.ctx.shadowOffsetX = away + effect.offset.x * scale
    shadow.ctx.shadowOffsetY = effect.offset.y * scale
    shadow.ctx.drawImage(inverse.canvas as CanvasImageSource, -pad - away, -pad)
    shadow.ctx.shadowColor = 'rgba(0, 0, 0, 0)'
    shadow.ctx.globalCompositeOperation = 'destination-in'
    shadow.ctx.drawImage(canvas as CanvasImageSource, 0, 0)

    layer.ctx.save()
    layer.ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (effect.blendMode && effect.blendMode !== 'normal') layer.ctx.globalCompositeOperation = blendToComposite(effect.blendMode)
    else layer.ctx.globalCompositeOperation = 'source-atop'
    layer.ctx.drawImage(shadow.canvas as CanvasImageSource, 0, 0)
    layer.ctx.restore()
  }
}
