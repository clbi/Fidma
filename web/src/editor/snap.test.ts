import { describe, expect, test } from 'vitest'
import { Scene } from '../canvas'
import { createNode, type FidmaNode } from '../doc/schema.ts'
import { snapPoint, snapRect, snapTargets } from './snap.ts'

const r = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY })

describe('snapRect', () => {
  test('snaps the closest edge within the threshold and adds guides', () => {
    const target = r(100, 0, 200, 50)
    const res = snapRect(r(3, 60, 98, 80), [target], 5)
    // Right edge 98 → 100.
    expect(res.dx).toBe(2)
    expect(res.dy).toBe(0)
    expect(res.guides).toContainEqual({ axis: 'x', at: 100, from: 0, to: 80 })
  })

  test('centers snap to centers', () => {
    const res = snapRect(r(0, 0, 20, 20), [r(0, 100, 24, 120)], 5)
    // Center 10 → 12 (closer than the edge offsets of 4).
    expect(res.dx).toBe(0)
    const off = snapRect(r(1, 0, 21, 20), [r(0, 100, 24, 120)], 5)
    expect(off.dx).toBe(-1)
  })

  test('nothing within the threshold leaves the rect alone', () => {
    const res = snapRect(r(0, 0, 10, 10), [r(50, 50, 60, 60)], 5)
    expect(res).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  test('only the given axes snap', () => {
    const res = snapRect(r(1, 1, 11, 11), [r(0, 0, 10, 10)], 5, { x: true, y: false })
    expect(res.dx).toBe(-1)
    expect(res.dy).toBe(0)
    expect(res.guides.every((g) => g.axis === 'x')).toBe(true)
  })
})

test('snapPoint', () => {
  const { point } = snapPoint({ x: 98, y: 7 }, [r(100, 0, 200, 50)], 5, { x: true, y: true })
  expect(point).toEqual({ x: 100, y: 7 })
})

test('targets are siblings and parents, without the moving nodes and their children', () => {
  const nodes: FidmaNode[] = [
    createNode('page', { id: 'p', parentId: null, index: 'a0' }),
    createNode('frame', { id: 'f', parentId: 'p', index: 'a1', width: 300, height: 300 }),
    createNode('rectangle', { id: 'a', parentId: 'f', index: 'a1', x: 10, width: 10 }),
    createNode('rectangle', { id: 'b', parentId: 'f', index: 'a2', x: 50, width: 10 }),
    createNode('rectangle', { id: 'hidden', parentId: 'f', index: 'a3', visible: false }),
    createNode('frame', { id: 'g', parentId: 'p', index: 'a2', x: 400, width: 100 }),
    createNode('rectangle', { id: 'inG', parentId: 'g', index: 'a1', x: 5, width: 10 }),
  ]
  const s = Scene.fromNodes(nodes, ['p'])
  const targets = snapTargets(s, 'p', ['a'])
  const lefts = targets.map((t) => t.minX).sort((x, y) => x - y)
  // f (0), b (50), g (400); not a, not hidden, not inside g.
  expect(lefts).toEqual([0, 50, 400])
  expect(snapTargets(s, 'p', ['g']).map((t) => t.minX)).not.toContain(405)
})
