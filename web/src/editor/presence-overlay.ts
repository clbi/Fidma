/**
 * Draws other people on the canvas overlay (K-01): outlines of what they
 * have selected and their pointers with name tags, in their colours. Only
 * people on the page shown are drawn.
 */
import type { Scene, Viewport } from '../canvas'
import type { NodeId } from '../doc/schema.ts'
import { nodeOutline, quad } from './overlay.ts'
import type { Person } from './presence.ts'

/** The pointer arrow, tip at 0,0, in CSS pixels. */
const ARROW: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0, 16],
  [4.5, 12],
  [7.5, 18.5],
  [10, 17.4],
  [7, 11],
  [12.5, 11],
]

export function drawPresence(
  ctx: CanvasRenderingContext2D,
  viewport: Viewport,
  scene: Scene,
  pageId: NodeId,
  people: readonly Person[],
): void {
  ctx.save()
  for (const person of people) {
    if (person.page !== pageId) continue
    ctx.strokeStyle = person.color
    ctx.lineWidth = 1.5
    for (const id of person.selection) {
      const outline = nodeOutline(scene, viewport, id)
      if (!outline) continue
      quad(ctx, outline)
      ctx.stroke()
    }
  }
  ctx.font = '600 11px system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  for (const person of people) {
    if (person.page !== pageId || !person.cursor) continue
    const p = viewport.worldToScreen(person.cursor)
    if (p.x < -20 || p.y < -20 || p.x > viewport.width + 20 || p.y > viewport.height + 20) continue
    const x = Math.round(p.x)
    const y = Math.round(p.y)
    ctx.beginPath()
    ctx.moveTo(x + ARROW[0][0], y + ARROW[0][1])
    for (const [ax, ay] of ARROW.slice(1)) ctx.lineTo(x + ax, y + ay)
    ctx.closePath()
    ctx.fillStyle = person.color
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 1.25
    ctx.stroke()
    const label = person.name.length > 24 ? `${person.name.slice(0, 23)}…` : person.name
    const w = Math.ceil(ctx.measureText(label).width) + 10
    ctx.fillStyle = person.color
    ctx.beginPath()
    ctx.roundRect(x + 10, y + 18, w, 18, 4)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.fillText(label, x + 15, y + 27)
  }
  ctx.restore()
}
