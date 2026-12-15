/**
 * Rulers along the top and left edges of the canvas (C-02). Tick spacing
 * adapts to the zoom so labels stay about 80 CSS pixels apart; labels are
 * world units (the coordinates designers see in the properties panel).
 */
import type { Rect } from './math'
import type { Viewport } from './viewport'

export interface Tick {
  /** Position along the ruler, in CSS pixels from the canvas edge. */
  screen: number
  /** World coordinate of the tick. */
  value: number
  /** Major ticks carry a label. */
  major: boolean
}

/** A "nice" step (1, 2 or 5 times a power of ten) at least `min`. */
export function niceStep(min: number): number {
  if (!(min > 0) || !Number.isFinite(min)) return 1
  const pow = 10 ** Math.floor(Math.log10(min))
  for (const m of [1, 2, 5, 10]) if (m * pow >= min) return m * pow
  return 10 * pow
}

/**
 * Ticks for a ruler that shows world coordinates from `start` over `length`
 * CSS pixels at `zoom`. Major ticks are at least `minLabelGap` pixels apart,
 * with 5 or 10 minor steps between them, depending on the step.
 */
export function rulerTicks(start: number, length: number, zoom: number, minLabelGap = 80): Tick[] {
  const major = niceStep(minLabelGap / zoom)
  const lead = major / 10 ** Math.floor(Math.log10(major))
  const minor = major / (lead === 2 ? 4 : lead === 5 ? 5 : 10)
  const end = start + length / zoom
  const ticks: Tick[] = []
  const first = Math.floor(start / minor)
  const last = Math.ceil(end / minor)
  if (last - first > 10_000) return ticks
  const perMajor = Math.round(major / minor)
  for (let i = first; i <= last; i++) {
    const value = i * minor
    // Avoid -0 and float noise in labels.
    const clean = Math.round(value * 1e6) / 1e6 + 0
    ticks.push({ screen: (value - start) * zoom, value: clean, major: ((i % perMajor) + perMajor) % perMajor === 0 })
  }
  return ticks
}

export interface RulerTheme {
  size: number
  background: string
  border: string
  tick: string
  text: string
  font: string
  /** Band that marks the selection's extent on the rulers. */
  highlight: string
}

export const DEFAULT_RULER_THEME: RulerTheme = {
  size: 20,
  background: '#ffffff',
  border: '#e5e5e5',
  tick: '#b3b3b3',
  text: '#808080',
  font: '10px Inter, system-ui, sans-serif',
  highlight: 'rgba(13, 153, 255, 0.15)',
}

type RulerContext = Pick<
  CanvasRenderingContext2D,
  | 'save'
  | 'restore'
  | 'setTransform'
  | 'fillRect'
  | 'fillText'
  | 'beginPath'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
  | 'translate'
  | 'rotate'
  | 'fillStyle'
  | 'strokeStyle'
  | 'lineWidth'
  | 'font'
  | 'textBaseline'
  | 'textAlign'
>

export function formatRulerValue(value: number): string {
  return Number.isInteger(value) ? String(value) : String(+value.toFixed(2))
}

/**
 * Draws both rulers on a context whose canvas covers the viewport (an overlay
 * above the scene canvas). The caller clears the overlay first. `highlight`
 * is a world rectangle, usually the selection bounds.
 */
export function drawRulers(ctx: RulerContext, viewport: Viewport, theme = DEFAULT_RULER_THEME, highlight?: Rect): void {
  const { size } = theme
  const { width, height, dpr, zoom } = viewport
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = theme.background
  ctx.fillRect(0, 0, width, size)
  ctx.fillRect(0, 0, size, height)

  if (highlight) {
    const a = viewport.worldToScreen({ x: highlight.minX, y: highlight.minY })
    const b = viewport.worldToScreen({ x: highlight.maxX, y: highlight.maxY })
    ctx.fillStyle = theme.highlight
    ctx.fillRect(Math.max(a.x, size), 0, b.x - Math.max(a.x, size), size)
    ctx.fillRect(0, Math.max(a.y, size), size, b.y - Math.max(a.y, size))
  }

  ctx.strokeStyle = theme.tick
  ctx.lineWidth = 1
  ctx.fillStyle = theme.text
  ctx.font = theme.font
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'

  ctx.beginPath()
  for (const t of rulerTicks(viewport.x, width, zoom)) {
    if (t.screen < size) continue
    const x = Math.round(t.screen) + 0.5
    ctx.moveTo(x, t.major ? size * 0.35 : size * 0.7)
    ctx.lineTo(x, size)
    if (t.major) ctx.fillText(formatRulerValue(t.value), x + 3, 2)
  }
  const vertical = rulerTicks(viewport.y, height, zoom)
  for (const t of vertical) {
    if (t.screen < size) continue
    const y = Math.round(t.screen) + 0.5
    ctx.moveTo(t.major ? size * 0.35 : size * 0.7, y)
    ctx.lineTo(size, y)
  }
  ctx.stroke()
  // Vertical labels read bottom to top.
  for (const t of vertical) {
    // Labels run upwards from the tick; skip those that would reach the corner.
    if (t.screen < size + 30 || !t.major) continue
    ctx.save()
    ctx.translate(2, Math.round(t.screen) - 3)
    ctx.rotate(-Math.PI / 2)
    ctx.fillText(formatRulerValue(t.value), 0, 0)
    ctx.restore()
  }

  ctx.strokeStyle = theme.border
  ctx.beginPath()
  ctx.moveTo(0, size - 0.5)
  ctx.lineTo(width, size - 0.5)
  ctx.moveTo(size - 0.5, 0)
  ctx.lineTo(size - 0.5, height)
  ctx.stroke()
  ctx.fillStyle = theme.background
  ctx.fillRect(0, 0, size - 0.5, size - 0.5)
  ctx.restore()
}
