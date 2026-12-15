/**
 * Placing images on the canvas (E-07): from a paste, a drop or the file
 * picker. Each image becomes an image node, a rectangle filled with an image
 * paint, at its natural size (large images are scaled down), centered on a
 * point and placed in the frame under it.
 */
import type { ImagePaint, ImageScaleMode, NodeId, Vec2 } from '../doc/schema.ts'
import { containerAt, toParent } from './tools/create.ts'
import type { ToolContext } from './tools/types.ts'

/** An image ready to place: stored under `hash`, with its pixel size. */
export interface ImageAsset {
  hash: string
  width: number
  height: number
  name: string
}

/** Longest side of a placed image; larger images are scaled down. */
export const MAX_IMAGE_SIDE = 4096
/** Gap between images placed together. */
export const IMAGE_GAP = 20

export function imagePaint(hash: string, scaleMode: ImageScaleMode = 'fill'): ImagePaint {
  return { type: 'image', assetHash: hash, scaleMode, opacity: 1, visible: true }
}

/** The size an image is placed at. */
export function placedSize(width: number, height: number, max = MAX_IMAGE_SIDE): { width: number; height: number } {
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  const s = Math.min(1, max / Math.max(w, h))
  return { width: Math.round(w * s), height: Math.round(h * s) }
}

/** A layer name from a file name: without its extension. */
export function imageName(fileName: string): string {
  const base = fileName.replace(/\.[a-z0-9]+$/i, '').trim()
  return base || 'Image'
}

/**
 * Places images in a row centered on a world point, inside the frame under
 * it. Returns the new node ids, left to right.
 */
export function placeImages(ctx: ToolContext, images: readonly ImageAsset[], center: Vec2): NodeId[] {
  if (images.length === 0) return []
  const sizes = images.map((img) => placedSize(img.width, img.height))
  const total = sizes.reduce((sum, s) => sum + s.width, 0) + IMAGE_GAP * (images.length - 1)
  const tallest = Math.max(...sizes.map((s) => s.height))
  const parent = containerAt(ctx, center)
  const ids: NodeId[] = []
  let x = center.x - total / 2
  ctx.file.transact(() => {
    images.forEach((img, i) => {
      const size = sizes[i]
      const world = { x: Math.round(x), y: Math.round(center.y - tallest / 2 + (tallest - size.height) / 2) }
      const local = toParent(ctx, parent, world)
      const node = ctx.file.addNode('image', { parentId: parent }, {
        name: img.name,
        x: local.x,
        y: local.y,
        width: size.width,
        height: size.height,
        fills: [imagePaint(img.hash)],
      })
      ids.push(node.id)
      x += size.width + IMAGE_GAP
    })
  })
  return ids
}
