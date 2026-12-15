/**
 * The document code the Go server runs (ADR 0005): it reads and edits a
 * file the same way the editor does, through FileDoc and the design system
 * layers. `internal/docjs` loads the bundle of this module (`npm run
 * build:docjs`) into goja and calls `Docjs.run`.
 *
 * Every call is stateless: it gets the file's stored log (snapshot and
 * updates), builds the document, answers one request and, when the request
 * changed something, returns the Yjs update that makes the change.
 */
import './polyfill.ts'
import * as Y from 'yjs'
import { FileDoc } from '../doc/file.ts'
import { installSystems } from '../doc/systems/index.ts'
import {
  canHaveChildren,
  isNodeType,
  DEFAULT_TEXT_STYLE,
  NODE_DEFAULTS,
  type FidmaNode,
  type NodeId,
  type NodeType,
} from '../doc/schema.ts'

/** What Go asks for: a read, a list of edits, or both (edits first). */
export interface Request {
  read?: Read
  ops?: Op[]
}

export type Read =
  | { kind: 'pages' }
  | { kind: 'tree'; rootId?: NodeId; depth?: number; limit?: number }
  | { kind: 'nodes'; ids: NodeId[] }
  | { kind: 'search'; query: string; rootId?: NodeId; limit?: number }
  /** The page a node is on and its top left in page coordinates (rotation ignored). */
  | { kind: 'locate'; ids: NodeId[] }

/**
 * One edit. Nodes made earlier in the same request can be named by their
 * `ref` as `$ref` wherever an id is expected.
 */
export type Op =
  | { op: 'create'; type: NodeType; parentId: NodeId; position?: number; fields?: Record<string, unknown>; ref?: string }
  | { op: 'createPage'; name?: string; ref?: string }
  | { op: 'update'; id: NodeId; fields: Record<string, unknown> }
  | { op: 'move'; id: NodeId; parentId: NodeId; position?: number }
  | { op: 'delete'; id: NodeId }

export interface Response {
  /** The answer to `read`, and the ids of created nodes by ref. */
  result: unknown
  created: Record<string, NodeId>
  /** The Yjs update with the changes; empty when nothing changed. */
  update: Uint8Array
}

const MAX_TREE = 2000
const MAX_TEXT = 200

/**
 * Files loaded earlier, by file id, newest last. Replaying a large file's
 * log is slow in goja, so each VM keeps a few files and applies only the
 * updates it has not seen. Yjs updates are idempotent, so applying an
 * update this VM made itself again is harmless.
 */
interface Loaded {
  file: FileDoc
  /** Seq of the newest stored update applied. */
  seq: number
}
const cache = new Map<string, Loaded>()
const CACHE_FILES = 4

/** The seq a cached file is at, or -1 when it is not cached. */
export function cachedSeq(fileId: string): number {
  return cache.get(fileId)?.seq ?? -1
}

/** Drops a cached file, for example after its edit could not be stored. */
export function forget(fileId: string): void {
  const loaded = cache.get(fileId)
  if (!loaded) return
  cache.delete(fileId)
  loaded.file.destroy()
  loaded.file.ydoc.destroy()
}

/**
 * Entry point for Go. `updates` are the stored updates after the cached seq,
 * or, with `reset`, the snapshot and the whole log; `seq` is the seq of the
 * newest of them.
 */
export function run(
  fileId: string,
  reset: boolean,
  seq: number,
  updates: ArrayBuffer[],
  requestJSON: string,
): { result: string; update: ArrayBuffer } {
  if (reset) forget(fileId)
  const request = JSON.parse(requestJSON) as Request
  const bufs = updates.map((u) => new Uint8Array(u))
  const cached = cache.get(fileId)
  cache.delete(fileId)
  let loaded: Loaded | undefined
  try {
    if (cached) {
      for (const u of bufs) Y.applyUpdate(cached.file.ydoc, u)
      loaded = cached
    } else {
      loaded = { file: open(bufs), seq }
    }
    loaded.seq = seq
    const out = answer(loaded.file, request)
    remember(fileId, loaded)
    const update = out.update
    return {
      result: JSON.stringify({ result: out.result, created: out.created }),
      update: update.buffer.slice(update.byteOffset, update.byteOffset + update.byteLength) as ArrayBuffer,
    }
  } catch (err) {
    // A failed edit may have applied some of its ops: start over next time.
    if (loaded && !request.ops?.length) {
      remember(fileId, loaded)
      throw err
    }
    const broken = loaded ?? cached
    broken?.file.destroy()
    broken?.file.ydoc.destroy()
    throw err
  }
}

function remember(fileId: string, loaded: Loaded): void {
  cache.set(fileId, loaded)
  while (cache.size > CACHE_FILES) forget(cache.keys().next().value!)
}

function open(updates: readonly Uint8Array[]): FileDoc {
  const ydoc = new Y.Doc()
  for (const u of updates) Y.applyUpdate(ydoc, u)
  const file = new FileDoc(ydoc)
  installSystems(file)
  return file
}

/** Builds a file from its log and answers a request (tests and one-off use). */
export function handle(updates: readonly Uint8Array[], request: Request): Response {
  const file = open(updates)
  try {
    return answer(file, request)
  } finally {
    file.destroy()
    file.ydoc.destroy()
  }
}

function answer(file: FileDoc, request: Request): Response {
  file.checkVersion()
  const ydoc = file.ydoc
  const before = Y.encodeStateVector(ydoc)
  const created: Record<string, NodeId> = {}
  if (request.ops?.length) {
    file.transact(() => {
      let ops = request.ops!
      // A file that was never seeded gets its first page here, as an editor
      // would. When the request starts by creating a page, that page is it.
      const [first] = ops
      if (first.op === 'createPage' && file.pages().length === 0) {
        file.initialize(first.name === undefined ? {} : { name: first.name })
        const pages = file.pages()
        if (pages.length === 1) {
          if (first.ref) created[first.ref] = pages[0].id
          ops = ops.slice(1)
        }
      } else {
        file.initialize()
      }
      for (const op of ops) apply(file, op, created)
    })
  }
  const result = request.read ? read(file, request.read) : null
  const update = request.ops?.length ? Y.encodeStateAsUpdate(ydoc, before) : new Uint8Array()
  return { result, created, update: hasChanges(update) ? update : new Uint8Array() }
}

/** An update with no structs and no deletions is 2 bytes of zeros. */
function hasChanges(update: Uint8Array): boolean {
  return update.some((b) => b !== 0)
}

function resolve(id: string, created: Record<string, NodeId>): NodeId {
  if (id.startsWith('$')) {
    const real = created[id.slice(1)]
    if (!real) throw new Error(`no node made with ref ${id.slice(1)} earlier in this request`)
    return real
  }
  return id
}

function apply(file: FileDoc, op: Op, created: Record<string, NodeId>): void {
  switch (op.op) {
    case 'create': {
      if (!isNodeType(op.type) || op.type === 'page') throw new Error(`cannot create a node of type ${String(op.type)}`)
      const parentId = resolve(op.parentId, created)
      const fields = checkFields(op.type, op.fields ?? {}, null)
      const node = file.addNode(op.type as Exclude<NodeType, 'page'>, { parentId, position: op.position }, fields as never)
      if (op.ref) created[op.ref] = node.id
      return
    }
    case 'createPage': {
      const page = file.addPage({ name: op.name ?? `Page ${file.pages().length + 1}` })
      if (op.ref) created[op.ref] = page.id
      return
    }
    case 'update': {
      const id = resolve(op.id, created)
      const node = file.node(id)
      if (!node) throw new Error(`no node ${id}`)
      file.update(id, checkFields(node.type, op.fields ?? {}, node) as never)
      return
    }
    case 'move':
      file.move(resolve(op.id, created), { parentId: resolve(op.parentId, created), position: op.position })
      return
    case 'delete': {
      const id = resolve(op.id, created)
      if (!file.node(id)) throw new Error(`no node ${id}`)
      file.remove(id)
      return
    }
    default:
      throw new Error(`unknown op ${String((op as { op: unknown }).op)}`)
  }
}

/**
 * Keeps only fields the node type has; identity and position fields are
 * refused. Paints and text styles are completed from their defaults, so a
 * caller may leave out opacity, visible or alpha (the renderer skips a paint
 * without them, and a text style needs every key).
 */
function checkFields(type: NodeType, fields: Record<string, unknown>, node: FidmaNode | null): Record<string, unknown> {
  const known = NODE_DEFAULTS[type] as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(fields)) {
    if (key === 'id' || key === 'type' || key === 'parentId' || key === 'index') {
      throw new Error(`${key} cannot be set; use create or move`)
    }
    if (!(key in known)) throw new Error(`${type} has no field ${key}`)
    const want = known[key]
    const got = fields[key]
    if (want !== null && got !== null && typeof want !== typeof got) {
      throw new Error(`${type}.${key} must be ${Array.isArray(want) ? 'an array' : typeof want}`)
    }
    if ((key === 'fills' || key === 'strokes') && Array.isArray(got)) {
      out[key] = got.map((p, i) => completePaint(p, `${type}.${key}[${i}]`))
    } else if (key === 'style' && type === 'text' && got !== null) {
      const base = (node && 'style' in node ? node.style : DEFAULT_TEXT_STYLE) as unknown as Record<string, unknown>
      out[key] = completeTextStyle(base, got as Record<string, unknown>)
    } else {
      out[key] = got
    }
  }
  return out
}

const PAINT_TYPES = new Set([
  'solid',
  'linear-gradient',
  'radial-gradient',
  'angular-gradient',
  'diamond-gradient',
  'image',
])

/** Fills in opacity, visible and colour alpha; refuses unknown paint types. */
export function completePaint(paint: unknown, where: string): Record<string, unknown> {
  if (typeof paint !== 'object' || paint === null) throw new Error(`${where} must be a paint object`)
  const p = paint as Record<string, unknown>
  if (!PAINT_TYPES.has(p.type as string)) throw new Error(`${where}.type must be one of ${[...PAINT_TYPES].join(', ')}`)
  const out: Record<string, unknown> = { ...p, opacity: p.opacity ?? 1, visible: p.visible ?? true }
  if (p.type === 'solid') {
    out.color = completeColor(p.color, `${where}.color`)
  } else if (p.type !== 'image') {
    if (!Array.isArray(p.stops)) throw new Error(`${where}.stops must be an array`)
    out.stops = p.stops.map((s: Record<string, unknown>, i: number) => ({
      ...s,
      color: completeColor(s?.color, `${where}.stops[${i}].color`),
    }))
    out.transform = p.transform ?? [1, 0, 0, 1, 0, 0]
  } else {
    if (typeof p.assetHash !== 'string') throw new Error(`${where}.assetHash must be a string`)
    out.scaleMode = p.scaleMode ?? 'fill'
  }
  return out
}

function completeColor(c: unknown, where: string): Record<string, number> {
  if (typeof c !== 'object' || c === null) throw new Error(`${where} must be {r, g, b, a} with channels 0 to 1`)
  const { r, g, b, a } = c as Record<string, unknown>
  for (const [k, v] of Object.entries({ r, g, b })) {
    if (typeof v !== 'number') throw new Error(`${where}.${k} must be a number from 0 to 1`)
  }
  return { r: r as number, g: g as number, b: b as number, a: typeof a === 'number' ? a : 1 }
}

/** A partial text style is merged over the node's current style (or the default). */
function completeTextStyle(base: Record<string, unknown>, style: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base, ...style }
  if (typeof out.lineHeight === 'number') out.lineHeight = { unit: 'px', value: out.lineHeight }
  if (typeof out.letterSpacing === 'number') out.letterSpacing = { unit: 'px', value: out.letterSpacing }
  if (Array.isArray(style.fills)) out.fills = style.fills.map((p, i) => completePaint(p, `text.style.fills[${i}]`))
  return out
}

function read(file: FileDoc, req: Read): unknown {
  switch (req.kind) {
    case 'pages':
      return file.pages().map((p) => ({ id: p.id, name: p.name, children: file.children(p.id).length }))
    case 'tree': {
      const depth = req.depth ?? 3
      const budget = { left: Math.min(req.limit ?? 500, MAX_TREE), truncated: false }
      const roots = req.rootId ? [mustNode(file, req.rootId)] : file.pages()
      const tree = roots.map((n) => summarize(file, n, depth, budget))
      return { nodes: tree, truncated: budget.truncated }
    }
    case 'nodes':
      return req.ids.map((id) => file.node(id))
    case 'search': {
      const q = req.query.toLowerCase()
      const limit = Math.min(req.limit ?? 50, 500)
      const found: unknown[] = []
      const ids = req.rootId ? file.subtree(req.rootId) : file.pages().flatMap((p) => file.subtree(p.id))
      for (const id of ids) {
        const n = file.node(id)
        if (!n) continue
        const text = 'characters' in n ? String(n.characters) : ''
        if (n.name.toLowerCase().includes(q) || text.toLowerCase().includes(q)) {
          found.push({ ...brief(n), parentId: n.parentId })
          if (found.length >= limit) break
        }
      }
      return found
    }
    case 'locate':
      return req.ids.map((id) => locate(file, id))
    default:
      throw new Error(`unknown read ${String((req as { kind: unknown }).kind)}`)
  }
}

function locate(file: FileDoc, id: NodeId): { id: NodeId; pageId: NodeId; x: number; y: number } {
  let node: FidmaNode | null = mustNode(file, id)
  let x = 0
  let y = 0
  while (node && node.type !== 'page') {
    if ('x' in node) {
      x += node.x
      y += node.y
    }
    node = node.parentId ? file.node(node.parentId) : null
  }
  if (!node) throw new Error(`node ${id} is not on a page`)
  return { id, pageId: node.id, x: round(x), y: round(y) }
}

function mustNode(file: FileDoc, id: NodeId): FidmaNode {
  const node = file.node(id)
  if (!node) throw new Error(`no node ${id}`)
  return node
}

const round = (v: number) => Math.round(v * 100) / 100

/** The fields of a node worth showing in a tree. */
function brief(n: FidmaNode): Record<string, unknown> {
  const out: Record<string, unknown> = { id: n.id, type: n.type, name: n.name }
  if ('x' in n) {
    out.x = round(n.x)
    out.y = round(n.y)
    out.width = round(n.width)
    out.height = round(n.height)
    if (n.rotation) out.rotation = round(n.rotation)
  }
  if (!n.visible) out.visible = false
  if ('characters' in n) {
    const text = String(n.characters)
    out.characters = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
  }
  return out
}

function summarize(
  file: FileDoc,
  n: FidmaNode,
  depth: number,
  budget: { left: number; truncated: boolean },
): Record<string, unknown> {
  budget.left--
  const out = brief(n)
  if (!canHaveChildren(n.type) && n.type !== 'instance') return out
  const kids = file.children(n.id)
  if (kids.length === 0) return out
  if (depth <= 0 || budget.left <= 0) {
    out.childCount = kids.length
    if (budget.left <= 0) budget.truncated = true
    return out
  }
  const children: unknown[] = []
  for (const k of kids) {
    if (budget.left <= 0) {
      budget.truncated = true
      out.childCount = kids.length
      break
    }
    children.push(summarize(file, k, depth - 1, budget))
  }
  out.children = children
  return out
}
