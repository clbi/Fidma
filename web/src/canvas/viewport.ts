/**
 * The viewport (C-02): which part of the infinite canvas is on screen.
 *
 * State is the world point at the top left of the screen (`x`, `y`) and the
 * zoom (CSS pixels per world unit). `matrix` maps world to CSS pixels and is
 * what the renderer takes as `RenderFrame.view`.
 */
import type { Vec2 } from '../doc/schema'
import type { Matrix, Rect } from './math'

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 256

export interface ViewportState {
  x: number
  y: number
  zoom: number
}

export type ViewportListener = (viewport: Viewport) => void

export class Viewport {
  x = 0
  y = 0
  zoom = 1
  /** Size of the canvas element in CSS pixels. */
  width = 0
  height = 0
  /** Device pixel ratio of the screen the canvas is on. */
  dpr = 1
  private listeners = new Set<ViewportListener>()

  constructor(init: Partial<ViewportState> = {}) {
    this.x = init.x ?? 0
    this.y = init.y ?? 0
    this.zoom = clampZoom(init.zoom ?? 1)
  }

  get state(): ViewportState {
    return { x: this.x, y: this.y, zoom: this.zoom }
  }

  /** World to CSS pixels. */
  get matrix(): Matrix {
    return [this.zoom, 0, 0, this.zoom, -this.x * this.zoom, -this.y * this.zoom]
  }

  /** The world rectangle on screen. */
  get visibleRect(): Rect {
    return {
      minX: this.x,
      minY: this.y,
      maxX: this.x + this.width / this.zoom,
      maxY: this.y + this.height / this.zoom,
    }
  }

  subscribe(listener: ViewportListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  screenToWorld(p: Vec2): Vec2 {
    return { x: this.x + p.x / this.zoom, y: this.y + p.y / this.zoom }
  }

  worldToScreen(p: Vec2): Vec2 {
    return { x: (p.x - this.x) * this.zoom, y: (p.y - this.y) * this.zoom }
  }

  resize(width: number, height: number, dpr = this.dpr): void {
    if (width === this.width && height === this.height && dpr === this.dpr) return
    this.width = width
    this.height = height
    this.dpr = dpr > 0 ? dpr : 1
    this.emit()
  }

  set(state: Partial<ViewportState>): void {
    this.x = state.x ?? this.x
    this.y = state.y ?? this.y
    this.zoom = clampZoom(state.zoom ?? this.zoom)
    this.emit()
  }

  /** Moves the content by a distance in screen pixels (drag right shows what is to the left). */
  panBy(dx: number, dy: number): void {
    this.x -= dx / this.zoom
    this.y -= dy / this.zoom
    this.emit()
  }

  /** Sets the zoom while keeping the world point under `screen` in place. */
  zoomTo(zoom: number, screen: Vec2 = this.center()): void {
    const anchor = this.screenToWorld(screen)
    this.zoom = clampZoom(zoom)
    this.x = anchor.x - screen.x / this.zoom
    this.y = anchor.y - screen.y / this.zoom
    this.emit()
  }

  /** Multiplies the zoom, keeping the world point under `screen` in place. */
  zoomBy(factor: number, screen: Vec2 = this.center()): void {
    this.zoomTo(this.zoom * factor, screen)
  }

  /** Steps to the next zoom level in ZOOM_STEPS (in or out), around the centre. */
  zoomStep(direction: 1 | -1, screen: Vec2 = this.center()): void {
    const eps = 1e-6
    const next =
      direction > 0
        ? (ZOOM_STEPS.find((z) => z > this.zoom + eps) ?? MAX_ZOOM)
        : ([...ZOOM_STEPS].reverse().find((z) => z < this.zoom - eps) ?? MIN_ZOOM)
    this.zoomTo(next, screen)
  }

  /**
   * Fits a world rectangle in the viewport with `padding` CSS pixels on each
   * side and centres it. `maxZoom` stops a small node from filling the
   * screen, e.g. 1 for "zoom to fit" so tiny files are shown at 100%.
   */
  zoomToFit(bounds: Rect, padding = 48, maxZoom = MAX_ZOOM): void {
    const w = Math.max(bounds.maxX - bounds.minX, 1e-6)
    const h = Math.max(bounds.maxY - bounds.minY, 1e-6)
    const availW = Math.max(this.width - 2 * padding, 1)
    const availH = Math.max(this.height - 2 * padding, 1)
    this.zoom = clampZoom(Math.min(availW / w, availH / h, maxZoom))
    const cx = (bounds.minX + bounds.maxX) / 2
    const cy = (bounds.minY + bounds.maxY) / 2
    this.x = cx - this.width / 2 / this.zoom
    this.y = cy - this.height / 2 / this.zoom
    this.emit()
  }

  /** Puts a world point in the centre without changing the zoom. */
  centerOn(p: Vec2): void {
    this.x = p.x - this.width / 2 / this.zoom
    this.y = p.y - this.height / 2 / this.zoom
    this.emit()
  }

  private center(): Vec2 {
    return { x: this.width / 2, y: this.height / 2 }
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this)
  }
}

/** Zoom levels for zoom in/out steps. */
export const ZOOM_STEPS = [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256]

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}
