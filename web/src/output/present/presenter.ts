/**
 * Draws a running prototype on a canvas (O-04): the device frame, the
 * current screen with its overlays, transitions between them and hotspot
 * hints, and turns pointer input into player clicks and hovers.
 *
 * Each screen is drawn once into its own layer canvas by the Canvas 2D
 * renderer (from a scene holding only that frame), then composited with the
 * offsets and opacity of the running transition.
 */
import { Canvas2DRenderer, type CanvasTarget } from '../../canvas/canvas2d.ts'
import type { FontSource } from '../../canvas/fonts.ts'
import type { ImageSource } from '../../canvas/images.ts'
import { multiply, scaling, translation } from '../../canvas/math.ts'
import type { Scene } from '../../canvas/scene.ts'
import type { NodeId, PageNode, PrototypeDevice, Vec2 } from '../../doc/schema.ts'
import { isolate } from '../export/export.ts'
import { hitTest } from './hit.ts'
import { boxContains, maxScroll, overlayBox, presentLayout, type Box, type PresentLayout } from './layout.ts'
import { transitionFrame, type LayerPose, type OpenOverlay, type PlayerTransition, type PrototypePlayer } from '../prototype/player.ts'

export const BACKDROP = '#1e1e1e'
const HOTSPOT_MS = 700

interface Layer {
  canvas: HTMLCanvasElement | OffscreenCanvas
  renderer: Canvas2DRenderer
  key: string
}

interface Animation {
  transition: PlayerTransition
  start: number
  duration: number
}

export interface PresenterOptions {
  images?: ImageSource
  fonts?: FontSource
  /** Makes layer canvases; defaults to OffscreenCanvas or a canvas element. */
  createCanvas?: (w: number, h: number) => HTMLCanvasElement | OffscreenCanvas
  now?: () => number
  requestFrame?: (cb: () => void) => void
}

function defaultCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

export class Presenter {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly scene: Scene
  readonly player: PrototypePlayer
  private readonly options: PresenterOptions
  private layers = new Map<NodeId, Layer>()
  private size = { w: 1, h: 1, dpr: 1 }
  private anim: Animation | null = null
  private hotspotsUntil = 0
  private scrollY = 0
  private queued = false
  private hoverBox: Box | null = null
  private disposed = false
  private readonly cleanups: (() => void)[] = []

  constructor(canvas: HTMLCanvasElement, scene: Scene, player: PrototypePlayer, options: PresenterOptions = {}) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D is not available')
    this.ctx = ctx
    this.scene = scene
    this.player = player
    this.options = options
    this.cleanups.push(
      player.subscribe((_, transition) => {
        this.scrollY = 0
        const t = !transition ? null : transition.kind === 'screen' ? transition.transition : transition.overlay.transition
        const duration = t && t.type !== 'instant' ? t.durationMs : 0
        this.anim = transition && duration > 0 ? { transition, start: this.now(), duration } : null
        this.invalidate()
      }),
      scene.subscribe(() => {
        this.layers.forEach((l) => (l.key = ''))
        this.invalidate()
      }),
    )
  }

  private now(): number {
    return this.options.now?.() ?? performance.now()
  }

  resize(w: number, h: number, dpr: number): void {
    this.size = { w: Math.max(1, w), h: Math.max(1, h), dpr: dpr > 0 ? dpr : 1 }
    this.canvas.width = Math.round(this.size.w * this.size.dpr)
    this.canvas.height = Math.round(this.size.h * this.size.dpr)
    this.invalidate()
  }

  /** Redraws on the next frame. */
  invalidate(): void {
    if (this.queued || this.disposed) return
    this.queued = true
    const run = () => {
      this.queued = false
      this.draw()
    }
    if (this.options.requestFrame) this.options.requestFrame(run)
    else if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(run)
    else setTimeout(run, 16)
  }

  /** Drops drawn screens, e.g. after fonts or images loaded. */
  refresh(): void {
    for (const l of this.layers.values()) {
      l.renderer.clearTextCache()
      l.key = ''
    }
    this.invalidate()
  }

  private get device(): PrototypeDevice {
    const page = this.scene.get(this.player.pageId) as PageNode | undefined
    return page?.prototypeDevice ?? 'none'
  }

  private frameSize(id: NodeId): { w: number; h: number } {
    const b = this.scene.worldBounds(id)
    return { w: b.maxX - b.minX, h: b.maxY - b.minY }
  }

  /** The layout of the current screen. */
  layout(): PresentLayout {
    return presentLayout(this.size, this.frameSize(this.player.view.frameId), this.device)
  }

  private layer(id: NodeId, scale: number): Layer | null {
    const node = this.scene.get(id)
    if (!node || node.type === 'page') return null
    const b = this.scene.worldBounds(id)
    const dpr = this.size.dpr
    const w = Math.max(1, (b.maxX - b.minX) * scale)
    const h = Math.max(1, (b.maxY - b.minY) * scale)
    const key = `${this.scene.version}|${scale}|${dpr}|${w}|${h}`
    let layer = this.layers.get(id)
    if (layer?.key === key) return layer
    if (!layer) {
      const canvas = (this.options.createCanvas ?? defaultCanvas)(Math.round(w * dpr), Math.round(h * dpr))
      const renderer = new Canvas2DRenderer(canvas as unknown as CanvasTarget, { images: this.options.images, fonts: this.options.fonts })
      layer = { canvas, renderer, key: '' }
      this.layers.set(id, layer)
    }
    const iso = isolate(this.scene, id)
    if (!iso) return null
    layer.renderer.resize(w, h, dpr)
    layer.renderer.render({ scene: iso.scene, pageId: iso.pageId, view: multiply(scaling(scale), translation(-b.minX, -b.minY)), background: false })
    layer.key = key
    return layer
  }

  private drawLayer(id: NodeId, box: Box, scale: number, pose: LayerPose, clip: Box, offsetY = 0): void {
    if (pose.opacity <= 0) return
    const layer = this.layer(id, scale)
    if (!layer) return
    const { ctx } = this
    ctx.save()
    ctx.beginPath()
    ctx.rect(clip.x, clip.y, clip.w, clip.h)
    ctx.clip()
    ctx.globalAlpha = pose.opacity
    const b = this.scene.worldBounds(id)
    const w = (b.maxX - b.minX) * scale
    const h = (b.maxY - b.minY) * scale
    ctx.drawImage(layer.canvas as CanvasImageSource, box.x + pose.dx * clip.w, box.y + pose.dy * clip.h - offsetY, w, h)
    ctx.restore()
  }

  private drawOverlay(overlay: OpenOverlay, l: PresentLayout, pose: LayerPose): void {
    const box = overlayBox(l.screen, l.scale, this.frameSize(overlay.frameId), overlay.position)
    if (overlay.background) {
      this.ctx.save()
      this.ctx.globalAlpha = 0.4 * pose.opacity
      this.ctx.fillStyle = '#000000'
      this.ctx.fillRect(l.screen.x, l.screen.y, l.screen.w, l.screen.h)
      this.ctx.restore()
    }
    this.drawLayer(overlay.frameId, box, l.scale, pose, l.screen)
  }

  private drawDevice(l: PresentLayout): void {
    const d = l.device
    if (!d) return
    const { ctx } = this
    const k = d.scale
    ctx.save()
    ctx.fillStyle = d.spec.bar > 0 ? '#e2e8f0' : '#0b0b0c'
    ctx.beginPath()
    ctx.roundRect(d.x, d.y, d.w, d.h, d.spec.radius * k)
    ctx.fill()
    if (d.spec.bar > 0) {
      // Browser window: three dots in the title bar.
      ctx.fillStyle = '#94a3b8'
      for (let i = 0; i < 3; i++) {
        ctx.beginPath()
        ctx.arc(d.x + (16 + i * 16) * k, d.y + (d.spec.bar / 2) * k, 5 * k, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.restore()
  }

  private screenClip(l: PresentLayout): void {
    const r = l.device ? l.device.spec.screenRadius * l.device.scale : 0
    this.ctx.beginPath()
    if (r > 0) this.ctx.roundRect(l.screen.x, l.screen.y, l.screen.w, l.screen.h, r)
    else this.ctx.rect(l.screen.x, l.screen.y, l.screen.w, l.screen.h)
    this.ctx.clip()
  }

  /** Draws everything once. */
  draw(): void {
    if (this.disposed) return
    const { ctx } = this
    const { w, h, dpr } = this.size
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
    ctx.fillStyle = BACKDROP
    ctx.fillRect(0, 0, w, h)
    const view = this.player.view
    const l = this.layout()
    this.drawDevice(l)
    ctx.save()
    this.screenClip(l)
    ctx.fillStyle = '#ffffff'
    if (l.device) ctx.fillRect(l.screen.x, l.screen.y, l.screen.w, l.screen.h)

    const now = this.now()
    let t = 1
    if (this.anim) {
      t = Math.min(1, (now - this.anim.start) / this.anim.duration)
      if (t >= 1) this.anim = null
    }
    const anim = this.anim
    const shown: LayerPose = { dx: 0, dy: 0, opacity: 1 }
    const base = { x: l.screen.x, y: l.screen.y, w: l.screen.w, h: l.screen.h }
    if (anim?.transition.kind === 'screen') {
      const { from, to, transition, reverse } = anim.transition
      const poses = transitionFrame(transition, t, reverse)
      const fromBox = { ...base }
      if (reverse) {
        this.drawLayer(to, base, l.scale, poses.to, l.screen)
        this.drawLayer(from, fromBox, l.scale, poses.from, l.screen)
      } else {
        this.drawLayer(from, fromBox, l.scale, poses.from, l.screen)
        this.drawLayer(to, base, l.scale, poses.to, l.screen)
      }
    } else {
      this.drawLayer(view.frameId, base, l.scale, shown, l.screen, this.scrollY)
    }
    const overlays = view.overlays
    overlays.forEach((o, i) => {
      const last = i === overlays.length - 1
      if (last && anim?.transition.kind === 'overlay-open') this.drawOverlay(o, l, transitionFrame(o.transition, t).to)
      else this.drawOverlay(o, l, shown)
    })
    if (anim?.transition.kind === 'overlay-close') {
      const o = anim.transition.overlay
      this.drawOverlay(o, l, transitionFrame(o.transition, t, true).from)
    }

    if (now < this.hotspotsUntil) this.drawHotspots((this.hotspotsUntil - now) / HOTSPOT_MS)
    ctx.restore()
    if (this.anim || now < this.hotspotsUntil) this.invalidate()
  }

  /** Screen boxes of the hotspots on what is showing. */
  hotspotBoxes(): Box[] {
    const l = this.layout()
    const top = this.player.view.overlays.at(-1)
    const root = top?.frameId ?? this.player.view.frameId
    const origin = top ? overlayBox(l.screen, l.scale, this.frameSize(top.frameId), top.position) : { x: l.screen.x, y: l.screen.y - this.scrollY }
    const rb = this.scene.worldBounds(root)
    return this.player.hotspots().map((id) => {
      const b = this.scene.worldBounds(id)
      return { x: origin.x + (b.minX - rb.minX) * l.scale, y: origin.y + (b.minY - rb.minY) * l.scale, w: (b.maxX - b.minX) * l.scale, h: (b.maxY - b.minY) * l.scale }
    })
  }

  private drawHotspots(strength: number): void {
    const { ctx } = this
    ctx.save()
    ctx.globalAlpha = Math.min(1, strength * 1.5)
    ctx.fillStyle = 'rgba(13, 153, 255, 0.25)'
    ctx.strokeStyle = 'rgba(13, 153, 255, 0.9)'
    ctx.lineWidth = 2
    for (const b of this.hotspotBoxes()) {
      ctx.fillRect(b.x, b.y, b.w, b.h)
      ctx.strokeRect(b.x, b.y, b.w, b.h)
    }
    ctx.restore()
  }

  /** Shows where the hotspots are for a moment. */
  flashHotspots(): void {
    this.hotspotsUntil = this.now() + HOTSPOT_MS
    this.invalidate()
  }

  /** The node under a point of the view, and which screen it is on. */
  hitAt(x: number, y: number): { id: NodeId | null; box: Box | null } {
    const l = this.layout()
    const view = this.player.view
    const top = view.overlays.at(-1)
    const at = (frameId: NodeId, origin: Vec2): NodeId | null => {
      const b = this.scene.worldBounds(frameId)
      const world = { x: b.minX + (x - origin.x) / l.scale, y: b.minY + (y - origin.y) / l.scale }
      return hitTest(this.scene, frameId, world) ?? frameId
    }
    if (top) {
      const box = overlayBox(l.screen, l.scale, this.frameSize(top.frameId), top.position)
      if (boxContains(box, x, y)) return { id: at(top.frameId, box), box }
    }
    if (boxContains(l.screen, x, y)) return { id: at(view.frameId, { x: l.screen.x, y: l.screen.y - this.scrollY }), box: l.screen }
    return { id: null, box: null }
  }

  /** A click at a point of the view. */
  click(x: number, y: number): void {
    if (this.anim) return
    const { id } = this.hitAt(x, y)
    if (!this.player.click(id)) this.flashHotspots()
  }

  /** The pointer moved: start or end hover interactions. */
  move(x: number, y: number): void {
    if (this.player.hovering) {
      const top = this.player.view.overlays.at(-1)
      const inOverlay = top && boxContains(overlayBox(this.layout().screen, this.layout().scale, this.frameSize(top.frameId), top.position), x, y)
      if (this.hoverBox && !boxContains(this.hoverBox, x, y) && !inOverlay) {
        this.hoverBox = null
        this.player.hoverEnd()
      }
      return
    }
    const { id } = this.hitAt(x, y)
    if (!id) return
    const found = this.player.findReaction(id, 'hover')
    if (!found) return
    const box = this.nodeBox(found.nodeId)
    if (this.player.hoverStart(id)) this.hoverBox = box
  }

  /** Screen box of a node on the current screen or top overlay. */
  private nodeBox(id: NodeId): Box | null {
    const l = this.layout()
    const top = this.player.view.overlays.at(-1)
    const screen = this.player.screenOf(id)
    if (!screen) return null
    const origin = top && top.frameId === screen ? overlayBox(l.screen, l.scale, this.frameSize(top.frameId), top.position) : { x: l.screen.x, y: l.screen.y - this.scrollY }
    const rb = this.scene.worldBounds(screen)
    const b = this.scene.worldBounds(id)
    return { x: origin.x + (b.minX - rb.minX) * l.scale, y: origin.y + (b.minY - rb.minY) * l.scale, w: (b.maxX - b.minX) * l.scale, h: (b.maxY - b.minY) * l.scale }
  }

  /** Scrolls a screen taller than the device. */
  scroll(dy: number): void {
    const l = this.layout()
    const max = maxScroll(l.screen, this.frameSize(this.player.view.frameId).h * l.scale)
    const next = Math.min(max, Math.max(0, this.scrollY + dy))
    if (next !== this.scrollY) {
      this.scrollY = next
      this.invalidate()
    }
  }

  dispose(): void {
    this.disposed = true
    this.cleanups.forEach((c) => c())
    for (const l of this.layers.values()) l.renderer.dispose()
    this.layers.clear()
  }
}
