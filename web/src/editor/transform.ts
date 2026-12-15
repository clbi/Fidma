/**
 * Geometry of selection and transform (E-03): the selection frame, its
 * handles, and the node patches that move, resize and rotate produce.
 *
 * Everything here is pure: it reads the scene and returns patches, so the
 * tool can write them to the FileDoc in one transaction per pointer move.
 */
import {
  applyToPoint,
  boxCorners,
  invert,
  multiply,
  rotation as rotationMatrix,
  translation,
  unionRects,
  type Matrix,
  type Scene,
} from '../canvas'
import type { NodeId, SceneNode, Vec2 } from '../doc/schema.ts'

/** The fields a transform writes. */
export interface PlacementPatch {
  x?: number
  y?: number
  width?: number
  height?: number
  rotation?: number
  flipX?: boolean
  flipY?: boolean
}

export type Patches = Map<NodeId, PlacementPatch>

/**
 * The box handles are drawn on: a matrix from frame coordinates to world
 * coordinates and a size. One node gets its own rotated box (before flips, so
 * the top left handle stays top left); several nodes get their axis-aligned
 * union in world coordinates.
 */
export interface SelectionFrame {
  matrix: Matrix
  width: number
  height: number
}

export type Corner = 'nw' | 'ne' | 'se' | 'sw'
export type Edge = 'n' | 'e' | 's' | 'w'
export type HandleKind = Corner | Edge

const EPS = 1e-9

function sceneNode(scene: Scene, id: NodeId): SceneNode | null {
  const node = scene.get(id)
  return node && node.type !== 'page' ? node : null
}

/** World matrix of a node without its flip: parent world × translate × rotate. */
export function unflippedMatrix(scene: Scene, id: NodeId): Matrix {
  const node = sceneNode(scene, id)
  if (!node) return [1, 0, 0, 1, 0, 0]
  const parent = scene.parentOf(id)
  const parentWorld = parent === null ? ([1, 0, 0, 1, 0, 0] as Matrix) : scene.worldMatrix(parent)
  return multiply(parentWorld, multiply(translation(node.x, node.y), rotationMatrix(node.rotation)))
}

/** Drops ids whose ancestor is also in the list, so a node is never transformed twice. */
export function topLevel(scene: Scene, ids: Iterable<NodeId>): NodeId[] {
  const set = new Set(ids)
  return [...set].filter((id) => sceneNode(scene, id) && !scene.ancestorsOf(id).some((a) => set.has(a)))
}

export function selectionFrame(scene: Scene, ids: Iterable<NodeId>): SelectionFrame | null {
  const list = topLevel(scene, ids)
  if (list.length === 0) return null
  if (list.length === 1) {
    const node = sceneNode(scene, list[0])!
    return { matrix: unflippedMatrix(scene, list[0]), width: node.width, height: node.height }
  }
  const bounds = unionRects(list.map((id) => scene.worldBounds(id)))!
  return {
    matrix: translation(bounds.minX, bounds.minY),
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
  }
}

export function frameCorners(frame: SelectionFrame): [Vec2, Vec2, Vec2, Vec2] {
  return boxCorners(frame.matrix, frame.width, frame.height)
}

export function frameCenter(frame: SelectionFrame): Vec2 {
  return applyToPoint(frame.matrix, { x: frame.width / 2, y: frame.height / 2 })
}

/** Handle positions in frame coordinates. */
export function handlePoint(kind: HandleKind, width: number, height: number): Vec2 {
  const x = kind.includes('w') ? 0 : kind.includes('e') ? width : width / 2
  const y = kind.includes('n') ? 0 : kind.includes('s') ? height : height / 2
  return { x, y }
}

export type FrameHit = { type: 'resize'; handle: HandleKind } | { type: 'rotate'; corner: Corner } | { type: 'inside' }

/**
 * What a world point touches on the selection frame. Sizes are in world
 * units, so the caller divides its pixel sizes by the zoom.
 */
export function hitFrame(
  frame: SelectionFrame,
  p: Vec2,
  sizes: { handle: number; edge: number; rotate: number },
): FrameHit | null {
  const inv = invert(frame.matrix)
  if (!inv) return null
  const q = applyToPoint(inv, p)
  const { width: w, height: h } = frame
  const corners: Corner[] = ['nw', 'ne', 'se', 'sw']
  for (const c of corners) {
    const hp = handlePoint(c, w, h)
    if (Math.abs(q.x - hp.x) <= sizes.handle && Math.abs(q.y - hp.y) <= sizes.handle) return { type: 'resize', handle: c }
  }
  const nearX = q.x >= -sizes.edge && q.x <= w + sizes.edge
  const nearY = q.y >= -sizes.edge && q.y <= h + sizes.edge
  if (nearX && Math.abs(q.y) <= sizes.edge) return { type: 'resize', handle: 'n' }
  if (nearX && Math.abs(q.y - h) <= sizes.edge) return { type: 'resize', handle: 's' }
  if (nearY && Math.abs(q.x) <= sizes.edge) return { type: 'resize', handle: 'w' }
  if (nearY && Math.abs(q.x - w) <= sizes.edge) return { type: 'resize', handle: 'e' }
  if (q.x > 0 && q.x < w && q.y > 0 && q.y < h) return { type: 'inside' }
  for (const c of corners) {
    const hp = handlePoint(c, w, h)
    // Rotation zones sit just outside each corner.
    const ox = c.includes('w') ? hp.x - q.x : q.x - hp.x
    const oy = c.includes('n') ? hp.y - q.y : q.y - hp.y
    if (ox >= -sizes.handle && oy >= -sizes.handle && Math.hypot(Math.max(ox, 0), Math.max(oy, 0)) <= sizes.rotate) {
      return { type: 'rotate', corner: c }
    }
  }
  return null
}

function parentWorld(scene: Scene, id: NodeId): Matrix {
  const parent = scene.parentOf(id)
  return parent === null ? [1, 0, 0, 1, 0, 0] : scene.worldMatrix(parent)
}

/** A world vector in the parent's coordinates (linear part only). */
function toParentVector(scene: Scene, id: NodeId, v: Vec2): Vec2 {
  const [a, b, c, d] = parentWorld(scene, id)
  const inv = invert([a, b, c, d, 0, 0])
  return inv ? applyToPoint(inv, v) : v
}

/** Moves nodes by a world delta. Shift locks the larger axis. */
export function moveNodes(scene: Scene, ids: Iterable<NodeId>, delta: Vec2, opts: { shift?: boolean } = {}): Patches {
  let d = delta
  if (opts.shift) d = Math.abs(d.x) >= Math.abs(d.y) ? { x: d.x, y: 0 } : { x: 0, y: d.y }
  const patches: Patches = new Map()
  for (const id of topLevel(scene, ids)) {
    const node = sceneNode(scene, id)!
    const local = toParentVector(scene, id, d)
    patches.set(id, { x: node.x + local.x, y: node.y + local.y })
  }
  return patches
}

export interface ResizeOptions {
  /** Keep the aspect ratio. */
  shift?: boolean
  /** Resize from the center. */
  alt?: boolean
}

/**
 * The new frame box, in the old frame's coordinates, when a handle is dragged
 * to a world point. The box may be inverted (x1 < x0) when the handle crosses
 * the opposite side; that flips the selection.
 */
export function resizeBox(
  frame: SelectionFrame,
  handle: HandleKind,
  p: Vec2,
  opts: ResizeOptions = {},
): { x0: number; y0: number; x1: number; y1: number } {
  const inv = invert(frame.matrix)
  const q = inv ? applyToPoint(inv, p) : p
  const { width: w, height: h } = frame
  let x0 = 0
  let y0 = 0
  let x1 = w
  let y1 = h
  const movesX = handle.includes('w') || handle.includes('e')
  const movesY = handle.includes('n') || handle.includes('s')
  if (handle.includes('w')) x0 = q.x
  if (handle.includes('e')) x1 = q.x
  if (handle.includes('n')) y0 = q.y
  if (handle.includes('s')) y1 = q.y

  if (opts.shift && w > EPS && h > EPS) {
    // Corners scale both axes by the larger factor; an edge scales the other axis around the center.
    const sx = (x1 - x0) / w
    const sy = (y1 - y0) / h
    const s = movesX && movesY ? Math.max(Math.abs(sx), Math.abs(sy)) : Math.abs(movesX ? sx : sy)
    const sxs = movesX ? s * (Math.sign(sx) || 1) : s
    const sys = movesY ? s * (Math.sign(sy) || 1) : s
    const nw = w * sxs
    const nh = h * sys
    if (movesX) {
      if (handle.includes('w')) x0 = x1 - nw
      else x1 = x0 + nw
    } else {
      x0 = (w - nw) / 2
      x1 = x0 + nw
    }
    if (movesY) {
      if (handle.includes('n')) y0 = y1 - nh
      else y1 = y0 + nh
    } else {
      y0 = (h - nh) / 2
      y1 = y0 + nh
    }
  }

  if (opts.alt) {
    // Mirror the moved sides around the center.
    if (movesX) {
      if (handle.includes('w')) x1 = w - x0
      else x0 = w - x1
    }
    if (movesY) {
      if (handle.includes('n')) y1 = h - y0
      else y0 = h - y1
    }
  }
  return { x0, y0, x1, y1 }
}

/** Resizes the selection so its frame becomes `box` (from resizeBox). */
export function resizeNodes(
  scene: Scene,
  ids: Iterable<NodeId>,
  frame: SelectionFrame,
  box: { x0: number; y0: number; x1: number; y1: number },
): Patches {
  const list = topLevel(scene, ids)
  const patches: Patches = new Map()
  if (list.length === 1) {
    const id = list[0]
    const node = sceneNode(scene, id)!
    let { x0, y0 } = box
    let bw = box.x1 - box.x0
    let bh = box.y1 - box.y0
    let { flipX, flipY } = node
    if (bw < 0) {
      x0 += bw
      bw = -bw
      flipX = !flipX
    }
    if (bh < 0) {
      y0 += bh
      bh = -bh
      flipY = !flipY
    }
    // The new top left in the node's unflipped box, turned into the parent's axes.
    const offset = applyToPoint(rotationMatrix(node.rotation), { x: x0, y: y0 })
    patches.set(id, { x: node.x + offset.x, y: node.y + offset.y, width: bw, height: bh, flipX, flipY })
    return patches
  }

  // Several nodes: scale the frame (axis aligned in world space) around its box.
  const { width: w, height: h } = frame
  const sx = w > EPS ? (box.x1 - box.x0) / w : 1
  const sy = h > EPS ? (box.y1 - box.y0) / h : 1
  const toFrame = invert(frame.matrix)!
  const map = (p: Vec2): Vec2 => {
    const q = applyToPoint(toFrame, p)
    return applyToPoint(frame.matrix, { x: box.x0 + q.x * sx, y: box.y0 + q.y * sy })
  }
  for (const id of list) {
    const node = sceneNode(scene, id)!
    const world = scene.worldMatrix(id)
    const parent = parentWorld(scene, id)
    const axisAligned = Math.abs(world[1]) < EPS && Math.abs(world[2]) < EPS
    const parentPlain = parent[0] === 1 && parent[3] === 1 && Math.abs(parent[1]) < EPS && Math.abs(parent[2]) < EPS
    const bounds = scene.worldBounds(id)
    if (axisAligned && parentPlain && node.rotation === 0) {
      const a = map({ x: bounds.minX, y: bounds.minY })
      const b = map({ x: bounds.maxX, y: bounds.maxY })
      patches.set(id, {
        x: Math.min(a.x, b.x) - parent[4],
        y: Math.min(a.y, b.y) - parent[5],
        width: Math.abs(b.x - a.x),
        height: Math.abs(b.y - a.y),
        flipX: sx < 0 ? !node.flipX : node.flipX,
        flipY: sy < 0 ? !node.flipY : node.flipY,
      })
    } else {
      // Rotated nodes keep their size and follow the scaled frame with their center.
      const c = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 }
      const nc = map(c)
      const local = toParentVector(scene, id, { x: nc.x - c.x, y: nc.y - c.y })
      patches.set(id, { x: node.x + local.x, y: node.y + local.y })
    }
  }
  return patches
}

/** Angle in degrees of the pointer around a center, clockwise on screen. */
export function angleAround(center: Vec2, p: Vec2): number {
  return (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI
}

/** Wraps an angle into (-180, 180]. */
export function normalizeAngle(deg: number): number {
  let a = deg % 360
  if (a <= -180) a += 360
  if (a > 180) a -= 360
  return a === 0 ? 0 : a
}

/**
 * Rotates nodes by `delta` degrees around a world point. With `snap`, one
 * node lands on a multiple of the snap angle; several nodes turn by one.
 */
export function rotateNodes(
  scene: Scene,
  ids: Iterable<NodeId>,
  center: Vec2,
  delta: number,
  opts: { snap?: number } = {},
): Patches {
  const list = topLevel(scene, ids)
  let d = delta
  if (opts.snap) {
    if (list.length === 1) {
      const node = sceneNode(scene, list[0])!
      d = Math.round((node.rotation + d) / opts.snap) * opts.snap - node.rotation
    } else {
      d = Math.round(d / opts.snap) * opts.snap
    }
  }
  const turn = multiply(translation(center.x, center.y), multiply(rotationMatrix(d), translation(-center.x, -center.y)))
  const patches: Patches = new Map()
  for (const id of list) {
    const node = sceneNode(scene, id)!
    const parent = parentWorld(scene, id)
    const toParent = invert(parent) ?? [1, 0, 0, 1, 0, 0]
    const origin = applyToPoint(parent, { x: node.x, y: node.y })
    const moved = applyToPoint(toParent, applyToPoint(turn, origin))
    // A mirrored parent turns its children the other way.
    const sign = parent[0] * parent[3] - parent[1] * parent[2] < 0 ? -1 : 1
    patches.set(id, { x: moved.x, y: moved.y, rotation: normalizeAngle(node.rotation + sign * d) })
  }
  return patches
}
