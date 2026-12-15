/**
 * Geometry primitives for the canvas engine: 2D affine matrices, points and
 * axis-aligned rectangles.
 *
 * A matrix is the schema's `Transform` tuple [a, b, c, d, e, f], the same
 * order as Canvas 2D `setTransform(a, b, c, d, e, f)`:
 *
 *   | a c e |   x' = a*x + c*y + e
 *   | b d f |   y' = b*x + d*y + f
 *   | 0 0 1 |
 */
import type { Transform, Vec2 } from '../doc/schema'

export type Matrix = Transform

/** Axis-aligned rectangle. The field names match what `rbush` stores. */
export interface Rect {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** m1 · m2: the matrix that applies m2 first, then m1. */
export function multiply(m1: Matrix, m2: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = m1
  const [a2, b2, c2, d2, e2, f2] = m2
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ]
}

/** The inverse matrix, or null when the matrix is singular (zero scale). */
export function invert(m: Matrix): Matrix | null {
  const [a, b, c, d, e, f] = m
  const det = a * d - b * c
  if (det === 0 || !Number.isFinite(det)) return null
  const inv = 1 / det
  return [d * inv, -b * inv, -c * inv, a * inv, (c * f - d * e) * inv, (b * e - a * f) * inv]
}

export function applyToPoint(m: Matrix, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }
}

export function translation(x: number, y: number): Matrix {
  return [1, 0, 0, 1, x, y]
}

export function scaling(sx: number, sy = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0]
}

/** Rotation by degrees, clockwise on screen (y points down). */
export function rotation(degrees: number): Matrix {
  const r = (degrees * Math.PI) / 180
  const cos = Math.cos(r)
  const sin = Math.sin(r)
  return [cos, sin, -sin, cos, 0, 0]
}

/** The fields of a node that place it in its parent. */
export interface Placement {
  x: number
  y: number
  width: number
  height: number
  rotation: number
  flipX: boolean
  flipY: boolean
}

/**
 * The node's local matrix: from its own coordinates (0,0 top left, width and
 * height along the axes) to its parent's. Rotation turns around the top left
 * (schema `SceneFields.rotation`); a flip mirrors the node inside its own box,
 * so flipping does not move it.
 */
export function localMatrix(p: Placement): Matrix {
  let m = translation(p.x, p.y)
  if (p.rotation !== 0) m = multiply(m, rotation(p.rotation))
  if (p.flipX || p.flipY) {
    m = multiply(m, [p.flipX ? -1 : 1, 0, 0, p.flipY ? -1 : 1, p.flipX ? p.width : 0, p.flipY ? p.height : 0])
  }
  return m
}

/** The four corners of the box (0,0)-(w,h) under a matrix, clockwise from top left. */
export function boxCorners(m: Matrix, width: number, height: number): [Vec2, Vec2, Vec2, Vec2] {
  return [
    applyToPoint(m, { x: 0, y: 0 }),
    applyToPoint(m, { x: width, y: 0 }),
    applyToPoint(m, { x: width, y: height }),
    applyToPoint(m, { x: 0, y: height }),
  ]
}

export function rectFromPoints(points: readonly Vec2[]): Rect {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

/** The axis-aligned bounds of the box (0,0)-(w,h) under a matrix. */
export function boundsOfBox(m: Matrix, width: number, height: number): Rect {
  return rectFromPoints(boxCorners(m, width, height))
}

export function rectFromXYWH(x: number, y: number, width: number, height: number): Rect {
  return {
    minX: Math.min(x, x + width),
    minY: Math.min(y, y + height),
    maxX: Math.max(x, x + width),
    maxY: Math.max(y, y + height),
  }
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

export function rectContains(outer: Rect, inner: Rect): boolean {
  return inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY
}

export function rectContainsPoint(r: Rect, p: Vec2): boolean {
  return p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY
}

/** The smallest rectangle around all given rectangles, or null for none. */
export function unionRects(rects: Iterable<Rect>): Rect | null {
  let out: Rect | null = null
  for (const r of rects) {
    if (!out) out = { ...r }
    else {
      if (r.minX < out.minX) out.minX = r.minX
      if (r.minY < out.minY) out.minY = r.minY
      if (r.maxX > out.maxX) out.maxX = r.maxX
      if (r.maxY > out.maxY) out.maxY = r.maxY
    }
  }
  return out
}

export function expandRect(r: Rect, by: number): Rect {
  return { minX: r.minX - by, minY: r.minY - by, maxX: r.maxX + by, maxY: r.maxY + by }
}
