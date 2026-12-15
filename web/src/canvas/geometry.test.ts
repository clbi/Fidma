import { describe, expect, it } from 'vitest'
import { createNode, type SceneNode } from '../doc/schema'
import {
  bezierBounds,
  bezierLength,
  bezierPoint,
  booleanOperation,
  flattenBezier,
  flattenShape,
  nearestOnBezier,
  nodeShape,
  PathBuilder,
  pointInPolygons,
  polygonArea,
  polygonsToVectorNetwork,
  shapeBounds,
  splitBezier,
  type Bezier,
} from './geometry'
import { Scene } from './scene'
import { SpatialIndex } from './spatial'

const curve: Bezier = [
  { x: 0, y: 0 },
  { x: 0, y: 100 },
  { x: 100, y: 100 },
  { x: 100, y: 0 },
]

const square = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
]

const area = (polys: { x: number; y: number }[][]) => polys.reduce((a, p) => a + polygonArea(p), 0)

describe('Béziers', () => {
  it('evaluates, splits and bounds', () => {
    expect(bezierPoint(curve, 0.5)).toEqual({ x: 50, y: 75 })
    const [l, r] = splitBezier(curve, 0.5)
    expect(l[3]).toEqual({ x: 50, y: 75 })
    expect(r[0]).toEqual(l[3])
    expect(bezierBounds(curve)).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 75 })
  })

  it('flattens within the tolerance', () => {
    const pts = flattenBezier(curve, 0.1)
    expect(pts.length).toBeGreaterThan(8)
    for (const p of pts) expect(nearestOnBezier(curve, p).distance).toBeLessThan(0.1)
    expect(flattenBezier([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 5, y: 5 }])).toHaveLength(1)
  })

  it('measures length and the nearest point', () => {
    const line: Bezier = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 30, y: 40 }, { x: 30, y: 40 }]
    expect(bezierLength(line)).toBeCloseTo(50)
    const near = nearestOnBezier(curve, { x: 50, y: 100 })
    expect(near.t).toBeCloseTo(0.5, 3)
    expect(near.distance).toBeCloseTo(25, 3)
  })
})

describe('PathBuilder', () => {
  it('records ellipses as four arcs close to the circle', () => {
    const b = new PathBuilder()
    b.moveTo(100, 50)
    b.ellipse(50, 50, 50, 50, 0, 0, 2 * Math.PI)
    b.closePath()
    const [c] = b.result()
    expect(c.segments).toHaveLength(4)
    expect(c.closed).toBe(true)
    const mid = bezierPoint(c.segments[0], 0.5)
    expect(Math.hypot(mid.x - 50, mid.y - 50)).toBeCloseTo(50, 1)
  })

  it('rounds corners with arcTo like canvas', () => {
    const node = createNode('rectangle', { id: 'r', parentId: 'p', index: 'a0', width: 100, height: 50, cornerRadius: 10 }) as SceneNode
    const shape = nodeShape(node)!
    expect(shapeBounds(shape)).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 50 })
    const polys = flattenShape(shape, 0.005)
    // Area of a rounded rect: w·h − (4 − π)·r².
    expect(Math.abs(area(polys))).toBeCloseTo(5000 - (4 - Math.PI) * 100, 0)
    expect(pointInPolygons(polys, { x: 1, y: 1 }, 'nonzero')).toBe(false)
    expect(pointInPolygons(polys, { x: 50, y: 25 }, 'nonzero')).toBe(true)
  })

  it('gives rings a hole', () => {
    const node = createNode('ellipse', { id: 'e', parentId: 'p', index: 'a0', innerRadius: 0.5 }) as SceneNode
    const polys = flattenShape(nodeShape(node)!, 0.05)
    expect(pointInPolygons(polys, { x: 50, y: 50 }, 'nonzero')).toBe(false)
    expect(pointInPolygons(polys, { x: 90, y: 50 }, 'nonzero')).toBe(true)
  })
})

describe('boolean operations', () => {
  const a = { polygons: [square(0, 0, 10)], fillRule: 'nonzero' as const }
  const b = { polygons: [square(5, 5, 10)], fillRule: 'nonzero' as const }

  it('unions, subtracts, intersects and excludes', () => {
    expect(Math.abs(area(booleanOperation('union', [a, b])))).toBeCloseTo(175)
    expect(Math.abs(area(booleanOperation('subtract', [a, b])))).toBeCloseTo(75)
    expect(Math.abs(area(booleanOperation('intersect', [a, b])))).toBeCloseTo(25)
    const ex = booleanOperation('exclude', [a, b])
    expect(ex.reduce((s, p) => s + Math.abs(polygonArea(p)), 0)).toBeCloseTo(150)
  })

  it('respects each input fill rule', () => {
    // Two overlapping squares in one even-odd shape leave a hole where they overlap.
    const evenodd = { polygons: [square(0, 0, 10), square(5, 5, 10)], fillRule: 'evenodd' as const }
    expect(Math.abs(area(booleanOperation('union', [evenodd])))).toBeCloseTo(150)
    const nonzero = { ...evenodd, fillRule: 'nonzero' as const }
    expect(Math.abs(area(booleanOperation('union', [nonzero])))).toBeCloseTo(175)
  })

  it('turns polygons into a vector network', () => {
    const net = polygonsToVectorNetwork([square(10, 10, 5)], { x: 10, y: 10 })
    expect(net.vertices[0]).toEqual({ x: 0, y: 0 })
    expect(net.segments).toHaveLength(4)
    expect(net.regions[0].loops).toEqual([[0, 1, 2, 3]])
  })
})

describe('exact hit tests for polygons, stars and vectors', () => {
  it('misses the empty corners of a star and hits open vector paths near the line', () => {
    const scene = Scene.fromNodes(
      [
        createNode('page', { id: 'p', parentId: null, index: 'a0' }),
        createNode('star', { id: 's', parentId: 'p', index: 'a0', width: 100, height: 100 }),
        createNode('vector', {
          id: 'v',
          parentId: 'p',
          index: 'a1',
          x: 200,
          width: 100,
          height: 100,
          vectorNetwork: {
            vertices: [{ x: 0, y: 0 }, { x: 100, y: 100 }],
            segments: [{ start: 0, end: 1, tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } }],
            regions: [],
          },
        }),
      ],
      ['p'],
    )
    const index = new SpatialIndex(scene)
    expect(index.hitTestPoint({ x: 50, y: 50 }, 'p')).toBe('s')
    expect(index.hitTestPoint({ x: 5, y: 5 }, 'p')).toBeNull()
    expect(index.hitTestPoint({ x: 250, y: 50.5 }, 'p')).toBe('v')
    expect(index.hitTestPoint({ x: 290, y: 10 }, 'p')).toBeNull()
  })
})
