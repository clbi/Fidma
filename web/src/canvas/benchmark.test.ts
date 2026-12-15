/**
 * C-03 benchmark: 5 000 nodes. The budgets are loose so CI machines pass;
 * the printed numbers are the real result. A frame at 60 fps has 16.7 ms.
 */
import { describe, expect, it } from 'vitest'
import { Canvas2DRenderer } from './canvas2d'
import { Scene } from './scene'
import { SpatialIndex } from './spatial'
import { gridDocument, recordingCanvas } from './testing'
import { Viewport } from './viewport'
import type { FidmaNode } from '../doc/schema'

const N = 5000

function time(fn: () => void, runs = 1): number {
  const start = performance.now()
  for (let i = 0; i < runs; i++) fn()
  return (performance.now() - start) / runs
}

describe(`benchmark: ${N} nodes`, () => {
  it('builds, culls, hit tests and updates within budget', () => {
    const { nodes, pageId } = gridDocument(N, { rotate: true, frames: 10 })
    let scene!: Scene
    let index!: SpatialIndex
    const build = time(() => {
      scene = Scene.fromNodes(nodes, [pageId])
      index = new SpatialIndex(scene)
    })

    const viewport = new Viewport()
    viewport.resize(1440, 900, 2)
    viewport.set({ x: 0, y: 0, zoom: 1 })
    let visible = new Set<string>()
    const cull = time(() => {
      viewport.panBy(-3, -2)
      visible = index.cull(viewport.visibleRect, pageId)
    }, 200)

    // Zoomed out: everything is visible.
    viewport.zoomToFit({ minX: -100, minY: -2100, maxX: 20000, maxY: 5000 })
    const cullAll = time(() => {
      visible = index.cull(viewport.visibleRect, pageId)
    }, 50)

    let p = 0
    const hit = time(() => {
      p = (p + 37) % 4000
      index.hitTestPoint({ x: p, y: p / 2 }, pageId, { tolerance: 2 })
    }, 2000)

    const marquee = time(() => index.hitTestRect({ minX: 0, minY: 0, maxX: 2000, maxY: 2000 }, pageId), 20)

    // Drag one node: update the scene, then query the index once (one frame).
    const moving = scene.get('n42')!
    let x = moving.type === 'page' ? 0 : moving.x
    const drag = time(() => {
      x += 1
      scene.apply({ set: [{ ...moving, x } as FidmaNode] })
      index.cull(viewport.visibleRect, pageId)
    }, 500)

    // Move a frame with 500 children: one subtree update.
    const frame = scene.get('frame3')!
    let fx = frame.type === 'page' ? 0 : frame.x
    const dragFrame = time(() => {
      fx += 1
      scene.apply({ set: [{ ...frame, x: fx } as FidmaNode] })
      index.cull(viewport.visibleRect, pageId)
    }, 50)

    const canvas = recordingCanvas()
    const renderer = new Canvas2DRenderer(canvas)
    renderer.resize(1440, 900, 2)
    const render = time(() => {
      canvas.calls.length = 0
      renderer.render({ scene, pageId, view: viewport.matrix, visible })
    }, 10)

    const rows = {
      'build scene + index': build,
      'cull (panned view)': cull,
      'cull (all visible)': cullAll,
      'point hit test': hit,
      'marquee hit test': marquee,
      'drag one node (apply + reindex)': drag,
      'drag frame with 500 children': dragFrame,
      'render walk, all visible (no pixels)': render,
    }
    console.log(Object.entries(rows).map(([k, v]) => `${k.padEnd(40)} ${v.toFixed(3)} ms`).join('\n'))

    expect(index.size).toBe(N + 10)
    expect(cull).toBeLessThan(4)
    expect(hit).toBeLessThan(1)
    expect(drag).toBeLessThan(4)
    expect(dragFrame).toBeLessThan(16)
    expect(render).toBeLessThan(50)
  })
})
