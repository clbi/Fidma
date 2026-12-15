/**
 * Draws prototype connections on the editor canvas while the prototype tab
 * is open (O-03): a curve from each layer with an interaction to the frame
 * it leads to. Connections of the selection are drawn stronger.
 */
import { boxCorners, type Scene, type Viewport } from '../../canvas'
import type { NodeId, SceneNode, Vec2 } from '../../doc/schema.ts'
import { connections } from './edit.ts'

export const CONNECTION_COLOR = '#0d99ff'
const MUTED = 'rgba(13, 153, 255, 0.35)'

function screenBox(scene: Scene, viewport: Viewport, id: NodeId): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const node = scene.get(id)
  if (!node || node.type === 'page') return null
  const pts = boxCorners(scene.worldMatrix(id), node.width, node.height).map((p) => viewport.worldToScreen(p))
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxX: Math.max(...pts.map((p) => p.x)),
    maxY: Math.max(...pts.map((p) => p.y)),
  }
}

/** Start and end of a connection: leave the source on the side facing the target. */
export function connectionPath(from: { minX: number; minY: number; maxX: number; maxY: number }, to: { minX: number; minY: number; maxX: number; maxY: number }): [Vec2, Vec2, Vec2, Vec2] {
  const fy = (from.minY + from.maxY) / 2
  const ty = Math.min(to.maxY - 12, to.minY + 24)
  const right = (to.minX + to.maxX) / 2 >= (from.minX + from.maxX) / 2
  const start = { x: right ? from.maxX : from.minX, y: fy }
  const end = { x: right ? to.minX : to.maxX, y: ty }
  const bend = Math.max(40, Math.abs(end.x - start.x) / 2) * (right ? 1 : -1)
  return [start, { x: start.x + bend, y: start.y }, { x: end.x - bend, y: end.y }, end]
}

export function drawConnections(ctx: CanvasRenderingContext2D, viewport: Viewport, scene: Scene, pageId: NodeId, selection: readonly NodeId[]): void {
  const isScreen = (id: NodeId) => scene.parentOf(id) === pageId && scene.get(id)?.type !== 'page'
  const nodes = scene.paintList(pageId).map((id) => scene.get(id) as SceneNode)
  const selected = new Set(selection)
  const links = connections(nodes, isScreen)
  // Selected links on top.
  links.sort((a, b) => Number(selected.has(a.from)) - Number(selected.has(b.from)))
  ctx.save()
  for (const link of links) {
    const from = screenBox(scene, viewport, link.from)
    const to = screenBox(scene, viewport, link.to)
    if (!from || !to) continue
    const strong = selected.has(link.from)
    const [a, c1, c2, b] = connectionPath(from, to)
    ctx.strokeStyle = strong ? CONNECTION_COLOR : MUTED
    ctx.fillStyle = ctx.strokeStyle
    ctx.lineWidth = strong ? 2 : 1.5
    ctx.setLineDash(link.trigger === 'hover' ? [4, 3] : [])
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, b.x, b.y)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.arc(a.x, a.y, 3.5, 0, Math.PI * 2)
    ctx.fill()
    // Arrow head along the last tangent.
    const angle = Math.atan2(b.y - c2.y, b.x - c2.x)
    const s = 8
    ctx.beginPath()
    ctx.moveTo(b.x, b.y)
    ctx.lineTo(b.x - s * Math.cos(angle - 0.45), b.y - s * Math.sin(angle - 0.45))
    ctx.lineTo(b.x - s * Math.cos(angle + 0.45), b.y - s * Math.sin(angle + 0.45))
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()
}
