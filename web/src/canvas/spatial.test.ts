import { describe, expect, it } from 'vitest'
import { createNode, solid, type FidmaNode } from '../doc/schema'
import { Scene } from './scene'
import { pointInEllipse, pointInRoundedBox, quadIntersectsRect, SpatialIndex } from './spatial'

const black = { r: 0, g: 0, b: 0, a: 1 }

function setup(extra: FidmaNode[] = []) {
  const scene = Scene.fromNodes(
    [
      createNode('page', { id: 'p', parentId: null, index: 'a0' }),
      createNode('page', { id: 'p2', parentId: null, index: 'a1' }),
      createNode('rectangle', { id: 'bottom', parentId: 'p', index: 'a0', x: 0, y: 0, width: 100, height: 100 }),
      createNode('rectangle', { id: 'top', parentId: 'p', index: 'a1', x: 50, y: 50, width: 100, height: 100 }),
      createNode('rectangle', { id: 'rot', parentId: 'p', index: 'a2', x: 300, y: 0, width: 100, height: 10, rotation: 90 }),
      createNode('frame', { id: 'clip', parentId: 'p', index: 'a3', x: 500, y: 0, width: 50, height: 50 }),
      createNode('rectangle', { id: 'clipped', parentId: 'clip', index: 'a0', x: 25, y: 0, width: 100, height: 50 }),
      createNode('ellipse', { id: 'ell', parentId: 'p', index: 'a4', x: 0, y: 300, width: 100, height: 50 }),
      createNode('line', { id: 'line', parentId: 'p', index: 'a5', x: 0, y: 500, width: 100, strokes: [solid(black)], strokeWeight: 2 }),
      createNode('rectangle', { id: 'other', parentId: 'p2', index: 'a0', x: 0, y: 0, width: 100, height: 100 }),
      ...extra,
    ],
    ['p', 'p2'],
  )
  return { scene, index: new SpatialIndex(scene) }
}

describe('SpatialIndex', () => {
  it('indexes nodes per page', () => {
    const { index } = setup()
    expect(index.size).toBe(8)
    expect(index.cull({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 'p')).toEqual(new Set(['bottom']))
    expect(index.cull({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 'p2')).toEqual(new Set(['other']))
  })

  it('returns hits topmost first', () => {
    const { index } = setup()
    expect(index.hitTestPointAll({ x: 75, y: 75 }, 'p')).toEqual(['top', 'bottom'])
    expect(index.hitTestPoint({ x: 10, y: 10 }, 'p')).toBe('bottom')
    expect(index.hitTestPoint({ x: 200, y: 200 }, 'p')).toBeNull()
  })

  it('respects rotation', () => {
    const { index } = setup()
    // Rotated 90° clockwise around (300,0): it covers x 290..300, y 0..100.
    expect(index.hitTestPoint({ x: 295, y: 50 }, 'p')).toBe('rot')
    expect(index.hitTestPoint({ x: 350, y: 5 }, 'p')).toBeNull()
  })

  it('respects clipping by frames', () => {
    const { index } = setup()
    expect(index.hitTestPointAll({ x: 540, y: 10 }, 'p')).toEqual(['clipped', 'clip'])
    // Outside the frame, the clipped part of the child is not hit.
    expect(index.hitTestPoint({ x: 600, y: 10 }, 'p')).toBeNull()
  })

  it('tests ellipses and lines exactly', () => {
    const { index } = setup()
    expect(index.hitTestPoint({ x: 50, y: 325 }, 'p')).toBe('ell')
    expect(index.hitTestPoint({ x: 2, y: 302 }, 'p')).toBeNull()
    expect(index.hitTestPoint({ x: 50, y: 500.8 }, 'p')).toBe('line')
    expect(index.hitTestPoint({ x: 50, y: 504 }, 'p')).toBeNull()
    expect(index.hitTestPoint({ x: 50, y: 504 }, 'p', { tolerance: 5 })).toBe('line')
  })

  it('skips hidden and locked nodes', () => {
    const { scene, index } = setup()
    scene.apply({ set: [{ ...scene.get('top')!, locked: true } as FidmaNode] })
    expect(index.hitTestPoint({ x: 75, y: 75 }, 'p')).toBe('bottom')
    expect(index.hitTestPoint({ x: 75, y: 75 }, 'p', { includeLocked: true })).toBe('top')
    scene.apply({ set: [{ ...scene.get('bottom')!, visible: false } as FidmaNode] })
    expect(index.hitTestPoint({ x: 10, y: 10 }, 'p')).toBeNull()
  })

  it('follows moves, reparenting and removal', () => {
    const { scene, index } = setup()
    scene.apply({ set: [{ ...scene.get('clip')!, x: 1000 } as FidmaNode] })
    expect(index.hitTestPoint({ x: 1040, y: 10 }, 'p')).toBe('clipped')
    scene.apply({ set: [{ ...scene.get('top')!, parentId: 'p2' } as FidmaNode] })
    expect(index.hitTestPoint({ x: 140, y: 140 }, 'p2')).toBe('top')
    expect(index.hitTestPoint({ x: 140, y: 140 }, 'p')).toBeNull()
    scene.apply({ remove: ['top'] })
    expect(index.hitTestPoint({ x: 140, y: 140 }, 'p2')).toBeNull()
    scene.apply({ set: [createNode('rectangle', { id: 'new', parentId: 'p', index: 'b0', x: 2000, y: 2000 })] })
    expect(index.hitTestPoint({ x: 2050, y: 2050 }, 'p')).toBe('new')
  })

  it('selects by rect, intersecting or containing', () => {
    const { index } = setup()
    const marquee = { minX: 90, minY: 90, maxX: 160, maxY: 160 }
    expect(index.hitTestRect(marquee, 'p')).toEqual(['top', 'bottom'])
    expect(index.hitTestRect(marquee, 'p', { mode: 'contain' })).toEqual([])
    expect(index.hitTestRect({ minX: 40, minY: 40, maxX: 160, maxY: 160 }, 'p', { mode: 'contain' })).toEqual(['top'])
    // Touches only the part of 'clipped' that its frame hides.
    expect(index.hitTestRect({ minX: 560, minY: 10, maxX: 600, maxY: 20 }, 'p')).toEqual([])
  })
})

describe('geometry tests', () => {
  it('rounded boxes', () => {
    expect(pointInRoundedBox({ x: 1, y: 1 }, 100, 100, 20, 0)).toBe(false)
    expect(pointInRoundedBox({ x: 10, y: 10 }, 100, 100, 20, 0)).toBe(true)
    expect(pointInRoundedBox({ x: 99, y: 1 }, 100, 100, [0, 20, 0, 0], 0)).toBe(false)
    expect(pointInRoundedBox({ x: 1, y: 1 }, 100, 100, [0, 20, 0, 0], 0)).toBe(true)
  })

  it('arcs and rings', () => {
    expect(pointInEllipse({ x: 50, y: 50 }, 100, 100, 0, 2 * Math.PI, 0.5)).toBe(false)
    expect(pointInEllipse({ x: 90, y: 50 }, 100, 100, 0, 2 * Math.PI, 0.5)).toBe(true)
    // Quarter arc from 0 to 90°: bottom right quadrant on screen.
    expect(pointInEllipse({ x: 70, y: 70 }, 100, 100, 0, Math.PI / 2)).toBe(true)
    expect(pointInEllipse({ x: 30, y: 30 }, 100, 100, 0, Math.PI / 2)).toBe(false)
  })

  it('quad against rect', () => {
    // A diamond whose bounding box touches the rect but whose shape does not.
    const diamond = [
      { x: 10, y: 0 },
      { x: 20, y: 10 },
      { x: 10, y: 20 },
      { x: 0, y: 10 },
    ]
    expect(quadIntersectsRect(diamond, { minX: 0, minY: 0, maxX: 3, maxY: 3 })).toBe(false)
    expect(quadIntersectsRect(diamond, { minX: 0, minY: 0, maxX: 8, maxY: 8 })).toBe(true)
  })
})
