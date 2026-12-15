/**
 * Export of nodes to PNG, JPG, SVG and PDF (O-01), in the browser.
 *
 * A node is exported on its own: its subtree is copied into a scene of its
 * own (so siblings and parents are left out) and drawn with the Canvas 2D
 * renderer, either on a canvas (PNG, JPG) or into a recording context that
 * the SVG and PDF writers turn into vector files. The node keeps its own
 * rotation; its parents' transforms are not applied.
 */
import { Canvas2DRenderer, type CanvasTarget } from '../../canvas/canvas2d.ts'
import { effectMargin, visibleEffects, type LayerFactory } from '../../canvas/effects.ts'
import type { ImageSource } from '../../canvas/images.ts'
import { translation, unionRects, type Rect } from '../../canvas/math.ts'
import { Scene } from '../../canvas/scene.ts'
import { canvasMeasurer, cssFont, type TextMeasurer } from '../../canvas/text.ts'
import type { ExportFormat, ExportSetting, FidmaNode, NodeId, Paint, PageNode, SceneNode } from '../../doc/schema.ts'
import { createNode } from '../../doc/schema.ts'
import { writePdf, type PdfHelpers } from './pdf.ts'
import { RecordingContext, type RecordedImage } from './recorder.ts'
import { writeSvg, type ImageToDataUrl } from './svg.ts'

export const EXPORT_FORMATS: readonly ExportFormat[] = ['png', 'jpg', 'svg', 'pdf']
export const EXPORT_SCALES: readonly number[] = [0.5, 0.75, 1, 1.5, 2, 3, 4]

/** What a node exports when it has no export settings of its own. */
export const DEFAULT_EXPORT: ExportSetting = { format: 'png', scale: 1, suffix: '' }

/** Largest raster side in pixels; browsers refuse bigger canvases. */
export const MAX_RASTER_SIDE = 16384

const MIME: Record<ExportFormat, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
}

export interface ExportedFile {
  name: string
  blob: Blob
}

/** A canvas that can also become a file. */
export type ExportCanvas = CanvasTarget & { toBlob?: HTMLCanvasElement['toBlob']; convertToBlob?: OffscreenCanvas['convertToBlob'] }

/** Browser services export needs; tests replace them. */
export interface ExportEnv {
  /** Decoded images by asset hash. */
  images?: ImageSource
  createCanvas: (width: number, height: number) => ExportCanvas
  measurer: () => TextMeasurer
  /** Waits until the fonts of the given CSS font strings are loaded. */
  loadFonts: (fonts: readonly string[]) => Promise<void>
  imageToDataUrl: ImageToDataUrl
  pdf: PdfHelpers
}

// ---------------------------------------------------------------------------
// The scene to export
// ---------------------------------------------------------------------------

const EXPORT_PAGE = '__export-page'

export interface IsolatedNode {
  scene: Scene
  pageId: NodeId
  root: SceneNode
  /** Every node of the subtree, root first. */
  nodes: SceneNode[]
}

/** Copies a node and its descendants into a scene of their own. */
export function isolate(source: Scene, id: NodeId): IsolatedNode | null {
  const node = source.get(id)
  if (!node || node.type === 'page') return null
  const page = createNode('page', { id: EXPORT_PAGE, parentId: null, index: 'a0' }) as PageNode
  const root = { ...node, parentId: EXPORT_PAGE, index: 'a0', visible: true } as SceneNode
  const nodes: SceneNode[] = [root]
  const walk = (parent: NodeId) => {
    for (const child of source.childrenOf(parent)) {
      const n = source.get(child)
      if (!n || n.type === 'page') continue
      nodes.push(n)
      walk(child)
    }
  }
  walk(id)
  const scene = Scene.fromNodes([page, ...nodes] as FidmaNode[], [EXPORT_PAGE])
  return { scene, pageId: EXPORT_PAGE, root, nodes }
}

function strokeReach(node: SceneNode): number {
  if (!('strokes' in node) || node.strokeWeight <= 0 || !node.strokes.some((p) => p.visible && p.opacity > 0)) return 0
  const w = node.strokeWeight
  if (node.type === 'line' && (['arrow-lines', 'arrow-equilateral'] as string[]).some((c) => c === node.startCap || c === node.endCap)) {
    return Math.max(6, w * 3) * 0.7 + w
  }
  const square = node.strokeCap === 'square' || (node.type === 'line' && (node.startCap === 'square' || node.endCap === 'square'))
  const reach = node.strokeAlign === 'inside' && node.type !== 'line' ? 0 : node.strokeAlign === 'outside' ? w : w / 2
  return square ? reach * Math.SQRT2 : reach + (node.strokeJoin === 'miter' ? w : 0)
}

/** Area the export covers, in the isolated scene's coordinates. */
export function exportBounds(iso: IsolatedNode, withEffects: boolean): Rect {
  const rects: Rect[] = []
  const visit = (id: NodeId) => {
    const node = iso.scene.get(id) as SceneNode | undefined
    if (!node || !node.visible) return
    const b = iso.scene.worldBounds(id)
    let reach = strokeReach(node)
    if (withEffects) reach += effectMargin(visibleEffects(node.effects))
    rects.push({ minX: b.minX - reach, minY: b.minY - reach, maxX: b.maxX + reach, maxY: b.maxY + reach })
    if ('clipsContent' in node && node.clipsContent) return
    for (const child of iso.scene.childrenOf(id)) visit(child)
  }
  visit(iso.root.id)
  const r = unionRects(rects) ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 }
  // Snap to whole units so a 100 × 100 frame exports as exactly 100 × 100.
  const snap = (v: number) => Math.round(v * 1000) / 1000
  const out = { minX: Math.floor(snap(r.minX)), minY: Math.floor(snap(r.minY)), maxX: Math.ceil(snap(r.maxX)), maxY: Math.ceil(snap(r.maxY)) }
  if (out.maxX <= out.minX) out.maxX = out.minX + 1
  if (out.maxY <= out.minY) out.maxY = out.minY + 1
  return out
}

function paintsOf(node: SceneNode): Paint[] {
  const out: Paint[] = []
  if ('fills' in node) out.push(...node.fills)
  if ('strokes' in node) out.push(...node.strokes)
  if (node.type === 'text') {
    if (node.style.fills) out.push(...node.style.fills)
    for (const run of node.runs) if (run.style.fills) out.push(...run.style.fills)
  }
  return out
}

/** Asset hashes of the images a subtree paints. */
export function imageHashes(nodes: readonly SceneNode[]): string[] {
  const set = new Set<string>()
  for (const node of nodes) for (const p of paintsOf(node)) if (p.type === 'image' && p.visible) set.add(p.assetHash)
  return [...set]
}

/** CSS font strings used by the text in a subtree. */
export function fontsOf(nodes: readonly SceneNode[]): string[] {
  const set = new Set<string>()
  for (const node of nodes) {
    if (node.type !== 'text') continue
    set.add(cssFont(node.style))
    for (const run of node.runs) set.add(cssFont({ ...node.style, ...run.style }))
  }
  return [...set]
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const s = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim()
  return s.length > 0 ? s : 'Untitled'
}

/** File name of one export: layer name, suffix (or @2x for scaled rasters), extension. */
export function exportFileName(nodeName: string, setting: ExportSetting): string {
  const raster = setting.format === 'png' || setting.format === 'jpg'
  const suffix = setting.suffix || (raster && setting.scale !== 1 ? `@${setting.scale}x` : '')
  return `${cleanName(nodeName)}${suffix}.${setting.format}`
}

/** Makes names unique by adding " 2", " 3" before the extension. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const key = name.toLowerCase()
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    if (n === 1) return name
    const dot = name.lastIndexOf('.')
    return dot > 0 ? `${name.slice(0, dot)} ${n}${name.slice(dot)}` : `${name} ${n}`
  })
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function canvasToBlob(canvas: ExportCanvas, type: string, quality?: number): Promise<Blob> {
  if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality })
  return new Promise((resolve, reject) => {
    if (!canvas.toBlob) return reject(new Error('This canvas cannot be saved'))
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The image could not be encoded'))), type, quality)
  })
}

async function rasterExport(iso: IsolatedNode, setting: ExportSetting, env: ExportEnv): Promise<Blob> {
  const b = exportBounds(iso, true)
  const scale = Math.min(4, Math.max(0.01, setting.scale))
  const w = b.maxX - b.minX
  const h = b.maxY - b.minY
  const pw = Math.max(1, Math.round(w * scale))
  const ph = Math.max(1, Math.round(h * scale))
  if (pw > MAX_RASTER_SIDE || ph > MAX_RASTER_SIDE) {
    throw new Error(`Too large to export at ${setting.scale}x (${pw} × ${ph} px); try a smaller scale`)
  }
  const canvas = env.createCanvas(pw, ph)
  const renderer = new Canvas2DRenderer(canvas, { images: env.images, measurer: env.measurer() })
  renderer.resize(pw / scale, ph / scale, scale)
  renderer.render({ scene: iso.scene, pageId: iso.pageId, view: translation(-b.minX, -b.minY), background: false })
  const ctx = canvas.getContext('2d')
  if (setting.format === 'jpg' && ctx) {
    // JPG has no transparency: put white behind what was drawn.
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, pw, ph)
    ctx.globalCompositeOperation = 'source-over'
  }
  renderer.dispose()
  return canvasToBlob(canvas, MIME[setting.format], setting.format === 'jpg' ? 0.92 : undefined)
}

/** Draws the node into a recording context and returns the display list. */
export function recordNode(iso: IsolatedNode, env: Pick<ExportEnv, 'images' | 'measurer'>) {
  const b = exportBounds(iso, false)
  const w = b.maxX - b.minX
  const h = b.maxY - b.minY
  const measurer = env.measurer()
  const rec = new RecordingContext(w, h, { measureText: (text, font) => measurer.width(text, font) })
  const target: CanvasTarget = { width: w, height: h, getContext: () => rec.asContext() }
  // No layers: effects are left out of vector output.
  const noLayers: LayerFactory = () => null
  const renderer = new Canvas2DRenderer(target, { images: env.images, measurer, layers: noLayers })
  renderer.resize(w, h, 1)
  renderer.render({ scene: iso.scene, pageId: iso.pageId, view: translation(-b.minX, -b.minY), background: false })
  renderer.dispose()
  return rec.list()
}

/** Exports one node with one setting. */
export async function exportNode(source: Scene, id: NodeId, setting: ExportSetting, env: ExportEnv): Promise<ExportedFile> {
  const iso = isolate(source, id)
  if (!iso) throw new Error('Nothing to export')
  await env.loadFonts(fontsOf(iso.nodes))
  const name = exportFileName(iso.root.name, setting)
  switch (setting.format) {
    case 'png':
    case 'jpg':
      return { name, blob: await rasterExport(iso, setting, env) }
    case 'svg': {
      const svg = await writeSvg(recordNode(iso, env), env.imageToDataUrl)
      return { name, blob: new Blob([svg], { type: MIME.svg }) }
    }
    case 'pdf': {
      const pdf = await writePdf(recordNode(iso, env), env.pdf)
      return { name, blob: new Blob([pdf as BlobPart], { type: MIME.pdf }) }
    }
  }
}

/** The settings a node exports with: its own, or the default PNG. */
export function settingsFor(node: FidmaNode | undefined): ExportSetting[] {
  if (!node || node.type === 'page') return []
  return node.exportSettings.length > 0 ? node.exportSettings : [DEFAULT_EXPORT]
}

/** The next setting to add: the next bigger scale of the last one, as Figma does. */
export function nextSetting(list: readonly ExportSetting[]): ExportSetting {
  const last = list.at(-1)
  if (!last) return { format: 'png', scale: 1, suffix: '' }
  const scale = EXPORT_SCALES.find((s) => s > last.scale && s === Math.round(s)) ?? last.scale
  return { format: last.format, scale, suffix: '' }
}

/** Exports every setting of every node; names are made unique. */
export async function exportNodes(source: Scene, ids: readonly NodeId[], env: ExportEnv): Promise<ExportedFile[]> {
  const files: ExportedFile[] = []
  for (const id of ids) {
    for (const setting of settingsFor(source.get(id))) files.push(await exportNode(source, id, setting, env))
  }
  const names = uniqueNames(files.map((f) => f.name))
  return files.map((f, i) => ({ ...f, name: names[i] }))
}

// ---------------------------------------------------------------------------
// Browser services
// ---------------------------------------------------------------------------

function newCanvas(width: number, height: number): ExportCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height) as unknown as ExportCanvas
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c as unknown as ExportCanvas
}

function draw(image: RecordedImage): { canvas: ExportCanvas; ctx: CanvasRenderingContext2D } {
  const canvas = newCanvas(Math.max(1, Math.round(image.width)), Math.max(1, Math.round(image.height)))
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D | null
  if (!ctx) throw new Error('Canvas 2D is not available')
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return { canvas, ctx }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${blob.type};base64,${btoa(bin)}`
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Loads images by asset hash, for an export. Images that fail are left out. */
export async function loadImages(hashes: readonly string[], url: (hash: string) => string | null | Promise<string | null>): Promise<ImageSource> {
  const map = new Map<string, HTMLImageElement>()
  await Promise.all(
    hashes.map(async (hash) => {
      try {
        const src = await url(hash)
        if (!src) return
        const img = new Image()
        if (!src.startsWith('blob:') && !src.startsWith('data:')) img.crossOrigin = 'use-credentials'
        img.src = src
        await img.decode()
        map.set(hash, img)
      } catch {
        // A missing image exports as an empty fill, as on the canvas.
      }
    }),
  )
  return { get: (hash) => map.get(hash) }
}

/** Export services backed by the browser's canvas, fonts and compression. */
export function browserExportEnv(images?: ImageSource): ExportEnv {
  return {
    images,
    createCanvas: newCanvas,
    measurer: () => canvasMeasurer(),
    loadFonts: async (fonts) => {
      const set = globalThis.document?.fonts
      if (!set) return
      await Promise.all(fonts.map((f) => set.load(f).catch(() => [])))
    },
    imageToDataUrl: async (image) => {
      const { canvas } = draw(image)
      return blobToDataUrl(await canvasToBlob(canvas, 'image/png'))
    },
    pdf: {
      pixels: async (image) => {
        const { canvas, ctx } = draw(image)
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
        return { width: data.width, height: data.height, rgba: data.data }
      },
      rasterizeText: async (op) => {
        const m = op.matrix
        const deviceScale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
        const s = Math.min(8, Math.max(2, deviceScale * 4))
        const probe = newCanvas(1, 1).getContext('2d') as unknown as CanvasRenderingContext2D | null
        if (!probe) return null
        probe.font = op.font
        const metrics = probe.measureText(op.text)
        const ascent = metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent || 10
        const descent = metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent || 3
        const pad = 2
        const x = -pad
        const y = -ascent - pad
        const width = op.width + 2 * pad + Math.abs(metrics.actualBoundingBoxRight - metrics.width || 0)
        const height = ascent + descent + 2 * pad
        const canvas = newCanvas(Math.ceil(width * s), Math.ceil(height * s))
        const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D | null
        if (!ctx) return null
        ctx.setTransform(s, 0, 0, s, -x * s, -y * s)
        ctx.font = op.font
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${op.letterSpacing}px`
        const st = op.style
        const color = st.kind === 'color' ? st.color : 'stops' in st ? st.stops[Math.floor(st.stops.length / 2)].color : { r: 0, g: 0, b: 0, a: 1 }
        ctx.fillStyle = `rgba(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)}, ${color.a})`
        ctx.fillText(op.text, 0, 0)
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
        return { pixels: { width: data.width, height: data.height, rgba: data.data }, x, y, width: canvas.width / s, height: canvas.height / s }
      },
      deflate: typeof CompressionStream !== 'undefined' ? deflate : undefined,
    },
  }
}
