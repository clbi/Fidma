/**
 * Draws the layout grids of frames on the overlay (S-05): columns, rows and
 * square grids, in the frame's coordinates.
 */
import { multiply, type Scene, type Viewport } from '../canvas'
import type { LayoutGrid, NodeId } from '../doc/schema.ts'
import { cssColor } from './properties.ts'

/** The bands (start, size) of a column or row grid along one axis of `length`. */
export function gridBands(grid: LayoutGrid, length: number): Array<[number, number]> {
  const count = Math.max(1, Math.round(grid.count))
  const gutter = grid.gutterSize
  let size = grid.sectionSize
  let start: number
  if (grid.alignment === 'stretch') {
    size = Math.max(0, (length - 2 * grid.offset - gutter * (count - 1)) / count)
    start = grid.offset
  } else {
    const total = count * size + (count - 1) * gutter
    start = grid.alignment === 'min' ? grid.offset : grid.alignment === 'max' ? length - grid.offset - total : (length - total) / 2 + grid.offset
  }
  return Array.from({ length: count }, (_, i) => [start + i * (size + gutter), size] as [number, number])
}

export function drawLayoutGrids(ctx: CanvasRenderingContext2D, viewport: Viewport, scene: Scene, pageId: NodeId): void {
  for (const id of scene.paintList(pageId)) {
    const node = scene.get(id)
    if (!node || node.type === 'page' || !('layoutGrids' in node) || node.layoutGrids.length === 0 || !scene.isVisible(id)) continue
    const [a, b, c, d, e, f] = multiply(viewport.matrix, scene.worldMatrix(id))
    ctx.save()
    ctx.setTransform(ctx.getTransform().multiply(new DOMMatrix([a, b, c, d, e, f])))
    ctx.beginPath()
    ctx.rect(0, 0, node.width, node.height)
    ctx.clip()
    for (const grid of node.layoutGrids) {
      if (!grid.visible) continue
      ctx.fillStyle = cssColor(grid.color)
      if (grid.pattern === 'columns') {
        for (const [x, w] of gridBands(grid, node.width)) ctx.fillRect(x, 0, w, node.height)
      } else if (grid.pattern === 'rows') {
        for (const [y, h] of gridBands(grid, node.height)) ctx.fillRect(0, y, node.width, h)
      } else if (grid.sectionSize > 0 && grid.sectionSize * viewport.zoom >= 4) {
        const step = grid.sectionSize
        const line = 1 / viewport.zoom
        for (let x = step; x < node.width; x += step) ctx.fillRect(x, 0, line, node.height)
        for (let y = step; y < node.height; y += step) ctx.fillRect(0, y, node.width, line)
      }
    }
    ctx.restore()
  }
}
