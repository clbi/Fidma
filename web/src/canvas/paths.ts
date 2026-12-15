/**
 * Outlines of nodes in their own coordinates (0,0 top left), written to any
 * path sink: a Canvas 2D context, a Path2D, or a recorder (SVG export, O-01).
 */
import type { CornerRadii, SceneNode, VectorNetwork, WindingRule } from '../doc/schema'

/** The path methods shared by CanvasRenderingContext2D and Path2D. */
export type PathSink = Pick<
  CanvasPath,
  'moveTo' | 'lineTo' | 'bezierCurveTo' | 'arcTo' | 'ellipse' | 'rect' | 'closePath'
>

export interface NodePath {
  /** False for open outlines (lines, open vector paths): they are stroked, never filled. */
  closed: boolean
  fillRule: WindingRule
}

/** Corner radii clamped so opposite corners never overlap (CSS rules). */
export function clampRadii(radius: number | CornerRadii, width: number, height: number): CornerRadii {
  const r: CornerRadii = typeof radius === 'number' ? [radius, radius, radius, radius] : [...radius]
  const w = Math.abs(width)
  const h = Math.abs(height)
  for (let i = 0; i < 4; i++) r[i] = Math.max(0, r[i])
  const ratio = (side: number, sum: number) => (sum > 0 ? side / sum : Infinity)
  const f = Math.min(1, ratio(w, r[0] + r[1]), ratio(w, r[3] + r[2]), ratio(h, r[0] + r[3]), ratio(h, r[1] + r[2]))
  return f < 1 ? (r.map((v) => v * f) as CornerRadii) : r
}

export function boxPath(sink: PathSink, w: number, h: number, radius: number | CornerRadii = 0): void {
  const [tl, tr, br, bl] = clampRadii(radius, w, h)
  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    sink.rect(0, 0, w, h)
    return
  }
  sink.moveTo(tl, 0)
  sink.arcTo(w, 0, w, h, tr)
  sink.arcTo(w, h, 0, h, br)
  sink.arcTo(0, h, 0, 0, bl)
  sink.arcTo(0, 0, w, 0, tl)
  sink.closePath()
}

export function ellipsePath(sink: PathSink, w: number, h: number, arcStart = 0, arcEnd = 2 * Math.PI, inner = 0): void {
  const rx = Math.abs(w) / 2
  const ry = Math.abs(h) / 2
  const cx = w / 2
  const cy = h / 2
  const full = Math.abs(arcEnd - arcStart) >= 2 * Math.PI - 1e-9
  if (full && inner <= 0) {
    sink.moveTo(cx + rx, cy)
    sink.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI)
    sink.closePath()
    return
  }
  if (full) {
    // Ring: two closed ellipses in opposite directions (holes with nonzero too).
    sink.moveTo(cx + rx, cy)
    sink.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI)
    sink.closePath()
    sink.moveTo(cx + rx * inner, cy)
    sink.ellipse(cx, cy, rx * inner, ry * inner, 0, 2 * Math.PI, 0, true)
    sink.closePath()
    return
  }
  sink.moveTo(cx + rx * Math.cos(arcStart), cy + ry * Math.sin(arcStart))
  sink.ellipse(cx, cy, rx, ry, 0, arcStart, arcEnd)
  if (inner > 0) sink.ellipse(cx, cy, rx * inner, ry * inner, 0, arcEnd, arcStart, true)
  else sink.lineTo(cx, cy)
  sink.closePath()
}

/** Vertices of a regular polygon or star in the box, first point at the top centre. */
export function polygonPoints(w: number, h: number, count: number, inner?: number): Array<{ x: number; y: number }> {
  const n = Math.max(3, Math.round(count))
  const steps = inner === undefined ? n : n * 2
  const points = []
  for (let i = 0; i < steps; i++) {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / steps
    const r = inner !== undefined && i % 2 === 1 ? inner : 1
    points.push({ x: w / 2 + (Math.cos(angle) * r * w) / 2, y: h / 2 + (Math.sin(angle) * r * h) / 2 })
  }
  return points
}

/** A closed polygon with an optional radius at every corner. */
export function roundedPolygonPath(sink: PathSink, points: ReadonlyArray<{ x: number; y: number }>, radius = 0): void {
  const n = points.length
  if (n < 2) return
  if (radius <= 0) {
    sink.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < n; i++) sink.lineTo(points[i].x, points[i].y)
    sink.closePath()
    return
  }
  // Start halfway along the last edge so every corner is an arcTo.
  const last = points[n - 1]
  sink.moveTo((last.x + points[0].x) / 2, (last.y + points[0].y) / 2)
  for (let i = 0; i < n; i++) {
    const p = points[i]
    const next = points[(i + 1) % n]
    const prev = points[(i - 1 + n) % n]
    // The radius may not exceed what fits on the shorter neighbouring half-edge.
    const fit = Math.min(Math.hypot(p.x - prev.x, p.y - prev.y), Math.hypot(next.x - p.x, next.y - p.y)) / 2
    const a1 = Math.atan2(prev.y - p.y, prev.x - p.x)
    const a2 = Math.atan2(next.y - p.y, next.x - p.x)
    const half = Math.abs(((a2 - a1 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) / 2
    const r = Math.min(radius, fit * Math.tan(half))
    sink.arcTo(p.x, p.y, next.x, next.y, Math.max(0, r))
  }
  sink.closePath()
}

/** Segments of a vector network, as one sub-path per chain of connected segments. */
export function vectorStrokePath(sink: PathSink, net: VectorNetwork): void {
  let penAt = -1
  for (const seg of net.segments) {
    const a = net.vertices[seg.start]
    const b = net.vertices[seg.end]
    if (!a || !b) continue
    if (penAt !== seg.start) sink.moveTo(a.x, a.y)
    segmentTo(sink, a, b, seg.tangentStart, seg.tangentEnd)
    penAt = seg.end
  }
}

function segmentTo(
  sink: PathSink,
  a: { x: number; y: number },
  b: { x: number; y: number },
  ta: { x: number; y: number },
  tb: { x: number; y: number },
): void {
  if (ta.x === 0 && ta.y === 0 && tb.x === 0 && tb.y === 0) sink.lineTo(b.x, b.y)
  else sink.bezierCurveTo(a.x + ta.x, a.y + ta.y, b.x + tb.x, b.y + tb.y, b.x, b.y)
}

/**
 * The closed loops of the vector network's regions. Each loop lists segment
 * indexes; the direction of each segment is followed from the shared vertex.
 */
export function vectorFillPath(sink: PathSink, net: VectorNetwork, regionIndex?: number): WindingRule {
  let rule: WindingRule = 'nonzero'
  net.regions.forEach((region, ri) => {
    if (regionIndex !== undefined && ri !== regionIndex) return
    rule = region.windingRule
    for (const loop of region.loops) {
      let current = -1
      loop.forEach((si, k) => {
        const seg = net.segments[si]
        if (!seg) return
        // Walk the segment forwards or backwards so loops chain up.
        let forward = true
        if (k === 0) {
          const next = net.segments[loop[1]]
          if (next && (seg.start === next.start || seg.start === next.end)) forward = false
          const startV = net.vertices[forward ? seg.start : seg.end]
          if (!startV) return
          sink.moveTo(startV.x, startV.y)
          current = forward ? seg.start : seg.end
        } else {
          forward = seg.start === current
        }
        const from = forward ? seg.start : seg.end
        const to = forward ? seg.end : seg.start
        const a = net.vertices[from]
        const b = net.vertices[to]
        if (!a || !b) return
        if (forward) segmentTo(sink, a, b, seg.tangentStart, seg.tangentEnd)
        else segmentTo(sink, a, b, seg.tangentEnd, seg.tangentStart)
        current = to
      })
      sink.closePath()
    }
  })
  return rule
}

/** Node types whose outline is a (rounded) box. */
export const BOX_TYPES: ReadonlySet<string> = new Set([
  'frame',
  'rectangle',
  'image',
  'component',
  'component-set',
  'instance',
  'text',
])

/**
 * Writes the node's outline to `sink`. Returns null for nodes without an
 * outline of their own (groups). Text nodes return their box; glyphs are
 * drawn by the text renderer (C-05).
 */
export function nodePath(sink: PathSink, node: SceneNode): NodePath | null {
  switch (node.type) {
    case 'group':
      return null
    case 'ellipse':
      ellipsePath(sink, node.width, node.height, node.arcStart, node.arcEnd, node.innerRadius)
      return { closed: true, fillRule: 'nonzero' }
    case 'line':
      sink.moveTo(0, 0)
      sink.lineTo(node.width, 0)
      return { closed: false, fillRule: 'nonzero' }
    case 'polygon':
      roundedPolygonPath(sink, polygonPoints(node.width, node.height, node.pointCount), cornerOf(node.cornerRadius))
      return { closed: true, fillRule: 'nonzero' }
    case 'star':
      roundedPolygonPath(
        sink,
        polygonPoints(node.width, node.height, node.pointCount, node.innerRadius),
        cornerOf(node.cornerRadius),
      )
      return { closed: true, fillRule: 'nonzero' }
    case 'vector': {
      const net = node.vectorNetwork
      if (net.regions.length > 0) {
        const fillRule = vectorFillPath(sink, net)
        return { closed: true, fillRule }
      }
      vectorStrokePath(sink, net)
      return { closed: false, fillRule: 'nonzero' }
    }
    case 'text':
      boxPath(sink, node.width, node.height, 0)
      return { closed: true, fillRule: 'nonzero' }
    default:
      boxPath(sink, node.width, node.height, node.cornerRadius)
      return { closed: true, fillRule: 'nonzero' }
  }
}

function cornerOf(radius: number | CornerRadii): number {
  return typeof radius === 'number' ? radius : radius[0]
}
