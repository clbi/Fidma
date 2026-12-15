import { describe, expect, it } from 'vitest'
import { createNode, solid, type FidmaNode } from '../doc/schema'
import { Canvas2DRenderer, clampRadii, colorToCss } from './canvas2d'
import { IDENTITY } from './math'
import { Scene } from './scene'
import { recordingCanvas } from './testing'

const red = { r: 1, g: 0, b: 0, a: 1 }

function scene(extra: FidmaNode[] = []): Scene {
  return Scene.fromNodes(
    [
      createNode('page', { id: 'p', parentId: null, index: 'a0' }),
      createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', x: 10, y: 10, width: 20, height: 20, fills: [solid(red)] }),
      createNode('ellipse', { id: 'e', parentId: 'p', index: 'a1', x: 50, y: 10, width: 20, height: 10, strokes: [solid(red)], strokeWeight: 2 }),
      ...extra,
    ],
    ['p'],
  )
}

describe('Canvas2DRenderer', () => {
  it('sizes the backing store by the device pixel ratio', () => {
    const canvas = recordingCanvas()
    const r = new Canvas2DRenderer(canvas)
    r.resize(200, 100, 2)
    expect([canvas.width, canvas.height]).toEqual([400, 200])
  })

  it('draws the background, rectangles and ellipses in paint order', () => {
    const canvas = recordingCanvas()
    const r = new Canvas2DRenderer(canvas)
    r.resize(100, 100, 2)
    const stats = r.render({ scene: scene(), pageId: 'p', view: IDENTITY })
    expect(stats.drawn).toBe(2)
    const ops = canvas.calls.map((c) => c.op)
    expect(ops).toContain('fillRect')
    expect(canvas.calls.find((c) => c.op === 'setTransform' && (c.args[0] as number) === 2)).toBeTruthy()
    const shapes = canvas.calls.filter((c) => c.op === 'rect' || c.op === 'ellipse').map((c) => c.op)
    expect([...new Set(shapes)]).toEqual(['rect', 'ellipse'])
    const fill = canvas.calls.find((c) => c.op === 'fill')!
    expect(fill.style!.fillStyle).toBe('rgba(255, 0, 0, 1)')
    const stroke = canvas.calls.find((c) => c.op === 'stroke')!
    // Default alignment is inside: double width, clipped to the shape.
    expect(stroke.style!.lineWidth).toBe(4)
  })

  it('skips hidden nodes and culled nodes, and clips frames', () => {
    const canvas = recordingCanvas()
    const r = new Canvas2DRenderer(canvas)
    const s = scene([
      createNode('frame', { id: 'f', parentId: 'p', index: 'a2', width: 50, height: 50, opacity: 0.5 }),
      createNode('rectangle', { id: 'inner', parentId: 'f', index: 'a0', visible: false }),
      createNode('rectangle', { id: 'inner2', parentId: 'f', index: 'a1' }),
    ])
    const all = r.render({ scene: s, pageId: 'p', view: IDENTITY })
    expect(all.drawn).toBe(4)
    expect(canvas.calls.some((c) => c.op === 'clip')).toBe(true)
    const innerFill = canvas.calls.filter((c) => c.op === 'fill').at(-1)!
    expect(innerFill.style!.globalAlpha).toBe(0.5)

    const culled = r.render({ scene: s, pageId: 'p', view: IDENTITY, visible: new Set(['r', 'inner2']) })
    // 'f' is out of view and clips, so its child is skipped too.
    expect(culled.drawn).toBe(1)
    expect(culled.culled).toBe(2)
  })

  it('paints children of an unclipped container that is out of view', () => {
    const canvas = recordingCanvas()
    const r = new Canvas2DRenderer(canvas)
    const s = scene([
      createNode('group', { id: 'g', parentId: 'p', index: 'a2' }),
      createNode('rectangle', { id: 'gr', parentId: 'g', index: 'a0' }),
    ])
    const stats = r.render({ scene: s, pageId: 'p', view: IDENTITY, visible: new Set(['gr']) })
    expect(stats.drawn).toBe(1)
  })

  it('draws rounded corners', () => {
    const canvas = recordingCanvas()
    const r = new Canvas2DRenderer(canvas)
    const s = scene([createNode('rectangle', { id: 'rr', parentId: 'p', index: 'a2', cornerRadius: 8 })])
    r.render({ scene: s, pageId: 'p', view: IDENTITY })
    expect(canvas.calls.filter((c) => c.op === 'arcTo')).toHaveLength(4)
  })
})

describe('helpers', () => {
  it('formats colours', () => {
    expect(colorToCss({ r: 0, g: 0.5, b: 1, a: 0.5 }, 0.5)).toBe('rgba(0, 128, 255, 0.25)')
  })

  it('clamps radii that do not fit', () => {
    expect(clampRadii(100, 40, 20)).toEqual([10, 10, 10, 10])
    expect(clampRadii([5, 0, 0, 5], 40, 20)).toEqual([5, 0, 0, 5])
  })
})
