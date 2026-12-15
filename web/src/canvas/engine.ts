/**
 * CanvasEngine ties a scene, a viewport and a renderer to a canvas element:
 * it follows the element's size and device pixel ratio, wires viewport input
 * and redraws on the next animation frame after any change. The editor's
 * canvas host (E-01) creates one per open file.
 */
import type { NodeId } from '../doc/schema'
import { Canvas2DRenderer } from './canvas2d'
import { FontLoader } from './fonts'
import { ImageCache } from './images'
import { attachViewportInput, type ViewportInputOptions } from './input'
import { unionRects, type Rect } from './math'
import type { Renderer, RenderStats } from './renderer'
import { DEFAULT_RULER_THEME, drawRulers, type RulerTheme } from './rulers'
import type { Scene } from './scene'
import { Viewport } from './viewport'

export interface CanvasEngineOptions {
  scene: Scene
  pageId: NodeId
  /** Defaults to a Canvas2DRenderer on the canvas, with image and font loading. */
  renderer?: Renderer
  /** URL of an image asset by content hash (F-09), for the default renderer's image fills. */
  assetUrl?: (assetHash: string) => string
  viewport?: Viewport
  /** A canvas stacked above the scene canvas for rulers; none means no rulers. */
  overlay?: HTMLCanvasElement
  rulerTheme?: RulerTheme
  /** Nodes to draw for a visible world rect (C-03 `SpatialIndex.cull`). Without it every node is drawn. */
  cull?: (visible: Rect, pageId: NodeId) => ReadonlySet<NodeId>
  /** Extra drawing after the scene, on the overlay, e.g. selection outlines (E-03). */
  drawOverlay?: (ctx: CanvasRenderingContext2D, viewport: Viewport) => void
  input?: ViewportInputOptions | false
  onRender?: (stats: RenderStats) => void
}

export class CanvasEngine {
  readonly scene: Scene
  readonly viewport: Viewport
  readonly renderer: Renderer
  private readonly canvas: HTMLCanvasElement
  private readonly options: CanvasEngineOptions
  private _pageId: NodeId
  private frame = 0
  private cleanups: Array<() => void> = []
  /** World rect highlighted on the rulers (selection bounds). */
  rulerHighlight: Rect | undefined

  constructor(canvas: HTMLCanvasElement, options: CanvasEngineOptions) {
    this.canvas = canvas
    this.options = options
    this.scene = options.scene
    this._pageId = options.pageId
    this.viewport = options.viewport ?? new Viewport()
    if (options.renderer) this.renderer = options.renderer
    else {
      const renderer = new Canvas2DRenderer(canvas)
      renderer.fonts = new FontLoader(() => {
        renderer.clearTextCache()
        this.invalidate()
      })
      if (options.assetUrl) renderer.images = new ImageCache(options.assetUrl, () => this.invalidate())
      this.renderer = renderer
    }

    this.cleanups.push(this.scene.subscribe(() => this.invalidate()))
    this.cleanups.push(this.viewport.subscribe(() => this.invalidate()))
    if (options.input !== false) {
      const host = canvas.parentElement ?? canvas
      this.cleanups.push(attachViewportInput(host, this.viewport, options.input || {}))
    }
    this.watchSize()
    this.watchDpr()
    this.syncSize()
  }

  get pageId(): NodeId {
    return this._pageId
  }

  set pageId(id: NodeId) {
    this._pageId = id
    this.invalidate()
  }

  /** Schedules a redraw on the next animation frame. */
  invalidate(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.renderNow()
    })
  }

  /** Draws immediately. */
  renderNow(): RenderStats {
    const { viewport, scene } = this
    const visible = this.options.cull?.(viewport.visibleRect, this._pageId)
    const stats = this.renderer.render({ scene, pageId: this._pageId, view: viewport.matrix, visible })
    const overlay = this.options.overlay?.getContext('2d')
    if (overlay) {
      overlay.setTransform(1, 0, 0, 1, 0, 0)
      overlay.clearRect(0, 0, overlay.canvas.width, overlay.canvas.height)
      if (this.options.drawOverlay) {
        overlay.save()
        overlay.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0)
        this.options.drawOverlay(overlay, viewport)
        overlay.restore()
      }
      drawRulers(overlay, viewport, this.options.rulerTheme ?? DEFAULT_RULER_THEME, this.rulerHighlight)
    }
    this.options.onRender?.(stats)
    return stats
  }

  /** World bounds of all nodes on the page, or null for an empty page. */
  pageBounds(pageId = this._pageId): Rect | null {
    return unionRects(this.scene.childrenOf(pageId).map((id) => this.scene.worldBounds(id)))
  }

  /** Zoom to fit everything on the page (Shift+1), never above 100%. */
  zoomToFit(): void {
    const bounds = this.pageBounds()
    if (bounds) this.viewport.zoomToFit(bounds, 48, 1)
  }

  /** Zoom to a set of nodes (Shift+2). */
  zoomToNodes(ids: Iterable<NodeId>): void {
    const bounds = unionRects([...ids].filter((id) => this.scene.has(id)).map((id) => this.scene.worldBounds(id)))
    if (bounds) this.viewport.zoomToFit(bounds, 48)
  }

  dispose(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    for (const fn of this.cleanups) fn()
    this.cleanups = []
    this.renderer.dispose()
  }

  private syncSize(): void {
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    const dpr = window.devicePixelRatio || 1
    this.viewport.resize(width, height, dpr)
    this.renderer.resize(width, height, dpr)
    const overlay = this.options.overlay
    if (overlay) {
      overlay.width = Math.max(1, Math.round(width * dpr))
      overlay.height = Math.max(1, Math.round(height * dpr))
    }
    this.invalidate()
  }

  private watchSize(): void {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => this.syncSize())
    observer.observe(this.canvas)
    this.cleanups.push(() => observer.disconnect())
  }

  /** devicePixelRatio changes when the window moves to another screen or the page zoom changes. */
  private watchDpr(): void {
    if (typeof matchMedia === 'undefined') return
    let query: MediaQueryList | null = null
    const onChange = () => {
      this.syncSize()
      listen()
    }
    const listen = () => {
      query?.removeEventListener('change', onChange)
      query = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      query.addEventListener('change', onChange)
    }
    listen()
    this.cleanups.push(() => query?.removeEventListener('change', onChange))
  }
}
