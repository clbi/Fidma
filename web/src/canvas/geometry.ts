/**
 * Geometry library (C-06): cubic Bézier math, outlines of nodes as curves,
 * bounds, flattening to polygons, point and distance tests, and boolean
 * operations (union, subtract, intersect, exclude).
 *
 * Curves are cubic Béziers; a straight segment is a cubic whose control
 * points sit on its ends. Node outlines come from `paths.ts` through a
 * `PathBuilder`, so the renderer, hit testing, export and booleans share one
 * definition of every shape.
 *
 * Boolean operations run on flattened outlines with Clipper2 and return
 * polygons (straight segments). Fitting curves back onto the result is left
 * for later; at the default tolerance the polygons are visually exact.
 */
import { booleanOpD, ClipType, FillRule, unionD, type PathsD } from 'clipper2-ts'
import type { SceneNode, Vec2, VectorNetwork, WindingRule } from '../doc/schema'
import { applyToPoint, type Matrix, type Rect } from './math'
import { nodePath, vectorStrokePath, type PathSink } from './paths'

// ---------------------------------------------------------------------------
// Béziers
// ---------------------------------------------------------------------------

/** A cubic Bézier: start, two control points, end. */
export type Bezier = readonly [Vec2, Vec2, Vec2, Vec2]

export function lineBezier(a: Vec2, b: Vec2): Bezier {
  return [a, a, b, b]
}

export function isLine(b: Bezier): boolean {
  const [p0, p1, p2, p3] = b
  return (p1.x === p0.x && p1.y === p0.y && p2.x === p3.x && p2.y === p3.y) || collinearControls(b)
}

function collinearControls([p0, p1, p2, p3]: Bezier): boolean {
  const dx = p3.x - p0.x
  const dy = p3.y - p0.y
  const len = Math.hypot(dx, dy)
  if (len === 0) return p1.x === p0.x && p1.y === p0.y && p2.x === p0.x && p2.y === p0.y
  const off = (p: Vec2) => Math.abs((p.x - p0.x) * dy - (p.y - p0.y) * dx) / len
  const along = (p: Vec2) => ((p.x - p0.x) * dx + (p.y - p0.y) * dy) / (len * len)
  return off(p1) < 1e-9 && off(p2) < 1e-9 && along(p1) >= 0 && along(p1) <= 1 && along(p2) >= 0 && along(p2) <= 1
}

export function bezierPoint([p0, p1, p2, p3]: Bezier, t: number): Vec2 {
  const u = 1 - t
  const a = u * u * u
  const b = 3 * u * u * t
  const c = 3 * u * t * t
  const d = t * t * t
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y }
}

/** First derivative (tangent, not normalised). */
export function bezierDerivative([p0, p1, p2, p3]: Bezier, t: number): Vec2 {
  const u = 1 - t
  return {
    x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  }
}

/** Splits at t into two curves (de Casteljau). */
export function splitBezier([p0, p1, p2, p3]: Bezier, t: number): [Bezier, Bezier] {
  const lerp = (a: Vec2, b: Vec2) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  const a = lerp(p0, p1)
  const b = lerp(p1, p2)
  const c = lerp(p2, p3)
  const d = lerp(a, b)
  const e = lerp(b, c)
  const f = lerp(d, e)
  return [
    [p0, a, d, f],
    [f, e, c, p3],
  ]
}

/** Roots in (0,1) of a·t² + b·t + c. */
function quadRoots(a: number, b: number, c: number): number[] {
  const out: number[] = []
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) out.push(-c / b)
  } else {
    const disc = b * b - 4 * a * c
    if (disc >= 0) {
      const s = Math.sqrt(disc)
      out.push((-b + s) / (2 * a), (-b - s) / (2 * a))
    }
  }
  return out.filter((t) => t > 0 && t < 1)
}

/** Exact bounds of a cubic, from the roots of its derivative. */
export function bezierBounds(b: Bezier): Rect {
  const [p0, p1, p2, p3] = b
  const ts = [0, 1]
  for (const k of ['x', 'y'] as const) {
    // Derivative coefficients of the cubic in one axis.
    const a = 3 * (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k])
    const bb = 6 * (p0[k] - 2 * p1[k] + p2[k])
    const c = 3 * (p1[k] - p0[k])
    ts.push(...quadRoots(a, bb, c))
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const t of ts) {
    const p = bezierPoint(b, t)
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  return { minX, minY, maxX, maxY }
}

/** How far the control points stray from the chord; small means flat. */
function flatness([p0, p1, p2, p3]: Bezier): number {
  const ux = 3 * p1.x - 2 * p0.x - p3.x
  const uy = 3 * p1.y - 2 * p0.y - p3.y
  const vx = 3 * p2.x - p0.x - 2 * p3.x
  const vy = 3 * p2.y - p0.y - 2 * p3.y
  return (Math.max(ux * ux, vx * vx) + Math.max(uy * uy, vy * vy)) / 16
}

/**
 * Points along the curve, without its start, so that the polyline stays
 * within `tolerance` of it.
 */
export function flattenBezier(b: Bezier, tolerance = 0.25, out: Vec2[] = []): Vec2[] {
  if (isLine(b) || flatness(b) <= tolerance * tolerance) {
    out.push(b[3])
    return out
  }
  const [l, r] = splitBezier(b, 0.5)
  flattenBezier(l, tolerance, out)
  flattenBezier(r, tolerance, out)
  return out
}

export function bezierLength(b: Bezier, tolerance = 0.05): number {
  let len = 0
  let prev = b[0]
  for (const p of flattenBezier(b, tolerance)) {
    len += Math.hypot(p.x - prev.x, p.y - prev.y)
    prev = p
  }
  return len
}

/** The parameter and point on the curve nearest to `p`. */
export function nearestOnBezier(b: Bezier, p: Vec2): { t: number; point: Vec2; distance: number } {
  // Coarse sampling, then refine around the best sample by bisection on the distance.
  const N = 32
  let bestT = 0
  let best = Infinity
  for (let i = 0; i <= N; i++) {
    const t = i / N
    const q = bezierPoint(b, t)
    const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2
    if (d < best) {
      best = d
      bestT = t
    }
  }
  let step = 1 / N
  for (let i = 0; i < 24; i++) {
    step /= 2
    for (const t of [bestT - step, bestT + step]) {
      if (t < 0 || t > 1) continue
      const q = bezierPoint(b, t)
      const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2
      if (d < best) {
        best = d
        bestT = t
      }
    }
  }
  return { t: bestT, point: bezierPoint(b, bestT), distance: Math.sqrt(best) }
}

// ---------------------------------------------------------------------------
// Paths as curves
// ---------------------------------------------------------------------------

export interface Contour {
  start: Vec2
  segments: Bezier[]
  closed: boolean
}

export interface Shape {
  contours: Contour[]
  fillRule: WindingRule
  /** False for open outlines (lines, open vector paths). */
  closed: boolean
}

/** Cubic approximation of an elliptical arc of at most 90°. */
function arcSegment(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): Bezier {
  const k = (4 / 3) * Math.tan((a1 - a0) / 4)
  const c0 = Math.cos(a0)
  const s0 = Math.sin(a0)
  const c1 = Math.cos(a1)
  const s1 = Math.sin(a1)
  return [
    { x: cx + rx * c0, y: cy + ry * s0 },
    { x: cx + rx * (c0 - k * s0), y: cy + ry * (s0 + k * c0) },
    { x: cx + rx * (c1 + k * s1), y: cy + ry * (s1 - k * c1) },
    { x: cx + rx * c1, y: cy + ry * s1 },
  ]
}

/**
 * A path sink that records curves, with the semantics of Canvas paths:
 * `ellipse` and `arcTo` connect to the current point with a line, `rect`
 * adds a closed contour.
 */
export class PathBuilder implements PathSink {
  contours: Contour[] = []
  private current: Contour | null = null
  private pen: Vec2 | null = null

  moveTo(x: number, y: number): void {
    this.current = { start: { x, y }, segments: [], closed: false }
    this.contours.push(this.current)
    this.pen = { x, y }
  }

  lineTo(x: number, y: number): void {
    if (!this.pen) return this.moveTo(x, y)
    this.add(lineBezier(this.pen, { x, y }))
  }

  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
    if (!this.pen) this.moveTo(c1x, c1y)
    this.add([this.pen!, { x: c1x, y: c1y }, { x: c2x, y: c2y }, { x, y }])
  }

  closePath(): void {
    if (!this.current || !this.pen) return
    const s = this.current.start
    if (Math.abs(this.pen.x - s.x) > 1e-9 || Math.abs(this.pen.y - s.y) > 1e-9) this.add(lineBezier(this.pen, s))
    this.current.closed = true
    this.pen = { ...s }
    // Drawing after closePath starts a new contour at the same point.
    this.current = null
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y)
    this.lineTo(x + w, y)
    this.lineTo(x + w, y + h)
    this.lineTo(x, y + h)
    this.closePath()
    this.moveTo(x, y)
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, rotation: number, a0: number, a1: number, ccw = false): void {
    if (rotation !== 0) throw new Error('PathBuilder: rotated ellipses are not supported')
    let sweep = a1 - a0
    const tau = 2 * Math.PI
    if (!ccw && sweep < 0) sweep = (sweep % tau) + tau
    if (ccw && sweep > 0) sweep = (sweep % tau) - tau
    if (Math.abs(sweep) > tau) sweep = Math.sign(sweep) * tau
    const start = { x: cx + rx * Math.cos(a0), y: cy + ry * Math.sin(a0) }
    if (!this.pen) this.moveTo(start.x, start.y)
    else if (Math.abs(this.pen.x - start.x) > 1e-9 || Math.abs(this.pen.y - start.y) > 1e-9) this.lineTo(start.x, start.y)
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9))
    for (let i = 0; i < n; i++) {
      const s = a0 + (sweep * i) / n
      const e = a0 + (sweep * (i + 1)) / n
      const seg = arcSegment(cx, cy, rx, ry, s, e)
      this.add([this.pen!, seg[1], seg[2], seg[3]])
    }
  }

  /** Canvas arcTo: a line towards (x1,y1), then a circular arc tangent to both lines. */
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    if (!this.pen) return this.moveTo(x1, y1)
    const p0 = this.pen
    const v1 = { x: p0.x - x1, y: p0.y - y1 }
    const v2 = { x: x2 - x1, y: y2 - y1 }
    const l1 = Math.hypot(v1.x, v1.y)
    const l2 = Math.hypot(v2.x, v2.y)
    const cross = v1.x * v2.y - v1.y * v2.x
    if (r <= 0 || l1 === 0 || l2 === 0 || Math.abs(cross) < 1e-12) return this.lineTo(x1, y1)
    const angle = Math.acos(Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (l1 * l2))))
    const d = r / Math.tan(angle / 2)
    const t1 = { x: x1 + (v1.x / l1) * d, y: y1 + (v1.y / l1) * d }
    const t2 = { x: x1 + (v2.x / l2) * d, y: y1 + (v2.y / l2) * d }
    this.lineTo(t1.x, t1.y)
    // Circle centre lies along the bisector.
    const bis = { x: v1.x / l1 + v2.x / l2, y: v1.y / l1 + v2.y / l2 }
    const bl = Math.hypot(bis.x, bis.y)
    const h = r / Math.sin(angle / 2)
    const c = { x: x1 + (bis.x / bl) * h, y: y1 + (bis.y / bl) * h }
    const a0 = Math.atan2(t1.y - c.y, t1.x - c.x)
    let a1 = Math.atan2(t2.y - c.y, t2.x - c.x)
    let sweep = a1 - a0
    if (sweep > Math.PI) sweep -= 2 * Math.PI
    if (sweep < -Math.PI) sweep += 2 * Math.PI
    a1 = a0 + sweep
    const seg = arcSegment(c.x, c.y, r, r, a0, a1)
    this.add([this.pen!, seg[1], seg[2], seg[3]])
  }

  private add(b: Bezier): void {
    if (!this.current) {
      this.current = { start: this.pen ?? b[0], segments: [], closed: false }
      this.contours.push(this.current)
    }
    this.current.segments.push(b)
    this.pen = b[3]
  }

  /** The recorded contours without empty ones. */
  result(): Contour[] {
    return this.contours.filter((c) => c.segments.length > 0)
  }
}

/** The outline of a node as curves, in node coordinates; null for groups. */
export function nodeShape(node: SceneNode): Shape | null {
  const b = new PathBuilder()
  const info = nodePath(b, node)
  if (!info) return null
  return { contours: b.result(), fillRule: info.fillRule, closed: info.closed }
}

/** All segments of a vector network (what its stroke follows). */
export function vectorStrokeShape(net: VectorNetwork): Shape {
  const b = new PathBuilder()
  vectorStrokePath(b, net)
  return { contours: b.result(), fillRule: 'nonzero', closed: false }
}

export function transformShape(shape: Shape, m: Matrix): Shape {
  const t = (p: Vec2) => applyToPoint(m, p)
  return {
    ...shape,
    contours: shape.contours.map((c) => ({
      start: t(c.start),
      closed: c.closed,
      segments: c.segments.map((s) => [t(s[0]), t(s[1]), t(s[2]), t(s[3])] as Bezier),
    })),
  }
}

export function shapeBounds(shape: Shape): Rect | null {
  let out: Rect | null = null
  for (const c of shape.contours) {
    for (const s of c.segments) {
      const r = bezierBounds(s)
      out = out
        ? { minX: Math.min(out.minX, r.minX), minY: Math.min(out.minY, r.minY), maxX: Math.max(out.maxX, r.maxX), maxY: Math.max(out.maxY, r.maxY) }
        : r
    }
  }
  return out
}

/** Polylines of every contour (closed ones without the repeated first point). */
export function flattenShape(shape: Shape, tolerance = 0.25): Vec2[][] {
  return shape.contours.map((c) => {
    const pts: Vec2[] = [c.start]
    for (const s of c.segments) flattenBezier(s, tolerance, pts)
    if (c.closed && pts.length > 1) {
      const a = pts[0]
      const b = pts[pts.length - 1]
      if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) pts.pop()
    }
    return pts
  })
}

/** Winding number of the polygons around a point. */
export function windingNumber(polys: readonly Vec2[][], p: Vec2): number {
  let wn = 0
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]
      const b = poly[(i + 1) % poly.length]
      const isLeft = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y)
      if (a.y <= p.y) {
        if (b.y > p.y && isLeft > 0) wn++
      } else if (b.y <= p.y && isLeft < 0) wn--
    }
  }
  return wn
}

export function pointInPolygons(polys: readonly Vec2[][], p: Vec2, rule: WindingRule): boolean {
  const wn = windingNumber(polys, p)
  return rule === 'evenodd' ? wn % 2 !== 0 : wn !== 0
}

/** Distance from a point to the nearest segment of the polylines. */
export function distanceToPolylines(polys: readonly Vec2[][], p: Vec2, closed: boolean): number {
  let best = Infinity
  for (const poly of polys) {
    const n = closed ? poly.length : poly.length - 1
    if (poly.length === 1) best = Math.min(best, Math.hypot(p.x - poly[0].x, p.y - poly[0].y))
    for (let i = 0; i < n; i++) {
      const a = poly[i]
      const b = poly[(i + 1) % poly.length]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len2 = dx * dx + dy * dy
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
      best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)))
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Boolean operations
// ---------------------------------------------------------------------------

export type BooleanOperation = 'union' | 'subtract' | 'intersect' | 'exclude'

/** A filled outline in a shared coordinate space (e.g. the parent's). */
export interface BooleanInput {
  polygons: Vec2[][]
  fillRule: WindingRule
}

const toPaths = (polys: readonly Vec2[][]): PathsD => polys.filter((p) => p.length >= 3).map((p) => p.map(({ x, y }) => ({ x, y })))
const fromPaths = (paths: PathsD): Vec2[][] => paths.map((p) => p.map(({ x, y }) => ({ x, y })))

/** Decimal places Clipper keeps (it works on integers internally). */
const PRECISION = 4

/** Resolves a polygon set with its own fill rule into simple, non-overlapping polygons. */
function normalize(input: BooleanInput): PathsD {
  return unionD(toPaths(input.polygons), input.fillRule === 'evenodd' ? FillRule.EvenOdd : FillRule.NonZero, PRECISION)
}

/**
 * Figma-style boolean of several shapes, in paint order (bottom first):
 * union of all; the bottom one minus all others; the area all share; the
 * area covered an odd number of times. The result uses the non-zero rule.
 */
export function booleanOperation(op: BooleanOperation, inputs: readonly BooleanInput[]): Vec2[][] {
  if (inputs.length === 0) return []
  const shapes = inputs.map(normalize)
  const nz = FillRule.NonZero
  let result: PathsD
  switch (op) {
    case 'union':
      result = unionD(shapes.flat(), nz, PRECISION)
      break
    case 'subtract':
      result = shapes.length === 1 ? shapes[0] : booleanOpD(ClipType.Difference, shapes[0], unionD(shapes.slice(1).flat(), nz, PRECISION), nz, PRECISION)
      break
    case 'intersect':
      result = shapes.slice(1).reduce((acc, s) => booleanOpD(ClipType.Intersection, acc, s, nz, PRECISION), shapes[0])
      break
    case 'exclude':
      result = shapes.slice(1).reduce((acc, s) => booleanOpD(ClipType.Xor, acc, s, nz, PRECISION), shapes[0])
      break
  }
  return fromPaths(result)
}

/** Signed area (positive when clockwise on screen, y down). */
export function polygonArea(poly: readonly Vec2[]): number {
  let a = 0
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    a += p.x * q.y - q.x * p.y
  }
  return a / 2
}

/** Polygons as a vector network of straight segments with one region (non-zero rule). */
export function polygonsToVectorNetwork(polys: readonly Vec2[][], offset: Vec2 = { x: 0, y: 0 }): VectorNetwork {
  const net: VectorNetwork = { vertices: [], segments: [], regions: [] }
  const loops: number[][] = []
  const zero = { x: 0, y: 0 }
  for (const poly of polys) {
    if (poly.length < 3) continue
    const first = net.vertices.length
    for (const p of poly) net.vertices.push({ x: p.x - offset.x, y: p.y - offset.y })
    const loop: number[] = []
    for (let i = 0; i < poly.length; i++) {
      loop.push(net.segments.length)
      net.segments.push({
        start: first + i,
        end: first + ((i + 1) % poly.length),
        tangentStart: { ...zero },
        tangentEnd: { ...zero },
      })
    }
    loops.push(loop)
  }
  if (loops.length > 0) net.regions.push({ windingRule: 'nonzero', loops })
  return net
}
