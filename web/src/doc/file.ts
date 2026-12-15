/**
 * Yjs binding for a Fidma file (D-02).
 *
 * FileDoc wraps the Y.Doc of one file and is the only code that touches the
 * shared types directly. Everyone else reads and writes nodes through it, as
 * the plain objects described in schema.ts, and listens for changes mapped to
 * node ids.
 *
 * Writes made through FileDoc carry `localOrigin`, so a per-user UndoManager
 * (D-05) can track them and the scene can tell local edits from remote ones.
 */
import * as Y from 'yjs'
import {
  DOC_KEYS,
  SCHEMA_VERSION,
  buildTree,
  canHaveChildren,
  compareSiblings,
  createNode,
  indexAt,
  newNodeId,
  normalizeNode,
  type FidmaNode,
  type NewNode,
  type NodeId,
  type NodeOfType,
  type NodeTree,
  type NodeType,
  type PageNode,
  type SceneNode,
  type TreeEntry,
} from './schema.ts'

/** Fields that only move() and the constructor of a node may write. */
const IDENTITY_FIELDS = new Set(['id', 'type', 'parentId', 'index'])
/** Fields whose change can change the tree. */
const STRUCTURE_FIELDS = new Set(['type', 'parentId', 'index'])

/** What changed in one transaction, by node id. */
export interface FileChange {
  /** Nodes that were added, or had fields written. */
  changed: Set<NodeId>
  /** Nodes that were deleted. */
  removed: Set<NodeId>
  /**
   * The fields written per node in `changed`. A node that was added (or
   * replaced) as a whole is listed with the field `*`.
   */
  fields: Map<NodeId, Set<string>>
  /** True when the tree may differ: nodes added, removed, moved or pages reordered. */
  structure: boolean
  /** True when the page list changed. */
  pages: boolean
  /** True when the file meta changed. */
  meta: boolean
  /** True when the change came from this FileDoc (not from a remote peer or storage). */
  local: boolean
  /** The transaction origin. */
  origin: unknown
}

export type FileChangeListener = (change: FileChange) => void

/** Fields that can be written with update(): everything but identity and position. */
export type NodePatch<T extends NodeType> = Partial<
  Omit<NodeOfType<T>, 'id' | 'type' | 'parentId' | 'index'>
>

/** Where a node goes: a parent and a position among its children (default: last). */
export interface Placement {
  parentId: NodeId
  /** 0 is the first (bottom-most) child; omitted or past the end means last (top-most). */
  position?: number
}

export class FileVersionError extends Error {
  readonly version: number
  constructor(version: number) {
    super(`file has schema version ${version}; this Fidma reads up to ${SCHEMA_VERSION}`)
    this.name = 'FileVersionError'
    this.version = version
  }
}

type NodeMap = Y.Map<unknown>

export class FileDoc {
  readonly ydoc: Y.Doc
  /** Origin of every transaction made through this FileDoc. */
  readonly localOrigin: object = { fileDoc: true }

  private readonly meta: Y.Map<unknown>
  private readonly pageList: Y.Array<string>
  private readonly nodeMaps: Y.Map<NodeMap>
  private readonly listeners = new Set<FileChangeListener>()
  private readonly nodeCache = new Map<NodeId, FidmaNode | null>()
  private treeCache: NodeTree | null = null
  private pending: FileChange | null = null

  /**
   * Wraps a Y.Doc, empty or already loaded. Throws FileVersionError when the
   * document was written by a newer schema. Use FileDoc.create for a new file.
   */
  constructor(ydoc: Y.Doc = new Y.Doc()) {
    this.ydoc = ydoc
    this.meta = ydoc.getMap(DOC_KEYS.meta)
    this.pageList = ydoc.getArray<string>(DOC_KEYS.pages)
    this.nodeMaps = ydoc.getMap<NodeMap>(DOC_KEYS.nodes)
    this.checkVersion()

    this.nodeMaps.observeDeep(this.onNodesEvents)
    this.pageList.observe(this.onPagesEvent)
    this.meta.observe(this.onMetaEvent)
    ydoc.on('afterTransaction', this.onAfterTransaction)
  }

  /**
   * A new file with schema version set and one empty page. Call this once,
   * when the file is created; a client that opens an existing file must not,
   * or it adds a second page when its doc merges with the stored one.
   */
  static create(firstPage: Partial<NewNode<'page'>> = {}): FileDoc {
    const file = new FileDoc()
    file.initialize(firstPage)
    return file
  }

  /**
   * Fills an empty document as a new file: schema version and one page.
   * Does nothing when the document has content. The room asks exactly one
   * client to do this for a file with no stored content (D-03).
   */
  initialize(firstPage: Partial<NewNode<'page'>> = {}): void {
    if (this.schemaVersion !== 0 || this.nodeMaps.size > 0) return
    this.transact(() => {
      this.meta.set('schemaVersion', SCHEMA_VERSION)
      this.addPage({ name: 'Page 1', ...firstPage })
    })
  }

  /** A FileDoc loaded from an encoded Yjs update (a snapshot or a merged log). */
  static fromUpdate(update: Uint8Array): FileDoc {
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, update)
    return new FileDoc(ydoc)
  }

  /** Stops listening to the Y.Doc. The Y.Doc itself is left alone. */
  destroy(): void {
    this.nodeMaps.unobserveDeep(this.onNodesEvents)
    this.pageList.unobserve(this.onPagesEvent)
    this.meta.unobserve(this.onMetaEvent)
    this.ydoc.off('afterTransaction', this.onAfterTransaction)
    this.listeners.clear()
  }

  // -------------------------------------------------------------------------
  // Encoding
  // -------------------------------------------------------------------------

  /** The whole document as one Yjs update. */
  encode(): Uint8Array {
    return Y.encodeStateAsUpdate(this.ydoc)
  }

  /** Applies a Yjs update from elsewhere (a peer, the server, storage). */
  applyUpdate(update: Uint8Array, origin: unknown = 'remote'): void {
    Y.applyUpdate(this.ydoc, update, origin)
  }

  /** Stored schema version; 0 when the document is still empty. */
  get schemaVersion(): number {
    const version = this.meta.get('schemaVersion')
    return typeof version === 'number' ? version : 0
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /**
   * A node as a plain object, with defaults filled in. The object is shared
   * between callers until the node changes: treat it as read-only.
   */
  node(id: NodeId): FidmaNode | null {
    if (this.nodeCache.has(id)) return this.nodeCache.get(id)!
    const map = this.nodeMaps.get(id)
    const node = map instanceof Y.Map ? normalizeNode({ ...map.toJSON(), id }) : null
    this.nodeCache.set(id, node)
    return node
  }

  /** A node, only when it has the given type. */
  nodeOfType<T extends NodeType>(id: NodeId, type: T): NodeOfType<T> | null {
    const node = this.node(id)
    return node?.type === type ? (node as NodeOfType<T>) : null
  }

  /** Whether a node is stored, even if it is not in the tree. */
  has(id: NodeId): boolean {
    return this.nodeMaps.has(id)
  }

  /** Every readable node, in no particular order. */
  *nodes(): IterableIterator<FidmaNode> {
    for (const id of this.nodeMaps.keys()) {
      const node = this.node(id)
      if (node) yield node
    }
  }

  /** The derived tree (schema.buildTree), cached until the structure changes. */
  tree(): NodeTree {
    if (this.treeCache) return this.treeCache
    const entries: TreeEntry[] = []
    for (const node of this.nodes()) entries.push(node)
    this.treeCache = buildTree(entries, this.pageList.toArray())
    return this.treeCache
  }

  /** Pages in display order. */
  pages(): PageNode[] {
    return this.tree().pages.map((id) => this.node(id) as PageNode)
  }

  /** Children of a page or container, in sibling order (bottom to top). */
  children(parentId: NodeId): FidmaNode[] {
    return (this.tree().children.get(parentId) ?? []).map((id) => this.node(id)!)
  }

  /** The effective parent in the tree (may differ from parentId after a repair). */
  parentOf(id: NodeId): NodeId | null {
    return this.tree().parentOf.get(id) ?? null
  }

  /** The node and all nodes under it, depth first, parents before children. */
  subtree(id: NodeId): NodeId[] {
    const tree = this.tree()
    const out: NodeId[] = []
    const stack = [id]
    while (stack.length > 0) {
      const current = stack.pop()!
      out.push(current)
      const kids = tree.children.get(current)
      if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
    }
    return out
  }

  /** Whether `ancestor` is `id` or one of its ancestors in the tree. */
  isAncestor(ancestor: NodeId, id: NodeId): boolean {
    const tree = this.tree()
    let current: NodeId | undefined = id
    while (current !== undefined) {
      if (current === ancestor) return true
      current = tree.parentOf.get(current)
    }
    return false
  }

  // -------------------------------------------------------------------------
  // Writing
  // -------------------------------------------------------------------------

  /**
   * Runs writes as one transaction: one change event, one undo step. Nested
   * calls join the outer transaction.
   */
  transact<R>(fn: () => R, origin: unknown = this.localOrigin): R {
    let result!: R
    this.ydoc.transact(() => {
      result = fn()
    }, origin)
    return result
  }

  /** Adds a page at `position` in the page list (default: last). */
  addPage(fields: Partial<NewNode<'page'>> & { position?: number } = {}): PageNode {
    const { position, ...rest } = fields
    const id = rest.id ?? newNodeId()
    const node = createNode('page', { ...rest, id, parentId: null, index: rest.index ?? 'a0' })
    this.transact(() => {
      this.writeNode(node)
      const at = position === undefined ? this.pageList.length : clamp(position, 0, this.pageList.length)
      this.pageList.insert(at, [id])
    })
    this.treeCache = null
    return node
  }

  /** Adds a scene node under a page or container. */
  addNode<T extends Exclude<NodeType, 'page'>>(
    type: T,
    placement: Placement,
    fields: Partial<Omit<NewNode<T>, 'parentId' | 'index'>> = {},
  ): NodeOfType<T> {
    this.assertContainer(placement.parentId)
    const id = fields.id ?? newNodeId()
    if (this.has(id)) throw new Error(`node ${id} exists`)
    const index = this.indexFor(placement, null)
    const node = createNode(type, { ...fields, id, parentId: placement.parentId, index } as NewNode<T>)
    this.transact(() => this.writeNode(node))
    return node
  }

  /**
   * Adds complete scene nodes as given, with their own ids, parents and
   * indexes, in one transaction: a pasted or duplicated subtree. Each parent
   * must be a container that exists or comes earlier in `nodes`.
   */
  insertNodes(nodes: readonly SceneNode[]): void {
    const batch = new Map<NodeId, SceneNode>()
    for (const node of nodes) {
      if (this.has(node.id) || batch.has(node.id)) throw new Error(`node ${node.id} exists`)
      const parentId = node.parentId
      if (parentId === null) throw new Error(`node ${node.id} has no parent`)
      const inBatch = batch.get(parentId)
      if (inBatch) {
        if (!canHaveChildren(inBatch.type)) throw new Error(`${inBatch.type} ${parentId} cannot have children`)
      } else {
        this.assertContainer(parentId)
      }
      batch.set(node.id, node)
    }
    this.transact(() => {
      for (const node of nodes) this.writeNode(node)
    })
  }

  /**
   * Writes fields of a node. Compound values are replaced whole (ADR 0003).
   * Values equal to the stored ones are skipped, so they make no update.
   */
  update<T extends NodeType>(id: NodeId, patch: NodePatch<T>): void {
    const map = this.nodeMap(id)
    this.transact(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (IDENTITY_FIELDS.has(key)) throw new Error(`update cannot write ${key}; use move`)
        if (value === undefined) continue
        if (sameJSON(map.get(key), value)) continue
        map.set(key, cloneJSON(value))
        this.nodeCache.delete(id)
      }
    })
  }

  /** Moves a scene node to a new parent and/or position. */
  move(id: NodeId, placement: Placement): void {
    const node = this.node(id)
    if (!node) throw new Error(`no node ${id}`)
    if (node.type === 'page') throw new Error('pages are reordered with movePage')
    this.assertContainer(placement.parentId)
    if (this.isAncestor(id, placement.parentId)) {
      throw new Error(`cannot move ${id} into itself or its descendant ${placement.parentId}`)
    }
    const index = this.indexFor(placement, id)
    const map = this.nodeMap(id)
    this.transact(() => {
      if (map.get('parentId') !== placement.parentId) map.set('parentId', placement.parentId)
      if (map.get('index') !== index) map.set('index', index)
    })
    this.treeCache = null
    this.nodeCache.delete(id)
  }

  /** Moves a page to `position` in the page list. */
  movePage(id: NodeId, position: number): void {
    if (!this.nodeOfType(id, 'page')) throw new Error(`no page ${id}`)
    this.transact(() => {
      this.removeFromPageList(id)
      this.pageList.insert(clamp(position, 0, this.pageList.length), [id])
    })
    this.treeCache = null
  }

  /**
   * Deletes a node and everything under it. The last page cannot be deleted,
   * so a file always has somewhere to put nodes.
   */
  remove(id: NodeId): void {
    const node = this.node(id)
    if (!node) return
    if (node.type === 'page' && this.tree().pages.length <= 1) {
      throw new Error('cannot delete the last page')
    }
    const ids = this.subtree(id)
    this.transact(() => {
      for (const each of ids) {
        this.nodeMaps.delete(each)
        this.nodeCache.delete(each)
      }
      if (node.type === 'page') this.removeFromPageList(id)
    })
    this.treeCache = null
  }

  /**
   * Writes the repairs buildTree made on read (orphans, broken cycles,
   * unlisted pages) as ordinary edits, so every client stores the same tree.
   * Returns the repaired node ids.
   */
  repairTree(): NodeId[] {
    const tree = this.tree()
    if (tree.repaired.length === 0 && sameJSON(tree.pages, this.pageList.toArray())) return []
    this.transact(() => {
      for (const id of tree.repaired) {
        const parentId = tree.parentOf.get(id)!
        const map = this.nodeMaps.get(id)!
        map.set('parentId', parentId)
      }
      if (!sameJSON(tree.pages, this.pageList.toArray())) {
        this.pageList.delete(0, this.pageList.length)
        this.pageList.insert(0, tree.pages)
      }
    })
    return tree.repaired
  }

  // -------------------------------------------------------------------------
  // Change events
  // -------------------------------------------------------------------------

  /** Calls `listener` once per transaction that changed the file. Returns an unsubscribe. */
  onChange(listener: FileChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private change(origin: unknown): FileChange {
    if (!this.pending) {
      this.pending = {
        changed: new Set(),
        removed: new Set(),
        fields: new Map(),
        structure: false,
        pages: false,
        meta: false,
        local: origin === this.localOrigin,
        origin,
      }
    }
    return this.pending
  }

  private touch(change: FileChange, id: NodeId, field: string): void {
    change.changed.add(id)
    change.removed.delete(id)
    let set = change.fields.get(id)
    if (!set) {
      set = new Set()
      change.fields.set(id, set)
    }
    set.add(field)
    this.nodeCache.delete(id)
  }

  private readonly onNodesEvents = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>, tr: Y.Transaction) => {
    const change = this.change(tr.origin)
    for (const event of events) {
      if (event.target === this.nodeMaps) {
        for (const [id, { action }] of event.changes.keys) {
          if (action === 'delete') {
            change.removed.add(id)
            change.changed.delete(id)
            change.fields.delete(id)
            this.nodeCache.delete(id)
          } else {
            this.touch(change, id, '*')
          }
          change.structure = true
        }
      } else {
        const id = event.path[0]
        if (typeof id !== 'string') continue
        for (const key of event.changes.keys.keys()) {
          this.touch(change, id, key)
          if (STRUCTURE_FIELDS.has(key)) change.structure = true
        }
      }
    }
  }

  private readonly onPagesEvent = (_event: Y.YArrayEvent<string>, tr: Y.Transaction) => {
    const change = this.change(tr.origin)
    change.pages = true
    change.structure = true
  }

  private readonly onMetaEvent = (_event: Y.YMapEvent<unknown>, tr: Y.Transaction) => {
    this.change(tr.origin).meta = true
  }

  private readonly onAfterTransaction = () => {
    const change = this.pending
    this.pending = null
    if (!change) return
    if (change.structure) this.treeCache = null
    for (const listener of this.listeners) listener(change)
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /**
   * Throws FileVersionError when the document was written by a newer schema.
   * The constructor checks; call it again after loading content into the doc
   * (from storage or the room) before editing.
   */
  checkVersion(): void {
    if (this.schemaVersion > SCHEMA_VERSION) throw new FileVersionError(this.schemaVersion)
  }

  private nodeMap(id: NodeId): NodeMap {
    const map = this.nodeMaps.get(id)
    if (!(map instanceof Y.Map)) throw new Error(`no node ${id}`)
    return map
  }

  private writeNode(node: FidmaNode): void {
    this.treeCache = null
    this.nodeCache.delete(node.id)
    const map = new Y.Map<unknown>()
    for (const [key, value] of Object.entries(node)) {
      if (value !== undefined) map.set(key, value)
    }
    this.nodeMaps.set(node.id, map)
  }

  private assertContainer(parentId: NodeId): void {
    const parent = this.node(parentId)
    if (!parent) throw new Error(`no parent ${parentId}`)
    if (!canHaveChildren(parent.type)) throw new Error(`${parent.type} ${parentId} cannot have children`)
    if (parent.type !== 'page' && !this.tree().parentOf.has(parentId)) {
      throw new Error(`parent ${parentId} is not in the tree`)
    }
  }

  /** The fractional index for a placement, leaving `moving` out of the siblings. */
  private indexFor(placement: Placement, moving: NodeId | null) {
    const siblings = (this.tree().children.get(placement.parentId) ?? [])
      .filter((id) => id !== moving)
      .map((id) => this.node(id)!)
      .sort(compareSiblings)
    const position = placement.position ?? siblings.length
    return indexAt(
      siblings.map((s) => s.index),
      clamp(position, 0, siblings.length),
    )
  }

  private removeFromPageList(id: NodeId): void {
    const list = this.pageList.toArray()
    for (let i = list.length - 1; i >= 0; i--) if (list[i] === id) this.pageList.delete(i, 1)
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max)
}

function cloneJSON<T>(value: T): T {
  return typeof value === 'object' && value !== null ? (JSON.parse(JSON.stringify(value)) as T) : value
}

function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  return JSON.stringify(a) === JSON.stringify(b)
}
