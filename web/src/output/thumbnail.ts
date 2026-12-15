/**
 * File thumbnails (O-02): a small PNG of the file's first frame (or of the
 * first page when it has no frames), drawn in the browser and stored on the
 * server for the file browser.
 *
 * Only the person editing uploads: the uploader waits for local edits to
 * settle, then renders and sends one thumbnail. Remote changes and loading
 * never trigger an upload, so twenty people in a file do not send twenty.
 */
import { Canvas2DRenderer } from '../canvas/canvas2d.ts'
import type { ImageSource } from '../canvas/images.ts'
import { multiply, scaling, translation, unionRects, type Rect } from '../canvas/math.ts'
import type { Scene } from '../canvas/scene.ts'
import { CSRF_HEADER } from '../api/client.ts'
import type { FileDoc } from '../doc/file.ts'
import type { NodeId, SceneNode } from '../doc/schema.ts'
import { browserExportEnv, exportBounds, fontsOf, imageHashes, isolate, loadImages, type ExportEnv } from './export/export.ts'
import { sceneOf, type ImageUrls } from './export/run.ts'

/** Largest thumbnail, in pixels; the file browser shows cards about half this size. */
export const THUMBNAIL_WIDTH = 640
export const THUMBNAIL_HEIGHT = 400

export interface ThumbnailTarget {
  pageId: NodeId
  /** The frame shown, or null for the whole page. */
  nodeId: NodeId | null
  /** Area to show, in page coordinates. */
  bounds: Rect
}

/** What the thumbnail shows: the first top-level frame of the first page, else everything on it. */
export function thumbnailTarget(scene: Scene): ThumbnailTarget | null {
  const pageId = scene.pages[0]
  if (!pageId) return null
  const top = scene.childrenOf(pageId).filter((id) => scene.get(id)?.visible)
  const frame = top.find((id) => {
    const t = scene.get(id)?.type
    return t === 'frame' || t === 'component' || t === 'component-set'
  })
  if (frame) {
    const iso = isolate(scene, frame)
    if (iso) return { pageId, nodeId: frame, bounds: exportBounds(iso, true) }
  }
  const rects: Rect[] = []
  for (const id of top) {
    const iso = isolate(scene, id)
    if (iso) rects.push(exportBounds(iso, true))
  }
  const bounds = unionRects(rects)
  return bounds ? { pageId, nodeId: null, bounds } : null
}

/** Scale that fits the bounds into the thumbnail, never above 2x. */
export function thumbnailScale(bounds: Rect, maxWidth = THUMBNAIL_WIDTH, maxHeight = THUMBNAIL_HEIGHT): number {
  const w = Math.max(1, bounds.maxX - bounds.minX)
  const h = Math.max(1, bounds.maxY - bounds.minY)
  return Math.min(2, maxWidth / w, maxHeight / h)
}

function subtree(scene: Scene, id: NodeId): SceneNode[] {
  const out: SceneNode[] = []
  const walk = (n: NodeId) => {
    const node = scene.get(n)
    if (node && node.type !== 'page') out.push(node)
    for (const c of scene.childrenOf(n)) walk(c)
  }
  walk(id)
  return out
}

/**
 * Draws the thumbnail as a PNG. A frame is drawn on its own; the page is
 * drawn with its background. Null when the file has nothing to show.
 */
export async function renderThumbnail(scene: Scene, env: Pick<ExportEnv, 'createCanvas' | 'measurer' | 'loadFonts' | 'images'>, maxWidth = THUMBNAIL_WIDTH, maxHeight = THUMBNAIL_HEIGHT): Promise<Blob | null> {
  const target = thumbnailTarget(scene)
  if (!target) return null
  const { bounds } = target
  const scale = thumbnailScale(bounds, maxWidth, maxHeight)
  const pw = Math.max(1, Math.round((bounds.maxX - bounds.minX) * scale))
  const ph = Math.max(1, Math.round((bounds.maxY - bounds.minY) * scale))
  await env.loadFonts(fontsOf(subtree(scene, target.nodeId ?? target.pageId)))
  const iso = target.nodeId ? isolate(scene, target.nodeId) : null
  const canvas = env.createCanvas(pw, ph)
  const renderer = new Canvas2DRenderer(canvas, { images: env.images, measurer: env.measurer() })
  renderer.resize(pw, ph, 1)
  renderer.render({
    scene: iso?.scene ?? scene,
    pageId: iso?.pageId ?? target.pageId,
    view: multiply(scaling(scale), translation(-bounds.minX, -bounds.minY)),
    background: !iso,
  })
  renderer.dispose()
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: 'image/png' })
  return new Promise((resolve) => (canvas.toBlob ? canvas.toBlob((b) => resolve(b), 'image/png') : resolve(null)))
}

/** Sends a thumbnail to the server. */
export async function uploadThumbnail(fileId: string, png: Blob, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  const res = await fetchFn(`/api/v1/files/${encodeURIComponent(fileId)}/thumbnail`, {
    method: 'PUT',
    body: png,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'image/png', [CSRF_HEADER]: '1' },
  })
  if (!res.ok) throw new Error(`thumbnail upload failed with status ${res.status}`)
}

/** The server takes thumbnails up to this size. */
export const MAX_THUMBNAIL_BYTES = 512 * 1024

export interface ThumbnailUploaderOptions {
  /** Quiet time after the last local edit before a thumbnail is made. */
  delayMs?: number
  /** Renders a thumbnail at most this size. */
  render?: (file: FileDoc, maxWidth: number, maxHeight: number) => Promise<Blob | null>
  upload?: (png: Blob) => Promise<void>
  onError?: (err: unknown) => void
}

/**
 * Makes and uploads a thumbnail after local edits settle, and once more when
 * stopped if edits are still waiting.
 */
export class ThumbnailUploader {
  private timer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private running: Promise<void> | null = null
  private readonly unsubscribe: () => void
  private readonly delay: number
  private readonly render: NonNullable<ThumbnailUploaderOptions['render']>
  private readonly upload: NonNullable<ThumbnailUploaderOptions['upload']>
  private readonly onError: (err: unknown) => void
  private readonly file: FileDoc

  constructor(file: FileDoc, fileId: string, options: ThumbnailUploaderOptions & { images?: ImageUrls } = {}) {
    this.file = file
    this.delay = options.delayMs ?? 4000
    this.render = options.render ?? ((f, w, h) => renderFileThumbnail(f, options.images, w, h))
    this.upload = options.upload ?? ((png) => uploadThumbnail(fileId, png))
    this.onError = options.onError ?? (() => {})
    this.unsubscribe = file.onChange((change) => {
      if (!change.local) return
      this.dirty = true
      this.schedule()
    })
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, this.delay)
  }

  /** Makes and uploads the thumbnail now, if there were edits since the last one. */
  async flush(): Promise<void> {
    if (this.running) await this.running
    if (!this.dirty) return
    this.dirty = false
    this.running = this.make().catch((err) => this.onError(err))
    await this.running
    this.running = null
  }

  private async make(): Promise<void> {
    let png = await this.render(this.file, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT)
    if (png && png.size > MAX_THUMBNAIL_BYTES) png = await this.render(this.file, THUMBNAIL_WIDTH / 2, THUMBNAIL_HEIGHT / 2)
    if (!png || png.size > MAX_THUMBNAIL_BYTES) return
    await this.upload(png)
  }

  /** Stops listening; a pending thumbnail is made right away. */
  stop(): Promise<void> {
    this.unsubscribe()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    return this.flush()
  }
}

/** Renders a file's thumbnail with the browser's canvas, loading the images it shows. */
export async function renderFileThumbnail(file: FileDoc, images: ImageUrls | undefined, maxWidth: number, maxHeight: number): Promise<Blob | null> {
  const scene = sceneOf(file)
  const target = thumbnailTarget(scene)
  if (!target) return null
  const hashes = imageHashes(subtree(scene, target.nodeId ?? target.pageId))
  let source: ImageSource | undefined
  if (images && hashes.length > 0) source = await loadImages(hashes, (h) => images.url(h))
  return renderThumbnail(scene, browserExportEnv(source), maxWidth, maxHeight)
}
