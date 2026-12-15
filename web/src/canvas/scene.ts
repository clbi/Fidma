/**
 * The scene: the canvas engine's view of one document.
 *
 * It holds the nodes as plain schema objects, the tree derived with
 * `buildTree` (ADR 0003), and per node a cached local and world matrix and
 * world bounds. Caches are recomputed lazily: an edit only sets dirty flags on
 * the nodes it affects, and the next read recomputes what it needs.
 *
 * Listeners get one `SceneChange` per update, naming the nodes whose world
 * bounds may have changed. The spatial index (C-03) and the render loop
 * subscribe to it.
 */
import { buildTree, type FidmaNode, type NodeId, type NodeTree, type PageNode, type SceneNode } from '../doc/schema'
import { boundsOfBox, IDENTITY, localMatrix, multiply, type Matrix, type Rect } from './math'

/** Dirty flags of one node. */
export const DIRTY_LOCAL = 1 // the node's own placement changed
export const DIRTY_WORLD = 2 // an ancestor's placement changed (implies the bounds too)

/** What changed in one update. */
export interface SceneChange {
  /** Nodes that were added or changed, or whose world matrix may have changed (moved ancestors). */
  changed: ReadonlySet<NodeId>
  /** Nodes that were removed from the scene. */
  removed: ReadonlySet<NodeId>
  /** True when the tree (parents, sibling order, pages) changed. */
  structure: boolean
}

export type SceneListener = (change: SceneChange) => void

/** An update to apply: nodes to add or replace, ids to remove, and optionally a new page list. */
export interface SceneUpdate {
  set?: Iterable<FidmaNode>
  remove?: Iterable<NodeId>
  pages?: readonly NodeId[]
}

interface Entry {
  node: FidmaNode
  flags: number
  local: Matrix
  world: Matrix
  bounds: Rect
}

const PLACEMENT_KEYS = ['x', 'y', 'width', 'height', 'rotation', 'flipX', 'flipY'] as const

function placementChanged(a: FidmaNode, b: FidmaNode): boolean {
  if (a.type === 'page' || b.type === 'page') return a.type !== b.type
  for (const key of PLACEMENT_KEYS) if (a[key] !== b[key]) return true
  return false
}

function treeChanged(a: FidmaNode, b: FidmaNode): boolean {
  return a.type !== b.type || a.parentId !== b.parentId || a.index !== b.index
}

export class Scene {
  private entries = new Map<NodeId, Entry>()
  private pageIds: NodeId[] = []
  private tree: NodeTree = { pages: [], children: new Map(), parentOf: new Map(), repaired: [] }
  private order = new Map<NodeId, number>()
  private pageOfNode = new Map<NodeId, NodeId>()
  private listeners = new Set<SceneListener>()
  private _version = 0

  /** Builds a scene from nodes and the ordered page list (`doc.getArray('pages')`). */
  static fromNodes(nodes: Iterable<FidmaNode>, pageIds: readonly NodeId[]): Scene {
    const scene = new Scene()
    scene.apply({ set: nodes, pages: pageIds })
    return scene
  }

  /** Increases with every update; a renderer can compare it to skip unchanged frames. */
  get version(): number {
    return this._version
  }

  /** Page ids in display order. */
  get pages(): readonly NodeId[] {
    return this.tree.pages
  }

  get size(): number {
    return this.entries.size
  }

  subscribe(listener: SceneListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  has(id: NodeId): boolean {
    return this.entries.has(id)
  }

  get(id: NodeId): FidmaNode | undefined {
    return this.entries.get(id)?.node
  }

  /** The page node, or undefined when the id is not a page. */
  page(id: NodeId): PageNode | undefined {
    const node = this.get(id)
    return node?.type === 'page' ? node : undefined
  }

  /** Scene node ids (not pages), in no particular order. */
  sceneNodeIds(): NodeId[] {
    const ids: NodeId[] = []
    for (const [id, entry] of this.entries) if (entry.node.type !== 'page') ids.push(id)
    return ids
  }

  /** Children of a page or container, bottom to top in paint order. */
  childrenOf(id: NodeId): readonly NodeId[] {
    return this.tree.children.get(id) ?? []
  }

  /** The effective parent (after repairs), or null for pages and unknown ids. */
  parentOf(id: NodeId): NodeId | null {
    return this.tree.parentOf.get(id) ?? null
  }

  /** The page a node is on, or null for unknown ids. A page is on itself. */
  pageOf(id: NodeId): NodeId | null {
    if (this.get(id)?.type === 'page') return id
    return this.pageOfNode.get(id) ?? null
  }

  /** Ancestors from the parent up to (and including) the page. */
  ancestorsOf(id: NodeId): NodeId[] {
    const out: NodeId[] = []
    for (let p = this.parentOf(id); p !== null; p = this.parentOf(p)) out.push(p)
    return out
  }

  /** Position in paint order across the whole document; a higher number paints later (on top). */
  paintOrder(id: NodeId): number {
    return this.order.get(id) ?? -1
  }

  /** Every scene node of a page, bottom to top in paint order (depth first). */
  paintList(pageId: NodeId): NodeId[] {
    const out: NodeId[] = []
    const walk = (id: NodeId) => {
      for (const child of this.childrenOf(id)) {
        out.push(child)
        walk(child)
      }
    }
    walk(pageId)
    return out
  }

  /** Local matrix: node coordinates to parent coordinates. Identity for pages. */
  localMatrix(id: NodeId): Matrix {
    const entry = this.entries.get(id)
    if (!entry) return IDENTITY
    if (entry.flags & DIRTY_LOCAL) {
      entry.local = entry.node.type === 'page' ? IDENTITY : localMatrix(entry.node)
      entry.flags &= ~DIRTY_LOCAL
      entry.flags |= DIRTY_WORLD
    }
    return entry.local
  }

  /** World matrix: node coordinates to page (world) coordinates. */
  worldMatrix(id: NodeId): Matrix {
    const entry = this.entries.get(id)
    if (!entry) return IDENTITY
    const local = this.localMatrix(id)
    if (entry.flags & DIRTY_WORLD) {
      const parent = this.parentOf(id)
      entry.world = parent === null ? local : multiply(this.worldMatrix(parent), local)
      entry.bounds = this.computeBounds(entry)
      entry.flags &= ~DIRTY_WORLD
    }
    return entry.world
  }

  /**
   * World bounds of the node's own box (0,0)-(width,height), axis aligned.
   * Strokes outside the box and effects are not included; hit testing adds a
   * tolerance instead. Pages have empty bounds.
   */
  worldBounds(id: NodeId): Rect {
    this.worldMatrix(id)
    return this.entries.get(id)?.bounds ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  }

  /** Effective visibility: the node and all its ancestors are visible. */
  isVisible(id: NodeId): boolean {
    for (let cur: NodeId | null = id; cur !== null; cur = this.parentOf(cur)) {
      const node = this.get(cur)
      if (!node || !node.visible) return false
    }
    return true
  }

  /** Effective lock: the node or any ancestor is locked. */
  isLocked(id: NodeId): boolean {
    for (let cur: NodeId | null = id; cur !== null; cur = this.parentOf(cur)) {
      if (this.get(cur)?.locked) return true
    }
    return false
  }

  /** Replaces all content. */
  reset(nodes: Iterable<FidmaNode>, pageIds: readonly NodeId[]): void {
    const removed = new Set(this.entries.keys())
    this.entries.clear()
    this.apply({ set: nodes, pages: pageIds }, removed)
  }

  /**
   * Applies an update and notifies listeners once. Nodes are taken as they
   * are (complete schema objects, e.g. from `normalizeNode`) and must not be
   * mutated afterwards: pass a new object for every change.
   */
  apply(update: SceneUpdate, alsoRemoved: Set<NodeId> = new Set()): void {
    const changed = new Set<NodeId>()
    const removed = alsoRemoved
    const subtreeDirty: NodeId[] = []
    let structure = removed.size > 0

    for (const id of update.remove ?? []) {
      if (this.entries.delete(id)) {
        removed.add(id)
        structure = true
      }
    }
    for (const node of update.set ?? []) {
      const prev = this.entries.get(node.id)
      removed.delete(node.id)
      changed.add(node.id)
      if (!prev) {
        this.entries.set(node.id, { node, flags: DIRTY_LOCAL | DIRTY_WORLD, local: IDENTITY, world: IDENTITY, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } })
        structure = true
        continue
      }
      if (treeChanged(prev.node, node)) structure = true
      if (placementChanged(prev.node, node)) {
        prev.flags |= DIRTY_LOCAL
        subtreeDirty.push(node.id)
      }
      prev.node = node
    }
    if (update.pages) {
      this.pageIds = [...update.pages]
      structure = true
    }

    if (structure) {
      const oldParents = this.tree.parentOf
      this.rebuildTree()
      for (const [id, parent] of this.tree.parentOf) {
        if (oldParents.get(id) !== parent) subtreeDirty.push(id)
      }
    }
    for (const id of subtreeDirty) this.markSubtree(id, changed)

    this._version++
    if (changed.size === 0 && removed.size === 0 && !structure) return
    const change: SceneChange = { changed, removed, structure }
    for (const listener of this.listeners) listener(change)
  }

  private markSubtree(id: NodeId, changed: Set<NodeId>): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.flags |= DIRTY_WORLD
    changed.add(id)
    for (const child of this.childrenOf(id)) this.markSubtree(child, changed)
  }

  private rebuildTree(): void {
    const treeEntries = []
    for (const { node } of this.entries.values()) {
      treeEntries.push({ id: node.id, type: node.type, parentId: node.parentId, index: node.index })
    }
    this.tree = buildTree(treeEntries, this.pageIds)
    this.order.clear()
    this.pageOfNode.clear()
    let n = 0
    const walk = (id: NodeId, page: NodeId) => {
      for (const child of this.childrenOf(id)) {
        this.order.set(child, n++)
        this.pageOfNode.set(child, page)
        walk(child, page)
      }
    }
    for (const page of this.tree.pages) {
      this.order.set(page, n++)
      walk(page, page)
    }
    // Nodes dropped by buildTree (no page at all) are not drawn.
  }

  private computeBounds(entry: Entry): Rect {
    if (entry.node.type === 'page') return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    const node = entry.node as SceneNode
    return boundsOfBox(entry.world, node.width, node.height)
  }
}
