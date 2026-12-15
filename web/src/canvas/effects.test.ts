import { describe, expect, it } from 'vitest'
import { createNode, solid, type Effect, type FidmaNode } from '../doc/schema'
import { Canvas2DRenderer } from './canvas2d'
import { effectMargin, visibleEffects } from './effects'
import { Scene } from './scene'
import { recordingCanvas } from './testing'

const shadow: Effect = { type: 'drop-shadow', color: { r: 0, g: 0, b: 0, a: 0.5 }, offset: { x: 0, y: 4 }, radius: 8, spread: 0, visible: true }
const inner: Effect = { ...shadow, type: 'inner-shadow' }

function render(nodes: FidmaNode[], zoom = 1) {
  const canvas = recordingCanvas(400, 300)
  const layers: ReturnType<typeof recordingCanvas>[] = []
  const renderer = new Canvas2DRenderer(canvas, {
    layers: (w, h) => {
      const l = recordingCanvas(w, h)
      layers.push(l)
      return l
    },
  })
  renderer.resize(400, 300, 1)
  const scene = Scene.fromNodes([createNode('page', { id: 'p', parentId: null, index: 'a0' }), ...nodes], ['p'])
  renderer.render({ scene, pageId: 'p', view: [zoom, 0, 0, zoom, 0, 0], background: false })
  return { calls: canvas.calls, layers }
}

describe('effects', () => {
  it('measures how far effects reach', () => {
    expect(effectMargin([shadow, { type: 'layer-blur', radius: 20, visible: true }])).toBe(20)
    expect(visibleEffects([{ ...shadow, visible: false }, { type: 'layer-blur', radius: 0, visible: true }])).toEqual([])
  })

  it('draws the node into a layer and composites a scaled drop shadow, then the layer', () => {
    const { calls, layers } = render(
      [createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', x: 50, y: 50, fills: [solid({ r: 1, g: 0, b: 0, a: 1 })], effects: [shadow], opacity: 0.5 })],
      2,
    )
    expect(layers).toHaveLength(1)
    // The fill happened in the layer, not on the main canvas.
    expect(layers[0].calls.some((c) => c.op === 'fill')).toBe(true)
    expect(calls.some((c) => c.op === 'fill')).toBe(false)
    const images = calls.filter((c) => c.op === 'drawImage')
    expect(images).toHaveLength(2)
    expect(images[0].style!.shadowBlur).toBe(16)
    expect(images[0].style!.shadowColor).toBe('rgba(0, 0, 0, 0.5)')
    expect(images[1].style!.globalAlpha).toBe(0.5)
  })

  it('draws inner shadows inside the layer', () => {
    const { layers } = render([createNode('ellipse', { id: 'e', parentId: 'p', index: 'a0', effects: [inner] })])
    // Layer, inverse and shadow canvases.
    expect(layers).toHaveLength(3)
    expect(layers[0].calls.filter((c) => c.op === 'drawImage')).toHaveLength(1)
  })

  it('blurs the layer and the background with filters', () => {
    const { calls } = render([
      createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', effects: [{ type: 'layer-blur', radius: 10, visible: true }, { type: 'background-blur', radius: 6, visible: true }] }),
    ])
    const filters = calls.filter((c) => c.op === 'drawImage').map((c) => c.style!.filter)
    expect(filters).toEqual(['blur(3px)', 'blur(5px)'])
  })

  it('draws without effects when no layer can be made', () => {
    const canvas = recordingCanvas()
    const renderer = new Canvas2DRenderer(canvas, { layers: () => null })
    const scene = Scene.fromNodes(
      [createNode('page', { id: 'p', parentId: null, index: 'a0' }), createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', effects: [shadow] })],
      ['p'],
    )
    renderer.render({ scene, pageId: 'p', view: [1, 0, 0, 1, 0, 0] })
    expect(canvas.calls.some((c) => c.op === 'fill')).toBe(true)
  })
})
