/**
 * Auto layout (S-03).
 *
 * A frame (or component, component set, instance) with a layoutMode stacks
 * its children in a row or a column, with a gap, padding and alignment.
 * Children can fill the free space, the frame can hug its content, and
 * horizontal stacks can wrap onto rows. Children with absolute positioning
 * stay where they are.
 *
 * `layoutFrame` is pure: it returns the fields to write. The LayoutLayer
 * runs it at the end of every local transaction for the frames the
 * transaction touched, inside the same transaction (one undo step), and
 * dragging a child along the stack reorders it. Instances run it on their
 * derived content (instances.ts).
 */
import type { FileDoc, FileLayer } from '../file.ts'
import {
  canHaveChildren,
  isDerivedId,
  type AutoLayoutFields,
  type FidmaNode,
  type NodeId,
  type SceneNode,
} from '../schema.ts'

/** A node that lays out its children. */
export type LayoutContainer = SceneNode & AutoLayoutFields

export function isAutoLayout(node: FidmaNode | null | undefined): node is LayoutContainer {
  return !!node && node.type !== 'page' && 'layoutMode' in node && node.layoutMode !== 'none'
}

/** Whether a child takes part in its parent's layout. */
export function inFlow(child: SceneNode): boolean {
  return child.visible && child.layoutPositioning !== 'absolute'
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface LayoutResult {
  /** The frame's new size (it hugs its content in one or both axes). */
  frame: { width: number; height: number }
  /** New boxes of the children in the flow, by id. */
  children: Map<NodeId, Box>
}

/**
 * Lays out the children of an auto layout frame. `children` are in sibling
 * order (bottom to top), which is the stack order.
 */
export function layoutFrame(frame: LayoutContainer, children: readonly SceneNode[]): LayoutResult {
  const horizontal = frame.layoutMode === 'horizontal'
  const flow = children.filter(inFlow)
  const padMain0 = horizontal ? frame.paddingLeft : frame.paddingTop
  const padMain1 = horizontal ? frame.paddingRight : frame.paddingBottom
  const padCross0 = horizontal ? frame.paddingTop : frame.paddingLeft
  const padCross1 = horizontal ? frame.paddingBottom : frame.paddingRight
  const hugMain = (horizontal ? frame.layoutSizingHorizontal : frame.layoutSizingVertical) === 'hug'
  const hugCross = (horizontal ? frame.layoutSizingVertical : frame.layoutSizingHorizontal) === 'hug'
  const frameMain = horizontal ? frame.width : frame.height
  const frameCross = horizontal ? frame.height : frame.width

  const mainSize = (c: SceneNode) => (horizontal ? c.width : c.height)
  const crossSize = (c: SceneNode) => (horizontal ? c.height : c.width)
  const fillsMain = (c: SceneNode) => (horizontal ? c.layoutSizingHorizontal : c.layoutSizingVertical) === 'fill'
  const fillsCross = (c: SceneNode) => (horizontal ? c.layoutSizingVertical : c.layoutSizingHorizontal) === 'fill'

  const gap = frame.itemSpacing
  const wrap = horizontal && frame.layoutWrap && !hugMain
  const availMain = Math.max(0, frameMain - padMain0 - padMain1)

  // Main sizes: fill children share what fixed and hugging children leave.
  const sizes = new Map<NodeId, { main: number; cross: number }>()
  for (const c of flow) sizes.set(c.id, { main: mainSize(c), cross: crossSize(c) })
  if (!hugMain && !wrap) {
    const fills = flow.filter(fillsMain)
    if (fills.length > 0) {
      const used = flow.filter((c) => !fillsMain(c)).reduce((sum, c) => sum + mainSize(c), 0)
      const gaps = frame.primaryAxisAlignItems === 'space-between' ? 0 : gap * Math.max(0, flow.length - 1)
      const each = Math.max(0, (availMain - used - gaps) / fills.length)
      for (const c of fills) sizes.get(c.id)!.main = each
    }
  }

  // Rows: one, or several when wrapping.
  const rows: SceneNode[][] = []
  if (wrap) {
    let row: SceneNode[] = []
    let width = 0
    for (const c of flow) {
      const w = sizes.get(c.id)!.main
      if (row.length > 0 && width + gap + w > availMain + 1e-6) {
        rows.push(row)
        row = []
        width = 0
      }
      width += (row.length > 0 ? gap : 0) + w
      row.push(c)
    }
    if (row.length > 0) rows.push(row)
  } else {
    rows.push(flow)
  }

  // Cross sizes: fill children take the row (or frame) height.
  const rowCross = rows.map((row) => Math.max(0, ...row.filter((c) => !fillsCross(c) || hugCross).map((c) => crossSize(c))))
  const contentCross = rowCross.reduce((a, b) => a + b, 0) + frame.counterAxisSpacing * Math.max(0, rows.length - 1)
  const outCross = hugCross ? contentCross + padCross0 + padCross1 : frameCross
  const availCross = Math.max(0, outCross - padCross0 - padCross1)
  if (!hugCross) {
    for (let r = 0; r < rows.length; r++) {
      for (const c of rows[r]) if (fillsCross(c)) sizes.get(c.id)!.cross = rows.length === 1 ? availCross : rowCross[r]
    }
  } else {
    for (let r = 0; r < rows.length; r++) {
      for (const c of rows[r]) if (fillsCross(c)) sizes.get(c.id)!.cross = rowCross[r]
    }
  }

  const rowMain = rows.map((row) => row.reduce((s, c) => s + sizes.get(c.id)!.main, 0) + gap * Math.max(0, row.length - 1))
  const contentMain = Math.max(0, ...rowMain)
  const outMain = hugMain ? contentMain + padMain0 + padMain1 : frameMain

  const result = new Map<NodeId, Box>()
  // Wrapped rows sit at the start of the cross axis; alignment applies inside each row.
  let crossAt = padCross0
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    const space = Math.max(0, (hugMain ? contentMain : availMain) - rowMain[r])
    let step = gap
    let at = padMain0
    const align = frame.primaryAxisAlignItems
    if (align === 'center') at += space / 2
    else if (align === 'max') at += space
    else if (align === 'space-between' && row.length > 1) step = gap + space / (row.length - 1)
    const lineCross = rows.length === 1 ? availCross : rowCross[r]
    for (const c of row) {
      const s = sizes.get(c.id)!
      let cross = crossAt
      if (frame.counterAxisAlignItems === 'center') cross += (lineCross - s.cross) / 2
      else if (frame.counterAxisAlignItems === 'max') cross += lineCross - s.cross
      const box = horizontal
        ? { x: at, y: cross, width: s.main, height: s.cross }
        : { x: cross, y: at, width: s.cross, height: s.main }
      result.set(c.id, roundBox(box))
      at += s.main + step
    }
    crossAt += lineCross + frame.counterAxisSpacing
  }

  const width = horizontal ? outMain : outCross
  const height = horizontal ? outCross : outMain
  return { frame: { width: round(width), height: round(height) }, children: result }
}

function round(v: number): number {
  return Math.round(v * 100) / 100
}

function roundBox(b: Box): Box {
  return { x: round(b.x), y: round(b.y), width: round(b.width), height: round(b.height) }
}

/** Reads and writes for laying out a tree of nodes. */
export interface LayoutTarget {
  node(id: NodeId): FidmaNode | null
  children(id: NodeId): SceneNode[]
  parentOf(id: NodeId): NodeId | null
  write(id: NodeId, patch: Partial<Box>): void
}

/**
 * Lays out the given frames and every auto layout frame above them whose
 * size depends on them, children before parents. A frame's own size comes
 * from its parent's layout when that is auto layout too, so parents run
 * after children and may resize children again (fill).
 */
export function relayout(target: LayoutTarget, frames: Iterable<NodeId>): void {
  const depth = (id: NodeId) => {
    let d = 0
    for (let p = target.parentOf(id); p !== null; p = target.parentOf(p)) d++
    return d
  }
  const queue = new Map<NodeId, number>()
  const add = (id: NodeId) => {
    if (!queue.has(id) && isAutoLayout(target.node(id))) queue.set(id, depth(id))
  }
  for (const id of frames) add(id)
  const done = new Set<NodeId>()
  for (let guard = 0; queue.size > 0 && guard < 10000; guard++) {
    // Deepest first.
    let next: NodeId | null = null
    let deepest = -1
    for (const [id, d] of queue) if (d > deepest) [next, deepest] = [id, d]
    queue.delete(next!)
    const frame = target.node(next!)
    if (!isAutoLayout(frame)) continue
    const result = layoutFrame(frame, target.children(frame.id))
    for (const [id, box] of result.children) {
      const child = target.node(id) as SceneNode
      const patch = diff(child, box)
      if (patch) {
        target.write(id, patch)
        // A child frame that changed size lays out its own children again.
        if ((patch.width !== undefined || patch.height !== undefined) && isAutoLayout(child) && !done.has(id)) add(id)
      }
    }
    done.add(frame.id)
    const own = diff(frame, { ...frame, ...result.frame })
    if (own) target.write(frame.id, own)
    const parent = target.parentOf(frame.id)
    if (own && parent !== null) add(parent)
  }
}

function diff(node: SceneNode, box: Box): Partial<Box> | null {
  const patch: Partial<Box> = {}
  let any = false
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    if (Math.abs(node[key] - box[key]) > 1e-6) {
      patch[key] = box[key]
      any = true
    }
  }
  return any ? patch : null
}

/** Fields of a frame whose change needs a new layout. */
const FRAME_FIELDS = new Set([
  '*',
  '*children',
  'layoutMode',
  'layoutWrap',
  'itemSpacing',
  'counterAxisSpacing',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'primaryAxisAlignItems',
  'counterAxisAlignItems',
  'layoutSizingHorizontal',
  'layoutSizingVertical',
  'width',
  'height',
  'overrides',
  'componentId',
  'componentProperties',
  'boundVariables',
])
/** Fields of a child whose change needs a new layout of its parent. */
const CHILD_FIELDS = new Set([
  '*',
  'parentId',
  'index',
  'width',
  'height',
  'visible',
  'layoutPositioning',
  'layoutSizingHorizontal',
  'layoutSizingVertical',
  'characters',
  'overrides',
  'componentId',
  'boundVariables',
  'textStyleId',
])

/**
 * Keeps auto layout frames laid out (see the module comment). Add it after
 * the InstanceLayer.
 */
export class LayoutLayer implements FileLayer {
  private readonly file: FileDoc

  constructor(file: FileDoc) {
    this.file = file
  }

  commit(touched: ReadonlyMap<NodeId, ReadonlySet<string>>): void {
    const file = this.file
    const frames = new Set<NodeId>()
    // Variables and modes can change sizes anywhere: lay out every auto layout frame.
    const everywhere =
      touched.has('*variables') || touched.has('*variableCollections') || [...touched.values()].some((f) => f.has('explicitVariableModes'))
    if (everywhere) for (const id of file.storedIds()) if (isAutoLayout(file.node(id))) frames.add(id)
    for (const [id, fields] of touched) {
      if (isDerivedId(id) || id.startsWith('*')) continue
      const node = file.node(id)
      if (node && isAutoLayout(node) && intersects(fields, FRAME_FIELDS)) frames.add(id)
      const parentId = node ? file.parentOf(id) : null
      if (parentId === null) continue
      const parent = file.node(parentId)
      if (!isAutoLayout(parent)) continue
      if (intersects(fields, CHILD_FIELDS)) frames.add(parentId)
      if ((fields.has('x') || fields.has('y')) && node && node.type !== 'page' && inFlow(node)) {
        this.reorder(parent, node)
        frames.add(parentId)
      }
    }
    if (frames.size === 0) return
    relayout(
      {
        node: (id) => file.node(id),
        children: (id) => file.children(id) as SceneNode[],
        parentOf: (id) => file.parentOf(id),
        write: (id, patch) => file.update<'frame'>(id, patch),
      },
      frames,
    )
  }

  /** Moves a dragged child to the place in the stack where its centre now is. */
  private reorder(parent: LayoutContainer, child: SceneNode): void {
    const horizontal = parent.layoutMode === 'horizontal'
    const siblings = (this.file.children(parent.id) as SceneNode[]).filter(inFlow)
    if (siblings.length < 2 || parent.layoutWrap) return
    const center = (n: SceneNode) => (horizontal ? n.x + n.width / 2 : n.y + n.height / 2)
    const others = siblings.filter((s) => s.id !== child.id)
    let slot = others.findIndex((s) => center(child) < center(s))
    if (slot < 0) slot = others.length
    const current = siblings.findIndex((s) => s.id === child.id)
    if (slot === current) return
    // Position among all children (absolute ones included).
    const all = this.file.children(parent.id).filter((n) => n.id !== child.id)
    const position = slot < others.length ? all.findIndex((n) => n.id === others[slot].id) : all.length
    this.file.move(child.id, { parentId: parent.id, position })
  }
}

function intersects(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const x of a) if (b.has(x)) return true
  return false
}

/**
 * Turns on auto layout (Shift+A). One frame without it gets it, with the
 * direction, gap and padding read from how its children sit. Other
 * selections are wrapped in a new auto layout frame. Returns the frame id.
 */
export function addAutoLayout(file: FileDoc, ids: readonly NodeId[]): NodeId | null {
  const nodes = ids
    .filter((id) => !isDerivedId(id))
    .map((id) => file.node(id))
    .filter((n): n is SceneNode => !!n && n.type !== 'page')
  if (nodes.length === 0) return null
  const single = nodes.length === 1 ? nodes[0] : null
  if (single && 'layoutMode' in single && single.type !== 'instance') {
    if (single.layoutMode !== 'none') return single.id
    const kids = (file.children(single.id) as SceneNode[]).filter((n) => n.visible)
    const settings = inferLayout(kids, single.width, single.height)
    file.transact(() => {
      // Stack order follows the position on the canvas.
      const ordered = [...kids].sort((a, b) => (settings.layoutMode === 'horizontal' ? a.x - b.x : a.y - b.y))
      ordered.forEach((k, i) => file.move(k.id, { parentId: single.id, position: i }))
      file.update<'frame'>(single.id, { ...settings, layoutSizingHorizontal: kids.length > 0 ? 'hug' : 'fixed', layoutSizingVertical: kids.length > 0 ? 'hug' : 'fixed' })
    })
    return single.id
  }
  const parentId = file.parentOf(nodes[0].id)
  if (parentId === null) return null
  const parentNode = file.node(parentId)
  if (!parentNode || !canHaveChildren(parentNode.type)) return null
  const siblings = nodes.filter((n) => file.parentOf(n.id) === parentId)
  const minX = Math.min(...siblings.map((n) => n.x))
  const minY = Math.min(...siblings.map((n) => n.y))
  const maxX = Math.max(...siblings.map((n) => n.x + n.width))
  const maxY = Math.max(...siblings.map((n) => n.y + n.height))
  const local = siblings.map((n) => ({ ...n, x: n.x - minX, y: n.y - minY }))
  const settings = inferLayout(local, maxX - minX, maxY - minY)
  const kids = file.children(parentId).map((n) => n.id)
  const position = Math.max(...siblings.map((n) => kids.indexOf(n.id))) + 1
  return file.transact(() => {
    const frame = file.addNode('frame', { parentId, position }, {
      name: 'Frame',
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      fills: [],
      clipsContent: false,
      ...settings,
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      layoutSizingHorizontal: 'hug',
      layoutSizingVertical: 'hug',
    })
    const ordered = [...siblings].sort((a, b) => (settings.layoutMode === 'horizontal' ? a.x - b.x : a.y - b.y))
    for (const n of ordered) {
      file.move(n.id, { parentId: frame.id })
      file.update<'rectangle'>(n.id, { x: n.x - minX, y: n.y - minY })
    }
    return frame.id
  })
}

/** Direction, gap and padding that keep children roughly where they are. */
export function inferLayout(
  kids: readonly SceneNode[],
  width: number,
  height: number,
): Pick<AutoLayoutFields, 'layoutMode' | 'itemSpacing' | 'paddingTop' | 'paddingRight' | 'paddingBottom' | 'paddingLeft' | 'counterAxisAlignItems' | 'primaryAxisAlignItems'> {
  if (kids.length === 0) {
    return { layoutMode: 'vertical', itemSpacing: 10, paddingTop: 10, paddingRight: 10, paddingBottom: 10, paddingLeft: 10, counterAxisAlignItems: 'min', primaryAxisAlignItems: 'min' }
  }
  const spanX = Math.max(...kids.map((k) => k.x + k.width)) - Math.min(...kids.map((k) => k.x))
  const spanY = Math.max(...kids.map((k) => k.y + k.height)) - Math.min(...kids.map((k) => k.y))
  const horizontal = kids.length > 1 ? spanX - Math.max(...kids.map((k) => k.width)) > spanY - Math.max(...kids.map((k) => k.height)) : width >= height
  const sorted = [...kids].sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y))
  const gaps: number[] = []
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]
    gaps.push(horizontal ? sorted[i].x - (prev.x + prev.width) : sorted[i].y - (prev.y + prev.height))
  }
  const gap = gaps.length > 0 ? Math.max(0, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)) : 0
  const minX = Math.min(...kids.map((k) => k.x))
  const minY = Math.min(...kids.map((k) => k.y))
  const maxX = Math.max(...kids.map((k) => k.x + k.width))
  const maxY = Math.max(...kids.map((k) => k.y + k.height))
  return {
    layoutMode: horizontal ? 'horizontal' : 'vertical',
    itemSpacing: gap,
    paddingTop: Math.max(0, Math.round(minY)),
    paddingLeft: Math.max(0, Math.round(minX)),
    paddingRight: Math.max(0, Math.round(width - maxX)),
    paddingBottom: Math.max(0, Math.round(height - maxY)),
    counterAxisAlignItems: 'min',
    primaryAxisAlignItems: 'min',
  }
}
