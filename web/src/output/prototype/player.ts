/**
 * The prototype player (O-03): which frame is showing, which overlays are
 * open, and what a click or hover does. It knows nothing about drawing; the
 * present mode (O-04) hit tests the pointer, calls `click` and `hoverStart`,
 * and animates the transitions the player reports with `transitionFrame`.
 *
 * Screens are the top-level frames of a page (frames, components, component
 * sets and instances whose parent is the page).
 */
import type {
  FidmaNode,
  NodeId,
  OverlayPosition,
  PageNode,
  PrototypeAction,
  PrototypeTransition,
  PrototypeTrigger,
  Reaction,
  SceneNode,
  TransitionEasing,
} from '../../doc/schema.ts'

/** The part of a Scene (or FileDoc) the player reads. */
export interface PlayerSource {
  get(id: NodeId): FidmaNode | undefined | null
  /** Children of a page or container, bottom to top. */
  childrenOf(id: NodeId): readonly NodeId[]
  parentOf(id: NodeId): NodeId | null
}

export interface OpenOverlay {
  frameId: NodeId
  position: OverlayPosition
  closeOnOutsideClick: boolean
  background: boolean
  transition: PrototypeTransition
}

/** What is on screen. */
export interface PlayerView {
  frameId: NodeId
  overlays: OpenOverlay[]
}

export type PlayerTransition =
  /** A new screen replaced `from`; `reverse` plays the transition backwards (going back). */
  | { kind: 'screen'; from: NodeId; to: NodeId; transition: PrototypeTransition; reverse: boolean }
  | { kind: 'overlay-open'; overlay: OpenOverlay }
  | { kind: 'overlay-close'; overlay: OpenOverlay }

export type PlayerListener = (view: PlayerView, transition: PlayerTransition | null) => void

const SCREEN_TYPES = new Set(['frame', 'component', 'component-set', 'instance'])

interface HistoryEntry {
  view: PlayerView
  /** The transition that left this view, played backwards when going back. */
  transition: PrototypeTransition
}

export class PrototypePlayer {
  private readonly source: PlayerSource
  readonly pageId: NodeId
  private current: PlayerView
  private history: HistoryEntry[] = []
  /** The view before a hover started, restored when it ends. */
  private beforeHover: { view: PlayerView; history: number } | null = null
  private listeners = new Set<PlayerListener>()

  constructor(source: PlayerSource, pageId: NodeId, startId?: NodeId) {
    this.source = source
    this.pageId = pageId
    const start = startId && this.isScreen(startId) ? startId : this.defaultStart()
    if (!start) throw new Error('This page has no frames to present')
    this.current = { frameId: start, overlays: [] }
  }

  /** The screen to start on: the first flow, else the top left frame. */
  defaultStart(): NodeId | null {
    const page = this.source.get(this.pageId) as PageNode | undefined
    for (const flow of page?.flows ?? []) if (this.isScreen(flow.startNodeId)) return flow.startNodeId
    return this.screens()[0] ?? null
  }

  /**
   * Top-level frames of the page in reading order: rows from top to bottom,
   * left to right within a row; ties keep the layers panel order.
   */
  screens(): NodeId[] {
    const ids = [...this.source.childrenOf(this.pageId)].reverse().filter((id) => this.isScreen(id))
    const box = (id: NodeId) => this.source.get(id) as SceneNode
    return ids
      .map((id, i) => ({ id, i, n: box(id) }))
      .sort((a, b) => {
        if (a.n.y + a.n.height <= b.n.y) return -1
        if (b.n.y + b.n.height <= a.n.y) return 1
        return a.n.x - b.n.x || a.i - b.i
      })
      .map((e) => e.id)
  }

  isScreen(id: NodeId): boolean {
    const node = this.source.get(id)
    return !!node && SCREEN_TYPES.has(node.type) && this.source.parentOf(id) === this.pageId && node.visible
  }

  get view(): PlayerView {
    return this.current
  }

  get canGoBack(): boolean {
    return this.history.length > 0
  }

  subscribe(listener: PlayerListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(view: PlayerView, transition: PlayerTransition | null): void {
    this.current = view
    for (const l of this.listeners) l(view, transition)
  }

  /** The screen (top-level frame) a node is in, or null. */
  screenOf(id: NodeId): NodeId | null {
    let cur: NodeId | null = id
    while (cur !== null) {
      const parent = this.source.parentOf(cur)
      if (parent === this.pageId) return cur
      cur = parent
    }
    return null
  }

  /** The screen a pointer event goes to: the top overlay, the base screen, or neither. */
  private layerOf(id: NodeId | null): 'top' | 'below' | 'base' | 'none' {
    if (id === null) return 'none'
    const screen = this.screenOf(id)
    const { overlays, frameId } = this.current
    const top = overlays.at(-1)
    if (top && screen === top.frameId) return 'top'
    if (overlays.some((o) => o.frameId === screen)) return 'below'
    return screen === frameId ? (top ? 'below' : 'base') : 'none'
  }

  /** The nearest node from `id` up to its screen with a reaction for the trigger. */
  findReaction(id: NodeId, trigger: PrototypeTrigger): { nodeId: NodeId; reaction: Reaction } | null {
    for (let cur: NodeId | null = id; cur !== null && cur !== this.pageId; cur = this.source.parentOf(cur)) {
      const node = this.source.get(cur)
      if (!node || node.type === 'page') return null
      const reaction = (node as SceneNode).reactions.find((r) => r.trigger === trigger && this.isUsable(r.action))
      if (reaction) return { nodeId: cur, reaction }
    }
    return null
  }

  private isUsable(action: PrototypeAction): boolean {
    if (action.type === 'navigate' || action.type === 'overlay') return this.isScreen(action.destinationId)
    if (action.type === 'back') return this.history.length > 0
    return this.current.overlays.length > 0
  }

  /** Nodes with interactions on what is showing now, for hotspot hints. */
  hotspots(): NodeId[] {
    const out: NodeId[] = []
    const top = this.current.overlays.at(-1)
    const walk = (id: NodeId) => {
      const node = this.source.get(id)
      if (!node || node.type === 'page' || !node.visible) return
      if (node.reactions.some((r) => this.isUsable(r.action))) out.push(id)
      for (const c of this.source.childrenOf(id)) walk(c)
    }
    walk(top ? top.frameId : this.current.frameId)
    return out
  }

  /**
   * A click on the deepest node under the pointer (null for the empty area
   * around the screen). Returns true when it did something.
   */
  click(id: NodeId | null): boolean {
    const layer = this.layerOf(id)
    const top = this.current.overlays.at(-1)
    if (top && layer !== 'top') {
      if (!top.closeOnOutsideClick) return false
      this.closeOverlay()
      return true
    }
    if (id === null || layer === 'none') return false
    const found = this.findReaction(id, 'click')
    if (!found) return false
    this.endHover(false)
    this.run(found.reaction.action)
    return true
  }

  /** The pointer moved onto a node. Starts a hover interaction if it has one. */
  hoverStart(id: NodeId): boolean {
    if (this.beforeHover) return false
    const layer = this.layerOf(id)
    if (layer !== 'top' && layer !== 'base') return false
    const found = this.findReaction(id, 'hover')
    if (!found) return false
    this.beforeHover = { view: this.current, history: this.history.length }
    this.run(found.reaction.action)
    return true
  }

  /** The pointer left the hovered node (and what it opened): undo the hover. */
  hoverEnd(): void {
    this.endHover(true)
  }

  get hovering(): boolean {
    return this.beforeHover !== null
  }

  private endHover(restore: boolean): void {
    const saved = this.beforeHover
    this.beforeHover = null
    if (!saved || !restore) return
    this.history.length = saved.history
    const prev = this.current
    const closing = prev.overlays.slice(saved.view.overlays.length)
    if (prev.frameId !== saved.view.frameId) {
      const transition = { type: 'instant', direction: 'left', durationMs: 0, easing: 'linear' } as PrototypeTransition
      this.set(saved.view, { kind: 'screen', from: prev.frameId, to: saved.view.frameId, transition, reverse: true })
    } else if (closing.length > 0) {
      this.set(saved.view, { kind: 'overlay-close', overlay: closing[closing.length - 1] })
    }
  }

  /** Runs an action as if it was triggered. */
  run(action: PrototypeAction): void {
    switch (action.type) {
      case 'navigate': {
        if (!this.isScreen(action.destinationId) || action.destinationId === this.current.frameId) return
        const from = this.current.frameId
        this.history.push({ view: this.current, transition: action.transition })
        this.set({ frameId: action.destinationId, overlays: [] }, { kind: 'screen', from, to: action.destinationId, transition: action.transition, reverse: false })
        return
      }
      case 'overlay': {
        if (!this.isScreen(action.destinationId)) return
        const overlay: OpenOverlay = {
          frameId: action.destinationId,
          position: action.position,
          closeOnOutsideClick: action.closeOnOutsideClick,
          background: action.background,
          transition: action.transition,
        }
        this.set({ ...this.current, overlays: [...this.current.overlays, overlay] }, { kind: 'overlay-open', overlay })
        return
      }
      case 'close-overlay':
        this.closeOverlay()
        return
      case 'back':
        this.back()
        return
    }
  }

  closeOverlay(): void {
    const top = this.current.overlays.at(-1)
    if (!top) return
    this.set({ ...this.current, overlays: this.current.overlays.slice(0, -1) }, { kind: 'overlay-close', overlay: top })
  }

  /** Goes back to the previous screen, playing its transition backwards. */
  back(): void {
    if (this.current.overlays.length > 0) return this.closeOverlay()
    const entry = this.history.pop()
    if (!entry) return
    const from = this.current.frameId
    this.set(entry.view, { kind: 'screen', from, to: entry.view.frameId, transition: entry.transition, reverse: true })
  }

  /** Back to the start (or another screen), with no history. */
  restart(startId?: NodeId): void {
    const start = startId && this.isScreen(startId) ? startId : this.defaultStart()
    if (!start) return
    this.history = []
    this.beforeHover = null
    this.set({ frameId: start, overlays: [] }, null)
  }

  /** Jumps to a screen without a transition (the screen list of present mode). */
  goTo(id: NodeId): void {
    if (!this.isScreen(id) || id === this.current.frameId) return
    const from = this.current.frameId
    const transition: PrototypeTransition = { type: 'instant', direction: 'left', durationMs: 0, easing: 'linear' }
    this.history.push({ view: this.current, transition })
    this.set({ frameId: id, overlays: [] }, { kind: 'screen', from, to: id, transition, reverse: false })
  }
}

// ---------------------------------------------------------------------------
// Transition animation
// ---------------------------------------------------------------------------

export function ease(easing: TransitionEasing, t: number): number {
  const x = Math.min(1, Math.max(0, t))
  switch (easing) {
    case 'linear':
      return x
    case 'ease-in':
      return x * x * x
    case 'ease-out':
      return 1 - (1 - x) ** 3
    case 'ease-in-out':
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2
  }
}

/** Placement of a layer during a transition: offset as a fraction of the viewport, and opacity. */
export interface LayerPose {
  dx: number
  dy: number
  opacity: number
}

export interface TransitionPoses {
  /** The screen or view being left. */
  from: LayerPose
  /** The screen or overlay coming in. */
  to: LayerPose
}

/** Turns -0 into 0. */
const z = (v: number) => v + 0

const SHOWN: LayerPose = { dx: 0, dy: 0, opacity: 1 }

function towards(direction: PrototypeTransition['direction']): { x: number; y: number } {
  // The direction the content moves in: 'left' comes in from the right.
  switch (direction) {
    case 'left':
      return { x: -1, y: 0 }
    case 'right':
      return { x: 1, y: 0 }
    case 'up':
      return { x: 0, y: -1 }
    case 'down':
      return { x: 0, y: 1 }
  }
}

/**
 * Poses of the outgoing and incoming layer at time t (0 to 1) of a
 * transition. Played in reverse (going back), the layers swap roles and the
 * motion runs backwards: then `from` is the one to draw on top. An instant
 * transition has nothing to animate.
 */
export function transitionFrame(transition: PrototypeTransition, t: number, reverse = false): TransitionPoses {
  const p = ease(transition.easing, reverse ? 1 - t : t)
  const move = towards(transition.direction)
  let leaving: LayerPose = SHOWN
  let entering: LayerPose = SHOWN
  switch (transition.type) {
    case 'instant':
      break
    case 'dissolve':
      entering = { dx: 0, dy: 0, opacity: p }
      break
    case 'slide-in':
      entering = { dx: z(-move.x * (1 - p)), dy: z(-move.y * (1 - p)), opacity: 1 }
      break
    case 'push':
      entering = { dx: z(-move.x * (1 - p)), dy: z(-move.y * (1 - p)), opacity: 1 }
      leaving = { dx: z(move.x * p), dy: z(move.y * p), opacity: 1 }
      break
  }
  // Going back: the screen we leave is the one that came in, so swap roles.
  return reverse ? { from: entering, to: leaving } : { from: leaving, to: entering }
}
