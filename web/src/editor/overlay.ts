/**
 * Draws the selection overlay on top of the scene (E-03): outlines of
 * hovered and selected nodes, the selection frame with its handles, its size
 * label, and the marquee. Drawn in CSS pixels of the canvas host.
 */
import { applyToPoint, boxCorners, type Rect, type Scene, type Viewport } from '../canvas'
import type { NodeId, Vec2 } from '../doc/schema.ts'
import { HANDLE_SIZE } from './tools/select.ts'
import { frameCorners, handlePoint, selectionFrame, type HandleKind } from './transform.ts'

export const SELECTION_COLOR = '#0d99ff'

export interface OverlayState {
  scene: Scene
  selection: readonly NodeId[]
  hover: NodeId | null
  marquee: Rect | null
  /** Hide handles while a drag is moving the nodes. */
  hideHandles?: boolean
}

export function quad(ctx: CanvasRenderingContext2D, points: readonly Vec2[]) {
  ctx.beginPath()
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  ctx.closePath()
}

export function nodeOutline(scene: Scene, viewport: Viewport, id: NodeId): Vec2[] | null {
  const node = scene.get(id)
  if (!node || node.type === 'page') return null
  return boxCorners(scene.worldMatrix(id), node.width, node.height).map((p) => viewport.worldToScreen(p))
}

const handles: HandleKind[] = ['nw', 'ne', 'se', 'sw']

export function drawSelectionOverlay(ctx: CanvasRenderingContext2D, viewport: Viewport, state: OverlayState): void {
  const { scene } = state
  ctx.save()
  ctx.strokeStyle = SELECTION_COLOR
  ctx.lineWidth = 1

  if (state.hover && !state.selection.includes(state.hover)) {
    const outline = nodeOutline(scene, viewport, state.hover)
    if (outline) {
      ctx.lineWidth = 2
      quad(ctx, outline)
      ctx.stroke()
      ctx.lineWidth = 1
    }
  }

  const frame = selectionFrame(scene, state.selection)
  if (state.selection.length > 1) {
    for (const id of state.selection) {
      const outline = nodeOutline(scene, viewport, id)
      if (!outline) continue
      quad(ctx, outline)
      ctx.stroke()
    }
  }

  if (frame) {
    const corners = frameCorners(frame).map((p) => viewport.worldToScreen(p))
    quad(ctx, corners)
    ctx.stroke()
    if (!state.hideHandles) {
      ctx.fillStyle = '#ffffff'
      for (const h of handles) {
        const p = viewport.worldToScreen(applyToPoint(frame.matrix, handlePoint(h, frame.width, frame.height)))
        const half = HANDLE_SIZE / 2
        ctx.fillRect(p.x - half, p.y - half, HANDLE_SIZE, HANDLE_SIZE)
        ctx.strokeRect(p.x - half, p.y - half, HANDLE_SIZE, HANDLE_SIZE)
      }
    }
    // Size label under the frame.
    const bottom = corners.reduce((a, b) => (b.y > a.y ? b : a))
    const label = `${round(frame.width)} × ${round(frame.height)}`
    ctx.font = '11px system-ui, sans-serif'
    const w = ctx.measureText(label).width + 8
    const cx = (corners[2].x + corners[3].x) / 2
    const x = Math.round(frame.matrix[1] === 0 && frame.matrix[2] === 0 ? cx - w / 2 : bottom.x - w / 2)
    const y = Math.round(bottom.y + 6)
    ctx.fillStyle = SELECTION_COLOR
    ctx.fillRect(x, y, w, 16)
    ctx.fillStyle = '#ffffff'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, x + 4, y + 8)
  }

  if (state.marquee) {
    const a = viewport.worldToScreen({ x: state.marquee.minX, y: state.marquee.minY })
    const b = viewport.worldToScreen({ x: state.marquee.maxX, y: state.marquee.maxY })
    ctx.fillStyle = 'rgba(13, 153, 255, 0.08)'
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y)
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y)
  }
  ctx.restore()
}

function round(n: number): string {
  return String(Math.round(n * 100) / 100)
}
