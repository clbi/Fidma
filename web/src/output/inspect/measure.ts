// Distances between the selection and the hovered layer (O-05), shown in
// inspect mode or while Alt is held, like redlines in a handoff.
import type { Rect, Scene, Viewport } from '../../canvas'
import type { NodeId, Vec2 } from '../../doc/schema.ts'

export const MEASURE_COLOR = '#f24822'

/** A distance line in world coordinates. */
export interface Measurement {
  from: Vec2
  to: Vec2
  value: number
}

const mid = (a: number, b: number) => (a + b) / 2

/**
 * The distances between a (the selection) and b (the hovered layer). Apart
 * on an axis: the gap. Overlapping or nested: the distance between each pair
 * of matching edges that differ.
 */
export function measure(a: Rect, b: Rect): Measurement[] {
  const out: Measurement[] = []
  const apartX = a.maxX <= b.minX || b.maxX <= a.minX
  const apartY = a.maxY <= b.minY || b.maxY <= a.minY
  // Where a line along one axis runs on the other: through the overlap, or
  // through a's middle.
  const y = apartY ? mid(a.minY, a.maxY) : mid(Math.max(a.minY, b.minY), Math.min(a.maxY, b.maxY))
  const x = apartX ? mid(a.minX, a.maxX) : mid(Math.max(a.minX, b.minX), Math.min(a.maxX, b.maxX))
  if (apartX || apartY) {
    if (apartX) {
      const [l, r] = a.maxX <= b.minX ? [a.maxX, b.minX] : [b.maxX, a.minX]
      if (r > l) out.push({ from: { x: l, y }, to: { x: r, y }, value: r - l })
    }
    if (apartY) {
      const [t, btm] = a.maxY <= b.minY ? [a.maxY, b.minY] : [b.maxY, a.minY]
      if (btm > t) out.push({ from: { x, y: t }, to: { x, y: btm }, value: btm - t })
    }
    return out
  }
  const edge = (from: Vec2, to: Vec2) => {
    const value = Math.abs(to.x - from.x) + Math.abs(to.y - from.y)
    if (value > 0) out.push({ from, to, value })
  }
  const ay = mid(a.minY, a.maxY)
  const ax = mid(a.minX, a.maxX)
  edge({ x: Math.min(a.minX, b.minX), y: ay }, { x: Math.max(a.minX, b.minX), y: ay })
  edge({ x: Math.min(a.maxX, b.maxX), y: ay }, { x: Math.max(a.maxX, b.maxX), y: ay })
  edge({ x: ax, y: Math.min(a.minY, b.minY) }, { x: ax, y: Math.max(a.minY, b.minY) })
  edge({ x: ax, y: Math.min(a.maxY, b.maxY) }, { x: ax, y: Math.max(a.maxY, b.maxY) })
  return out
}

function label(n: number): string {
  return String(Math.round(n * 100) / 100)
}

/** Draws the distances between the selection's bounds and the hovered node. */
export function drawMeasurements(ctx: CanvasRenderingContext2D, viewport: Viewport, scene: Scene, selection: readonly NodeId[], hover: NodeId | null): void {
  if (!hover || selection.length === 0 || selection.includes(hover) || !scene.has(hover)) return
  const ids = selection.filter((id) => scene.has(id))
  if (ids.length === 0) return
  const bounds = ids.map((id) => scene.worldBounds(id))
  const a: Rect = {
    minX: Math.min(...bounds.map((r) => r.minX)),
    minY: Math.min(...bounds.map((r) => r.minY)),
    maxX: Math.max(...bounds.map((r) => r.maxX)),
    maxY: Math.max(...bounds.map((r) => r.maxY)),
  }
  const b = scene.worldBounds(hover)
  ctx.save()
  ctx.strokeStyle = MEASURE_COLOR
  ctx.lineWidth = 1
  // The hovered layer's outline.
  const p = viewport.worldToScreen({ x: b.minX, y: b.minY })
  const q = viewport.worldToScreen({ x: b.maxX, y: b.maxY })
  ctx.strokeRect(Math.round(p.x) + 0.5, Math.round(p.y) + 0.5, Math.round(q.x - p.x), Math.round(q.y - p.y))
  ctx.font = '11px system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  for (const m of measure(a, b)) {
    const s = viewport.worldToScreen(m.from)
    const e = viewport.worldToScreen(m.to)
    ctx.beginPath()
    ctx.moveTo(Math.round(s.x) + 0.5, Math.round(s.y) + 0.5)
    ctx.lineTo(Math.round(e.x) + 0.5, Math.round(e.y) + 0.5)
    ctx.stroke()
    const text = label(m.value)
    const w = ctx.measureText(text).width + 8
    const cx = (s.x + e.x) / 2
    const cy = (s.y + e.y) / 2
    const horizontal = s.y === e.y
    const x = Math.round(horizontal ? cx - w / 2 : cx + 4)
    const y = Math.round(horizontal ? cy + 4 : cy - 8)
    ctx.fillStyle = MEASURE_COLOR
    ctx.fillRect(x, y, w, 16)
    ctx.fillStyle = '#ffffff'
    ctx.fillText(text, x + 4, y + 8)
  }
  ctx.restore()
}
