/**
 * Smart guides and snapping (E-09): while a selection moves or resizes, its
 * edges and center snap to the edges and centers of nearby layers, and the
 * lines it snapped to are drawn as guides.
 *
 * Everything is in world coordinates and axis aligned; callers pass the
 * threshold in world units (screen pixels divided by the zoom).
 */
import type { Rect, Scene, Viewport } from '../canvas'
import type { NodeId, Vec2 } from '../doc/schema.ts'

/** Distance in CSS pixels within which a line snaps. */
export const SNAP_PIXELS = 5
export const GUIDE_COLOR = '#f24822'

/** A guide line: at `at` on one axis, from `from` to `to` on the other. */
export interface Guide {
  /** 'x' is a vertical line at x = at; 'y' a horizontal line at y = at. */
  axis: 'x' | 'y'
  at: number
  from: number
  to: number
}

export interface SnapResult {
  /** Offset to add to the moved rectangle. */
  dx: number
  dy: number
  guides: Guide[]
}

const EPS = 1e-6

/**
 * Rectangles a selection can snap to: the other children of the parents of
 * the moving nodes and of the page, and those parents themselves. Hidden
 * layers and the moving nodes (with their descendants) are left out.
 */
export function snapTargets(scene: Scene, pageId: NodeId, moving: Iterable<NodeId>): Rect[] {
  const ids = new Set(moving)
  const parents = new Set<NodeId>([pageId])
  for (const id of ids) {
    const parent = scene.parentOf(id)
    if (parent) parents.add(parent)
  }
  const excluded = (id: NodeId) => ids.has(id) || scene.ancestorsOf(id).some((a) => ids.has(a))
  const rects: Rect[] = []
  const seen = new Set<NodeId>()
  const add = (id: NodeId) => {
    if (seen.has(id) || excluded(id) || !scene.isVisible(id)) return
    const node = scene.get(id)
    if (!node || node.type === 'page') return
    seen.add(id)
    rects.push(scene.worldBounds(id))
  }
  for (const parent of parents) {
    add(parent)
    for (const child of scene.childrenOf(parent)) add(child)
  }
  return rects
}

function xs(r: Rect): number[] {
  return [r.minX, (r.minX + r.maxX) / 2, r.maxX]
}

function ys(r: Rect): number[] {
  return [r.minY, (r.minY + r.maxY) / 2, r.maxY]
}

/** The smallest offset, within `threshold`, that puts one of `lines` on one of `targets`. */
function bestOffset(lines: number[], targets: number[], threshold: number): number | null {
  let best: number | null = null
  for (const l of lines) {
    for (const t of targets) {
      const d = t - l
      if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d
    }
  }
  return best
}

/**
 * Snaps a rectangle to the targets. Only the axes in `axes` snap. For a
 * resize, pass the rectangle of the moving edge or corner (zero size) so
 * only that point snaps.
 */
export function snapRect(rect: Rect, targets: readonly Rect[], threshold: number, axes: { x: boolean; y: boolean } = { x: true, y: true }): SnapResult {
  const dx = axes.x ? (bestOffset(xs(rect), targets.flatMap(xs), threshold) ?? 0) : 0
  const dy = axes.y ? (bestOffset(ys(rect), targets.flatMap(ys), threshold) ?? 0) : 0
  const moved: Rect = { minX: rect.minX + dx, maxX: rect.maxX + dx, minY: rect.minY + dy, maxY: rect.maxY + dy }
  const guides: Guide[] = []
  // Every target line the moved rectangle now touches gets a guide spanning both.
  const vertical = new Map<number, Guide>()
  const horizontal = new Map<number, Guide>()
  for (const t of targets) {
    if (axes.x) {
      for (const l of xs(moved)) {
        for (const tl of xs(t)) {
          if (Math.abs(l - tl) > EPS) continue
          const key = Math.round(tl * 1000)
          const g = vertical.get(key)
          const from = Math.min(moved.minY, t.minY)
          const to = Math.max(moved.maxY, t.maxY)
          vertical.set(key, g ? { ...g, from: Math.min(g.from, from), to: Math.max(g.to, to) } : { axis: 'x', at: tl, from, to })
        }
      }
    }
    if (axes.y) {
      for (const l of ys(moved)) {
        for (const tl of ys(t)) {
          if (Math.abs(l - tl) > EPS) continue
          const key = Math.round(tl * 1000)
          const g = horizontal.get(key)
          const from = Math.min(moved.minX, t.minX)
          const to = Math.max(moved.maxX, t.maxX)
          horizontal.set(key, g ? { ...g, from: Math.min(g.from, from), to: Math.max(g.to, to) } : { axis: 'y', at: tl, from, to })
        }
      }
    }
  }
  guides.push(...vertical.values(), ...horizontal.values())
  return { dx, dy, guides }
}

/** Snaps a point; for resize handles. */
export function snapPoint(p: Vec2, targets: readonly Rect[], threshold: number, axes: { x: boolean; y: boolean }): { point: Vec2; guides: Guide[] } {
  const r = snapRect({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }, targets, threshold, axes)
  return { point: { x: p.x + r.dx, y: p.y + r.dy }, guides: r.guides }
}

/** Draws guides on the overlay, in CSS pixels. */
export function drawGuides(ctx: CanvasRenderingContext2D, viewport: Viewport, guides: readonly Guide[]): void {
  if (guides.length === 0) return
  ctx.save()
  ctx.strokeStyle = GUIDE_COLOR
  ctx.lineWidth = 1
  ctx.beginPath()
  for (const g of guides) {
    const a = viewport.worldToScreen(g.axis === 'x' ? { x: g.at, y: g.from } : { x: g.from, y: g.at })
    const b = viewport.worldToScreen(g.axis === 'x' ? { x: g.at, y: g.to } : { x: g.to, y: g.at })
    // Half pixels keep one-pixel lines sharp.
    const ax = g.axis === 'x' ? Math.round(a.x) + 0.5 : a.x
    const ay = g.axis === 'y' ? Math.round(a.y) + 0.5 : a.y
    const bx = g.axis === 'x' ? Math.round(b.x) + 0.5 : b.x
    const by = g.axis === 'y' ? Math.round(b.y) + 0.5 : b.y
    ctx.moveTo(ax, ay)
    ctx.lineTo(bx, by)
  }
  ctx.stroke()
  ctx.restore()
}
