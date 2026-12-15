/**
 * The renderer contract (ADR 0002). The editor and export talk to this
 * interface, never to a drawing context, so a WebGL renderer can replace the
 * Canvas 2D one without changes elsewhere.
 */
import type { NodeId } from '../doc/schema'
import type { Matrix } from './math'
import type { Scene } from './scene'

/** Everything needed to draw one frame. */
export interface RenderFrame {
  scene: Scene
  /** The page to draw. */
  pageId: NodeId
  /** World (page) coordinates to CSS pixels of the target, e.g. `Viewport.matrix`. */
  view: Matrix
  /**
   * Nodes whose world bounds touch the visible area (C-03 `SpatialIndex.cull`).
   * Nodes outside it are not painted; their children still are, unless the
   * node clips its content. Undefined draws every node.
   */
  visible?: ReadonlySet<NodeId>
  /** Fill the target with the page background first. Default true. */
  background?: boolean
}

export interface RenderStats {
  /** Nodes painted. */
  drawn: number
  /** Nodes skipped because they were outside the visible area. */
  culled: number
  /** Time spent in render(), in milliseconds. */
  ms: number
}

export interface Renderer {
  /**
   * Sets the size of the drawing surface in CSS pixels and the device pixel
   * ratio. The backing store becomes width*dpr by height*dpr pixels.
   */
  resize(width: number, height: number, dpr: number): void
  /** Draws a whole frame. */
  render(frame: RenderFrame): RenderStats
  /** Frees resources. The renderer cannot be used afterwards. */
  dispose(): void
}
