/** What every canvas tool shares: pointer input and the editor objects it acts on. */
import type { Rect, Scene, SpatialIndex, Viewport } from '../../canvas'
import type { FileDoc } from '../../doc/file.ts'
import type { NodeId, Vec2 } from '../../doc/schema.ts'
import type { Selection } from '../selection.ts'
import type { ToolId } from '../toolbar.ts'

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

export interface ToolContext {
  file: FileDoc
  scene: Scene
  index: SpatialIndex
  selection: Selection
  pageId: () => NodeId
  zoom: () => number
  /** Asks for a redraw of the overlay. */
  invalidate: () => void
  /** Switches the active tool, e.g. back to Move after drawing a shape. */
  setTool?: (tool: ToolId) => void
  /** Starts editing a text node, with the caret at a world point or everything selected. */
  editText?: (id: NodeId, at: Vec2 | 'all') => void
  /** Enters vector edit mode for a vector node. */
  editVector?: (id: NodeId) => void
}

/** A tool that handles pointer input on the canvas. */
export interface CanvasTool {
  down(p: ToolPointer): void
  move(p: ToolPointer): void
  up(p: ToolPointer): void
  /** Ends a gesture without a pointer up. */
  cancel(): void
  /** The pointer left the canvas. */
  leave(): void
  /** Node outlined as hovered, if any. */
  readonly hover: NodeId | null
  /** Marquee rect in world coordinates, if any. */
  readonly marquee: Rect | null
  /** True while a drag changes the document (handles are hidden). */
  readonly transforming: boolean
  /** 'idle' when no gesture is going on. */
  readonly gesture: string
  /** Extra drawing on the overlay, in CSS pixels of the canvas host. */
  drawOverlay?(ctx: CanvasRenderingContext2D, viewport: Viewport): void
  /** Ends work that outlives a drag (a path being drawn). True when there was some. */
  finish?(opts?: { keepTool?: boolean }): boolean
}

/** Pixels the pointer must travel before a press becomes a drag. */
export const DRAG_THRESHOLD = 3
