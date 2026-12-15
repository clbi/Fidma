/**
 * The move tool (E-03): click and box selection, moving, resizing with
 * handles and rotating. Pointer input comes in world coordinates; edits go
 * to the FileDoc in one transaction per pointer move.
 *
 * Modifiers: Shift adds to or removes from the selection, locks moves to an
 * axis, keeps the aspect ratio while resizing and snaps rotation to 15°.
 * Alt resizes from the center. Cmd/Ctrl click selects the deepest node.
 * Double click selects one level deeper.
 */
import { rectFromPoints, Scene, type Rect, type SpatialIndex } from '../../canvas'
import type { FileDoc, NodePatch } from '../../doc/file.ts'
import type { NodeId, Vec2 } from '../../doc/schema.ts'
import type { Selection } from '../selection.ts'
import {
  angleAround,
  frameCenter,
  hitFrame,
  moveNodes,
  resizeBox,
  resizeNodes,
  rotateNodes,
  selectionFrame,
  topLevel,
  type Corner,
  type FrameHit,
  type HandleKind,
  type Patches,
  type SelectionFrame,
} from '../transform.ts'

export interface ToolPointer {
  /** Pointer in world (page) coordinates. */
  world: Vec2
  /** Pointer in CSS pixels of the canvas host. */
  screen: Vec2
  shift: boolean
  alt: boolean
  /** Cmd on macOS, Ctrl elsewhere. */
  mod: boolean
  /** 1 for a single click, 2 for a double click (PointerEvent.detail). */
  clicks: number
}

export interface SelectToolContext {
  file: FileDoc
  scene: Scene
  index: SpatialIndex
  selection: Selection
  pageId: () => NodeId
  zoom: () => number
  /** Asks for a redraw of the overlay. */
  invalidate: () => void
}

/** Sizes in CSS pixels. */
export const HANDLE_SIZE = 8
const HANDLE_HIT = 6
const EDGE_HIT = 4
const ROTATE_HIT = 20
const DRAG_THRESHOLD = 3
const HIT_TOLERANCE = 3
export const ROTATE_SNAP = 15

type State =
  | { kind: 'idle' }
  | { kind: 'press'; start: ToolPointer; collapseTo: NodeId | null; canMove: boolean }
  | { kind: 'move'; start: ToolPointer; base: Scene; ids: NodeId[] }
  | { kind: 'resize'; base: Scene; ids: NodeId[]; frame: SelectionFrame; handle: HandleKind }
  | { kind: 'rotate'; base: Scene; ids: NodeId[]; center: Vec2; startAngle: number }
  | { kind: 'marquee'; start: ToolPointer; base: NodeId[]; rect: Rect }

export class SelectTool {
  private readonly ctx: SelectToolContext
  private state: State = { kind: 'idle' }
  /** Node under the pointer while idle, outlined on the overlay. */
  hover: NodeId | null = null
  /** Frame handle under the pointer while idle. */
  hoverFrame: FrameHit | null = null

  constructor(ctx: SelectToolContext) {
    this.ctx = ctx
  }

  /** The marquee rect in world coordinates while box selecting. */
  get marquee(): Rect | null {
    return this.state.kind === 'marquee' ? this.state.rect : null
  }

  /** True while a drag changes the document. */
  get transforming(): boolean {
    return this.state.kind === 'move' || this.state.kind === 'resize' || this.state.kind === 'rotate'
  }

  /** The current gesture, for cursors and tests. */
  get gesture(): State['kind'] {
    return this.state.kind
  }

  /** The handle being dragged, or under the pointer. */
  get activeHandle(): FrameHit | null {
    if (this.state.kind === 'resize') return { type: 'resize', handle: this.state.handle }
    if (this.state.kind === 'rotate') return { type: 'rotate', corner: 'ne' as Corner }
    return this.hoverFrame
  }

  down(p: ToolPointer): void {
    const { selection, scene } = this.ctx
    this.hover = null

    const frame = selectionFrame(scene, selection.list)
    const frameHit = frame ? this.hitFrame(frame, p.world) : null
    if (frame && frameHit?.type === 'resize') {
      this.state = { kind: 'resize', base: this.snapshot(), ids: this.movable(), frame, handle: frameHit.handle }
      return
    }
    if (frame && frameHit?.type === 'rotate') {
      const center = frameCenter(frame)
      this.state = { kind: 'rotate', base: this.snapshot(), ids: this.movable(), center, startAngle: angleAround(center, p.world) }
      return
    }

    const hit = this.hitNode(p.world)
    if (p.clicks >= 2 && hit) {
      const deeper = this.deeperTarget(hit)
      if (deeper) {
        selection.set([deeper])
        this.state = { kind: 'press', start: p, collapseTo: null, canMove: true }
        this.ctx.invalidate()
        return
      }
    }
    const target = hit ? (p.mod ? hit : this.pickTarget(hit)) : null

    if (target) {
      let collapseTo: NodeId | null = null
      if (p.shift) {
        selection.toggle(target)
      } else if (!selection.has(target)) {
        selection.set([target])
      } else if (selection.size > 1) {
        collapseTo = target
      }
      this.state = { kind: 'press', start: p, collapseTo, canMove: selection.has(target) }
    } else if (frameHit?.type === 'inside' && !p.shift) {
      // Dragging the empty space inside a multi-selection moves it.
      this.state = { kind: 'press', start: p, collapseTo: null, canMove: true }
    } else {
      if (!p.shift) selection.clear()
      this.state = { kind: 'marquee', start: p, base: [...selection.list], rect: rectFromPoints([p.world, p.world]) }
    }
    this.ctx.invalidate()
  }

  move(p: ToolPointer): void {
    const s = this.state
    switch (s.kind) {
      case 'idle':
        this.updateHover(p)
        return
      case 'press': {
        const dist = Math.hypot(p.screen.x - s.start.screen.x, p.screen.y - s.start.screen.y)
        if (dist < DRAG_THRESHOLD || !s.canMove) return
        const ids = this.movable()
        if (ids.length === 0) return
        this.state = { kind: 'move', start: s.start, base: this.snapshot(), ids }
        this.move(p)
        return
      }
      case 'move': {
        const delta = { x: p.world.x - s.start.world.x, y: p.world.y - s.start.world.y }
        this.write(moveNodes(s.base, s.ids, delta, { shift: p.shift }))
        return
      }
      case 'resize': {
        const box = resizeBox(s.frame, s.handle, p.world, { shift: p.shift, alt: p.alt })
        this.write(resizeNodes(s.base, s.ids, s.frame, box))
        return
      }
      case 'rotate': {
        const delta = angleAround(s.center, p.world) - s.startAngle
        this.write(rotateNodes(s.base, s.ids, s.center, delta, { snap: p.shift ? ROTATE_SNAP : undefined }))
        return
      }
      case 'marquee': {
        s.rect = rectFromPoints([s.start.world, p.world])
        const page = this.ctx.pageId()
        const hits = this.ctx.index.hitTestRect(s.rect, page, { filter: (id) => this.ctx.scene.parentOf(id) === page })
        if (p.shift) {
          // Shift+drag toggles what the box covers against the selection it started with.
          const base = new Set(s.base)
          for (const id of hits) {
            if (base.has(id)) base.delete(id)
            else base.add(id)
          }
          this.ctx.selection.set(base)
        } else {
          this.ctx.selection.set(hits.slice().reverse())
        }
        this.ctx.invalidate()
        return
      }
    }
  }

  up(p: ToolPointer): void {
    const s = this.state
    if (s.kind === 'press' && s.collapseTo) this.ctx.selection.set([s.collapseTo])
    this.state = { kind: 'idle' }
    this.updateHover(p)
    this.ctx.invalidate()
  }

  /** Ends a gesture without a pointer up, e.g. on Escape or lost capture. Edits made so far stay. */
  cancel(): void {
    this.state = { kind: 'idle' }
    this.ctx.invalidate()
  }

  /** Leaves hover state when the pointer leaves the canvas. */
  leave(): void {
    if (this.hover === null && this.hoverFrame === null) return
    this.hover = null
    this.hoverFrame = null
    this.ctx.invalidate()
  }

  private updateHover(p: ToolPointer): void {
    const frame = selectionFrame(this.ctx.scene, this.ctx.selection.list)
    const frameHit = frame ? this.hitFrame(frame, p.world) : null
    const handle = frameHit && frameHit.type !== 'inside' ? frameHit : null
    const hit = handle ? null : this.hitNode(p.world)
    const hover = hit ? (p.mod ? hit : this.pickTarget(hit)) : null
    if (hover === this.hover && sameHit(handle, this.hoverFrame)) return
    this.hover = hover
    this.hoverFrame = handle
    this.ctx.invalidate()
  }

  private hitFrame(frame: SelectionFrame, world: Vec2): FrameHit | null {
    const z = this.ctx.zoom()
    // Handles of a tiny selection would cover it; let clicks through to the node instead.
    const small = Math.min(frame.width, frame.height) * z < HANDLE_SIZE * 3
    return hitFrame(frame, world, {
      handle: (small ? HANDLE_HIT / 2 : HANDLE_HIT) / z,
      edge: EDGE_HIT / z,
      rotate: ROTATE_HIT / z,
    })
  }

  private hitNode(world: Vec2): NodeId | null {
    return this.ctx.index.hitTestPoint(world, this.ctx.pageId(), { tolerance: HIT_TOLERANCE / this.ctx.zoom() })
  }

  /**
   * The node a click on `hit` selects: the closest ancestor (or the hit
   * itself) that sits directly on the page or next to a selected node, so
   * clicks stay at the level the user is working at.
   */
  pickTarget(hit: NodeId): NodeId {
    const { scene, selection } = this.ctx
    const levels = new Set<NodeId | null>([this.ctx.pageId()])
    for (const id of selection.list) levels.add(scene.parentOf(id))
    for (let cur: NodeId | null = hit; cur !== null; cur = scene.parentOf(cur)) {
      if (levels.has(scene.parentOf(cur))) return cur
    }
    return hit
  }

  /** On double click: the child of a selected node on the way to `hit`. */
  private deeperTarget(hit: NodeId): NodeId | null {
    const { scene, selection } = this.ctx
    for (let cur: NodeId | null = hit; cur !== null; cur = scene.parentOf(cur)) {
      const parent = scene.parentOf(cur)
      if (parent !== null && selection.has(parent)) return cur
    }
    return null
  }

  /** Selected nodes that may be transformed: not locked, and not inside another selected node. */
  private movable(): NodeId[] {
    const { scene, selection } = this.ctx
    return topLevel(scene, selection.list).filter((id) => !scene.isLocked(id))
  }

  /** A copy of the scene at the start of a drag, so each move is computed from the start. */
  private snapshot(): Scene {
    const { scene } = this.ctx
    const nodes = []
    for (const page of scene.pages) {
      nodes.push(scene.get(page)!)
      for (const id of scene.paintList(page)) nodes.push(scene.get(id)!)
    }
    return Scene.fromNodes(nodes, scene.pages)
  }

  private write(patches: Patches): void {
    writePatches(this.ctx.file, patches)
  }
}

/** Writes transform patches to the file as one transaction. */
export function writePatches(file: FileDoc, patches: Patches): void {
  file.transact(() => {
    for (const [id, patch] of patches) file.update(id, patch as NodePatch<'rectangle'>)
  })
}

function sameHit(a: FrameHit | null, b: FrameHit | null): boolean {
  if (a === null || b === null) return a === b
  return JSON.stringify(a) === JSON.stringify(b)
}
