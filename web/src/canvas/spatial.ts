/**
 * Spatial index, hit testing and viewport culling (C-03).
 *
 * One `rbush` R-tree per page holds the world bounds of every scene node,
 * widened by its stroke. The index follows the scene through its change
 * events; changes are queued and applied on the next query, so a drag that
 * moves a node many times between frames costs one update.
 *
 * Candidates from the tree are then tested exactly in the node's own
 * coordinates (so rotation and flips are handled), and against every
 * ancestor that clips its content.
 */
import RBush from 'rbush'
import type { NodeId, SceneNode, Vec2 } from '../doc/schema'
import { distanceToPolylines, flattenShape, nodeShape, pointInPolygons, vectorStrokeShape } from './geometry'
import { applyToPoint, boxCorners, expandRect, invert, rectContains, type Rect } from './math'
import type { Scene, SceneChange } from './scene'

interface Item extends Rect {
  id: NodeId
  page: NodeId
}

export interface PointHitOptions {
  /** Extra distance, in world units, that still counts as a hit (e.g. 4 / zoom). Default 0. */
  tolerance?: number
  /** Include locked nodes. Default false. */
  includeLocked?: boolean
  /** Only consider nodes this returns true for. */
  filter?: (id: NodeId) => boolean
}

export interface RectHitOptions {
  /** 'intersect' (default): any part touches the rect. 'contain': the whole node is inside it. */
  mode?: 'intersect' | 'contain'
  includeLocked?: boolean
  filter?: (id: NodeId) => boolean
}

/** How far the stroke reaches outside the node's box. */
function strokeOutset(node: SceneNode): number {
  if (!('strokes' in node) || node.strokes.length === 0 || node.strokeWeight <= 0) return 0
  if (node.type === 'line') return node.strokeWeight / 2
  switch (node.strokeAlign) {
    case 'inside':
      return 0
    case 'center':
      return node.strokeWeight / 2
    case 'outside':
      return node.strokeWeight
  }
}

export class SpatialIndex {
  private readonly scene: Scene
  private trees = new Map<NodeId, RBush<Item>>()
  private items = new Map<NodeId, Item>()
  private pending = new Set<NodeId>()
  private unsubscribe: () => void

  constructor(scene: Scene) {
    this.scene = scene
    this.rebuild()
    this.unsubscribe = scene.subscribe((change) => this.onChange(change))
  }

  dispose(): void {
    this.unsubscribe()
    this.trees.clear()
    this.items.clear()
  }

  /** Number of indexed nodes. */
  get size(): number {
    this.flush()
    return this.items.size
  }

  /** Reloads everything from the scene (bulk load, fastest for a whole file). */
  rebuild(): void {
    this.trees.clear()
    this.items.clear()
    this.pending.clear()
    const byPage = new Map<NodeId, Item[]>()
    for (const id of this.scene.sceneNodeIds()) {
      const item = this.makeItem(id)
      if (!item) continue
      this.items.set(id, item)
      let list = byPage.get(item.page)
      if (!list) byPage.set(item.page, (list = []))
      list.push(item)
    }
    for (const [page, list] of byPage) this.tree(page).load(list)
  }

  /** Nodes whose bounds touch a world rect: the visible set for the renderer. */
  cull(rect: Rect, pageId: NodeId): Set<NodeId> {
    this.flush()
    const out = new Set<NodeId>()
    const tree = this.trees.get(pageId)
    if (!tree) return out
    for (const item of tree.search(rect)) out.add(item.id)
    return out
  }

  /** Nodes whose (stroke-widened) bounds touch a world rect, unordered. No exact test. */
  search(rect: Rect, pageId: NodeId): NodeId[] {
    return [...this.cull(rect, pageId)]
  }

  /** All nodes under a world point, topmost first. Groups are hit through their children only. */
  hitTestPointAll(p: Vec2, pageId: NodeId, options: PointHitOptions = {}): NodeId[] {
    this.flush()
    const tree = this.trees.get(pageId)
    if (!tree) return []
    const tol = options.tolerance ?? 0
    const hits: NodeId[] = []
    for (const item of tree.search({ minX: p.x - tol, minY: p.y - tol, maxX: p.x + tol, maxY: p.y + tol })) {
      const id = item.id
      if (options.filter && !options.filter(id)) continue
      if (!this.selectable(id, options.includeLocked)) continue
      const node = this.scene.get(id) as SceneNode
      if (!this.containsPoint(id, node, p, tol)) continue
      if (!this.insideClips(id, p)) continue
      hits.push(id)
    }
    return this.topmostFirst(hits)
  }

  /** The topmost node under a world point, or null. */
  hitTestPoint(p: Vec2, pageId: NodeId, options: PointHitOptions = {}): NodeId | null {
    return this.hitTestPointAll(p, pageId, options)[0] ?? null
  }

  /**
   * Nodes touched by (or inside) a world rect, topmost first, for marquee
   * selection. The test uses each node's rotated box; a part of a node that
   * a clipping ancestor hides does not count only if the whole ancestor is
   * outside the rect (an approximation; exact shapes come with C-06).
   */
  hitTestRect(rect: Rect, pageId: NodeId, options: RectHitOptions = {}): NodeId[] {
    this.flush()
    const tree = this.trees.get(pageId)
    if (!tree) return []
    const contain = options.mode === 'contain'
    const hits: NodeId[] = []
    for (const item of tree.search(rect)) {
      const id = item.id
      if (options.filter && !options.filter(id)) continue
      if (!this.selectable(id, options.includeLocked)) continue
      const node = this.scene.get(id) as SceneNode
      const corners = boxCorners(this.scene.worldMatrix(id), node.width, node.height)
      if (contain) {
        if (!corners.every((c) => c.x >= rect.minX && c.x <= rect.maxX && c.y >= rect.minY && c.y <= rect.maxY)) continue
      } else if (!quadIntersectsRect(corners, rect)) continue
      if (!this.clipsTouchRect(id, rect)) continue
      hits.push(id)
    }
    return this.topmostFirst(hits)
  }

  private tree(page: NodeId): RBush<Item> {
    let tree = this.trees.get(page)
    if (!tree) this.trees.set(page, (tree = new RBush<Item>()))
    return tree
  }

  private makeItem(id: NodeId): Item | null {
    const node = this.scene.get(id)
    const page = this.scene.pageOf(id)
    if (!node || node.type === 'page' || page === null) return null
    const bounds = expandRect(this.scene.worldBounds(id), strokeOutset(node))
    return { ...bounds, id, page }
  }

  private onChange(change: SceneChange): void {
    for (const id of change.removed) this.pending.add(id)
    for (const id of change.changed) this.pending.add(id)
    // A structural change can move nodes between pages; their ids are in `changed`.
  }

  private flush(): void {
    if (this.pending.size === 0) return
    // Many changes at once (paste, file load): rebuilding is faster than one by one.
    if (this.pending.size > 2000 && this.pending.size > this.items.size / 2) {
      this.rebuild()
      return
    }
    for (const id of this.pending) {
      const old = this.items.get(id)
      if (old) {
        this.trees.get(old.page)?.remove(old)
        this.items.delete(id)
      }
      const item = this.makeItem(id)
      if (item) {
        this.items.set(id, item)
        this.tree(item.page).insert(item)
      }
    }
    this.pending.clear()
  }

  private selectable(id: NodeId, includeLocked = false): boolean {
    if (!this.scene.isVisible(id)) return false
    if (!includeLocked && this.scene.isLocked(id)) return false
    return true
  }

  private topmostFirst(ids: NodeId[]): NodeId[] {
    return ids.sort((a, b) => this.scene.paintOrder(b) - this.scene.paintOrder(a))
  }

  private toLocal(id: NodeId, p: Vec2): Vec2 | null {
    const inv = invert(this.scene.worldMatrix(id))
    return inv ? applyToPoint(inv, p) : null
  }

  private containsPoint(id: NodeId, node: SceneNode, p: Vec2, tol: number): boolean {
    if (node.type === 'group') return false
    const local = this.toLocal(id, p)
    if (!local) return false
    const stroke = strokeOutset(node)
    const { width: w, height: h } = node
    switch (node.type) {
      case 'line': {
        const reach = Math.max(stroke, tol)
        const x = Math.min(Math.max(local.x, Math.min(0, w)), Math.max(0, w))
        return Math.hypot(local.x - x, local.y) <= reach
      }
      case 'ellipse':
        return pointInEllipse(local, w, h, node.arcStart, node.arcEnd, node.innerRadius, stroke + tol)
      case 'polygon':
      case 'star':
      case 'vector': {
        const outline = outlineOf(node)
        if (outline.closed && pointInPolygons(outline.fill, local, outline.fillRule)) return true
        const reach = Math.max(stroke, tol)
        if (reach <= 0 && outline.closed) return false
        // Open paths can always be grabbed within a few units, like lines.
        return distanceToPolylines(outline.stroke, local, outline.closed) <= Math.max(reach, outline.closed ? 0 : 1)
      }
      default: {
        const radius = 'cornerRadius' in node ? node.cornerRadius : 0
        return pointInRoundedBox(local, w, h, radius, stroke + tol)
      }
    }
  }

  /** The point is inside every ancestor that clips its content. */
  private insideClips(id: NodeId, p: Vec2): boolean {
    for (const ancestor of this.scene.ancestorsOf(id)) {
      const node = this.scene.get(ancestor)
      if (!node || node.type === 'page' || !('clipsContent' in node) || !node.clipsContent) continue
      const local = this.toLocal(ancestor, p)
      if (!local) return false
      const radius = 'cornerRadius' in node ? node.cornerRadius : 0
      if (!pointInRoundedBox(local, node.width, node.height, radius, 0)) return false
    }
    return true
  }

  private clipsTouchRect(id: NodeId, rect: Rect): boolean {
    for (const ancestor of this.scene.ancestorsOf(id)) {
      const node = this.scene.get(ancestor)
      if (!node || node.type === 'page' || !('clipsContent' in node) || !node.clipsContent) continue
      const corners = boxCorners(this.scene.worldMatrix(ancestor), node.width, node.height)
      if (!quadIntersectsRect(corners, rect)) return false
    }
    return true
  }
}

interface Outline {
  fill: { x: number; y: number }[][]
  stroke: { x: number; y: number }[][]
  fillRule: 'nonzero' | 'evenodd'
  closed: boolean
}

/** Flattened outlines by node object; nodes are immutable, so edits make new keys. */
const outlines = new WeakMap<SceneNode, Outline>()

function outlineOf(node: SceneNode): Outline {
  let o = outlines.get(node)
  if (!o) {
    const shape = nodeShape(node)
    const fill = shape ? flattenShape(shape, 0.5) : []
    const stroke = node.type === 'vector' ? flattenShape(vectorStrokeShape(node.vectorNetwork), 0.5) : fill
    o = { fill, stroke, fillRule: shape?.fillRule ?? 'nonzero', closed: shape?.closed ?? false }
    outlines.set(node, o)
  }
  return o
}

/** Point in the box (0,0)-(w,h) with corner radii, grown by `grow` on every side. */
export function pointInRoundedBox(p: Vec2, w: number, h: number, radius: number | number[], grow: number): boolean {
  const minX = Math.min(0, w) - grow
  const maxX = Math.max(0, w) + grow
  const minY = Math.min(0, h) - grow
  const maxY = Math.max(0, h) + grow
  if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) return false
  const radii = typeof radius === 'number' ? [radius, radius, radius, radius] : radius
  if (radii.every((r) => r <= 0)) return true
  const aw = Math.abs(w)
  const ah = Math.abs(h)
  const scale = Math.min(1, ...[aw / (radii[0] + radii[1]), aw / (radii[3] + radii[2]), ah / (radii[0] + radii[3]), ah / (radii[1] + radii[2])].filter(Number.isFinite))
  // Corner centres: top left, top right, bottom right, bottom left.
  const corners: Array<[number, number, number, number]> = [
    [0, 0, 1, 1],
    [aw, 0, -1, 1],
    [aw, ah, -1, -1],
    [0, ah, 1, -1],
  ]
  const x = p.x - Math.min(0, w)
  const y = p.y - Math.min(0, h)
  for (let i = 0; i < 4; i++) {
    const r = Math.max(0, radii[i] * scale)
    if (r === 0) continue
    const [cx0, cy0, sx, sy] = corners[i]
    const cx = cx0 + sx * r
    const cy = cy0 + sy * r
    // Only the corner square needs the circle test.
    if ((x - cx) * sx < 0 && (y - cy) * sy < 0 && Math.hypot(x - cx, y - cy) > r + grow) return false
  }
  return true
}

/** Point in an ellipse (or arc / ring) inscribed in (0,0)-(w,h), grown by `grow`. */
export function pointInEllipse(
  p: Vec2,
  w: number,
  h: number,
  arcStart = 0,
  arcEnd = 2 * Math.PI,
  inner = 0,
  grow = 0,
): boolean {
  const rx = Math.abs(w) / 2 + grow
  const ry = Math.abs(h) / 2 + grow
  if (rx <= 0 || ry <= 0) return false
  const dx = p.x - w / 2
  const dy = p.y - h / 2
  const d = (dx / rx) ** 2 + (dy / ry) ** 2
  if (d > 1) return false
  if (inner > 0) {
    const irx = Math.max(0, (Math.abs(w) / 2) * inner - grow)
    const iry = Math.max(0, (Math.abs(h) / 2) * inner - grow)
    if (irx > 0 && iry > 0 && (dx / irx) ** 2 + (dy / iry) ** 2 < 1) return false
  }
  const sweep = arcEnd - arcStart
  if (Math.abs(sweep) >= 2 * Math.PI - 1e-9) return true
  // Angle in the ellipse's parameter space, matching Canvas ellipse() angles.
  const angle = Math.atan2(dy / ry, dx / rx)
  const tau = 2 * Math.PI
  const rel = (((angle - arcStart) % tau) + tau) % tau
  return sweep >= 0 ? rel <= sweep : rel >= tau + sweep
}

/** Separating axis test between a convex quad (world corners) and an axis-aligned rect. */
export function quadIntersectsRect(quad: readonly Vec2[], rect: Rect): boolean {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const c of quad) {
    minX = Math.min(minX, c.x)
    minY = Math.min(minY, c.y)
    maxX = Math.max(maxX, c.x)
    maxY = Math.max(maxY, c.y)
  }
  if (maxX < rect.minX || minX > rect.maxX || maxY < rect.minY || minY > rect.maxY) return false
  if (rectContains(rect, { minX, minY, maxX, maxY })) return true
  const rectCorners = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ]
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]
    const b = quad[(i + 1) % quad.length]
    const nx = -(b.y - a.y)
    const ny = b.x - a.x
    if (nx === 0 && ny === 0) continue
    let qMin = Infinity
    let qMax = -Infinity
    for (const c of quad) {
      const v = c.x * nx + c.y * ny
      qMin = Math.min(qMin, v)
      qMax = Math.max(qMax, v)
    }
    let rMin = Infinity
    let rMax = -Infinity
    for (const c of rectCorners) {
      const v = c.x * nx + c.y * ny
      rMin = Math.min(rMin, v)
      rMax = Math.max(rMax, v)
    }
    if (qMax < rMin || qMin > rMax) return false
  }
  return true
}
