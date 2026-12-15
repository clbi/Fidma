import { describe, expect, it } from 'vitest'
import { createNode, solid, type FidmaNode, type GradientPaint, type ImagePaint } from '../doc/schema'
import { Canvas2DRenderer } from './canvas2d'
import { IDENTITY } from './math'
import { gradientMatrix, imageRect } from './paint2d'
import { polygonPoints, roundedPolygonPath, vectorFillPath, type PathSink } from './paths'
import { Scene } from './scene'
import { recordingCanvas } from './testing'

const red = { r: 1, g: 0, b: 0, a: 1 }
const blue = { r: 0, g: 0, b: 1, a: 1 }

function render(nodes: FidmaNode[], images?: Map<string, { width: number; height: number }>) {
  const canvas = recordingCanvas()
  const renderer = new Canvas2DRenderer(canvas, {
    images: images && { get: (h) => images.get(h) as unknown as HTMLImageElement | undefined },
  })
  const scene = Scene.fromNodes([createNode('page', { id: 'p', parentId: null, index: 'a0' }), ...nodes], ['p'])
  renderer.render({ scene, pageId: 'p', view: IDENTITY, background: false })
  return canvas.calls
}

function recorder() {
  const ops: Array<[string, ...number[]]> = []
  const sink = new Proxy({} as PathSink, {
    get: (_t, op: string) => (...args: number[]) => ops.push([op, ...args]),
  })
  return { ops, sink }
}

const linear: GradientPaint = {
  type: 'linear-gradient',
  stops: [
    { position: 1, color: blue },
    { position: 0, color: red },
  ],
  transform: [1, 0, 0, 1, 0, 0],
  opacity: 1,
  visible: true,
}

describe('fills', () => {
  it('draws gradients in the unit box, stops in order', () => {
    const calls = render([createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', width: 200, height: 100, fills: [linear] })])
    const grad = calls.find((c) => c.op === 'createLinearGradient')!
    expect(grad.args).toEqual([0, 0.5, 1, 0.5])
    // The fill happens under the unit-box transform.
    const t = calls.filter((c) => c.op === 'transform').at(-1)!
    expect(t.args).toEqual([200, 0, 0, 100, 0, 0])
    const fill = calls.find((c) => c.op === 'fill')!
    expect((fill.style!.fillStyle as { stops: unknown[] }).stops).toEqual([
      [0, 'rgba(255, 0, 0, 1)'],
      [1, 'rgba(0, 0, 255, 1)'],
    ])
  })

  it('skips gradients whose transform collapses', () => {
    expect(gradientMatrix({ ...linear, transform: [0, 0, 0, 0, 0, 0] }, 10, 10)).toBeNull()
  })

  it('draws radial and angular gradients', () => {
    const calls = render([
      createNode('ellipse', { id: 'e', parentId: 'p', index: 'a0', fills: [{ ...linear, type: 'radial-gradient' }, { ...linear, type: 'angular-gradient' }] }),
    ])
    expect(calls.some((c) => c.op === 'createRadialGradient')).toBe(true)
    expect(calls.some((c) => c.op === 'createConicGradient')).toBe(true)
  })

  it('places images by scale mode and skips images not loaded yet', () => {
    const img: ImagePaint = { type: 'image', assetHash: 'h', scaleMode: 'fill', opacity: 1, visible: true }
    expect(imageRect(img, { width: 100, height: 50 }, 100, 100)).toEqual([2, 0, 0, 2, -50, 0])
    expect(imageRect({ ...img, scaleMode: 'fit' }, { width: 100, height: 50 }, 100, 100)).toEqual([1, 0, 0, 1, 0, 25])
    const node = createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', fills: [img] })
    expect(render([node]).some((c) => c.op === 'drawImage')).toBe(false)
    const calls = render([node], new Map([['h', { width: 100, height: 50 }]]))
    expect(calls.some((c) => c.op === 'drawImage')).toBe(true)
    expect(calls.some((c) => c.op === 'clip')).toBe(true)
    const tiled = render([createNode('rectangle', { id: 't', parentId: 'p', index: 'a0', fills: [{ ...img, scaleMode: 'tile', tileScale: 0.5 }] })], new Map([['h', { width: 10, height: 10 }]]))
    expect(tiled.find((c) => c.op === 'createPattern')!.args[1]).toBe('repeat')
  })
})

describe('strokes', () => {
  const stroked = (align: 'inside' | 'center' | 'outside', dashes: number[] = []) =>
    render([
      createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', strokes: [solid(red)], strokeWeight: 4, strokeAlign: align, strokeDashes: dashes, fills: [] }),
    ])

  it('aligns inside by clipping to the shape at double width', () => {
    const calls = stroked('inside')
    const stroke = calls.find((c) => c.op === 'stroke')!
    expect(stroke.style!.lineWidth).toBe(8)
    expect(calls.find((c) => c.op === 'clip')!.args).toEqual(['nonzero'])
  })

  it('aligns outside by clipping the shape out', () => {
    const calls = stroked('outside')
    expect(calls.find((c) => c.op === 'clip')!.args).toEqual(['evenodd'])
    expect(calls.find((c) => c.op === 'stroke')!.style!.lineWidth).toBe(8)
  })

  it('centres without a clip and sets dashes', () => {
    const calls = stroked('center', [4, 2])
    expect(calls.some((c) => c.op === 'clip')).toBe(false)
    expect(calls.find((c) => c.op === 'stroke')!.style!.lineWidth).toBe(4)
    expect(calls.find((c) => c.op === 'setLineDash')!.args).toEqual([[4, 2]])
  })

  it('draws arrow heads on lines', () => {
    const calls = render([
      createNode('line', { id: 'l', parentId: 'p', index: 'a0', width: 100, endCap: 'arrow-equilateral', startCap: 'arrow-lines', strokeWeight: 2 }),
    ])
    // Line, then the open arrow (stroke), then the filled triangle.
    expect(calls.filter((c) => c.op === 'stroke')).toHaveLength(2)
    expect(calls.filter((c) => c.op === 'fill')).toHaveLength(1)
  })
})

describe('shapes', () => {
  it('builds polygons and stars from the top centre', () => {
    const tri = polygonPoints(100, 100, 3)
    expect(tri[0].x).toBeCloseTo(50)
    expect(tri[0].y).toBeCloseTo(0)
    const star = polygonPoints(100, 100, 5, 0.5)
    expect(star).toHaveLength(10)
    expect(Math.hypot(star[1].x - 50, star[1].y - 50)).toBeCloseTo(25)
  })

  it('rounds polygon corners with arcTo', () => {
    const { ops, sink } = recorder()
    roundedPolygonPath(sink, polygonPoints(100, 100, 4), 10)
    expect(ops.filter((o) => o[0] === 'arcTo')).toHaveLength(4)
  })

  it('chains vector region loops whatever the segment direction', () => {
    const { ops, sink } = recorder()
    vectorFillPath(sink, {
      vertices: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
      ],
      segments: [
        { start: 0, end: 1, tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } },
        { start: 2, end: 1, tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } },
        { start: 2, end: 0, tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } },
      ],
      regions: [{ windingRule: 'evenodd', loops: [[0, 1, 2]] }],
    })
    expect(ops).toEqual([['moveTo', 0, 0], ['lineTo', 10, 0], ['lineTo', 10, 10], ['lineTo', 0, 0], ['closePath']])
  })

  it('renders every shape type without errors', () => {
    const types = ['frame', 'rectangle', 'ellipse', 'line', 'polygon', 'star', 'vector', 'image', 'component', 'instance'] as const
    const nodes = types.map((type, i) =>
      createNode(type, { id: type, parentId: 'p', index: `a${i}`, strokes: [solid(red)], fills: [solid(blue)] } as never),
    )
    const calls = render(nodes)
    expect(calls.filter((c) => c.op === 'fill').length).toBeGreaterThanOrEqual(types.length - 2)
  })

  it('clips siblings after a mask', () => {
    const calls = render([
      createNode('ellipse', { id: 'm', parentId: 'p', index: 'a0', isMask: true }),
      createNode('rectangle', { id: 'r', parentId: 'p', index: 'a1' }),
    ])
    const clipAt = calls.findIndex((c) => c.op === 'clip')
    const fillAt = calls.findIndex((c) => c.op === 'fill')
    expect(clipAt).toBeGreaterThan(-1)
    expect(fillAt).toBeGreaterThan(clipAt)
    // The mask itself is not painted.
    expect(calls.filter((c) => c.op === 'fill')).toHaveLength(1)
  })
})
