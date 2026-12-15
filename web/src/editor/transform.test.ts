import { describe, expect, test } from 'vitest'
import { applyToPoint, boxCorners, Scene } from '../canvas'
import { createNode, type FidmaNode } from '../doc/schema.ts'
import {
  hitFrame,
  moveNodes,
  normalizeAngle,
  resizeBox,
  resizeNodes,
  rotateNodes,
  selectionFrame,
  topLevel,
} from './transform.ts'

function scene(...nodes: FidmaNode[]): Scene {
  return Scene.fromNodes([createNode('page', { id: 'p', parentId: null, index: 'a0' }), ...nodes], ['p'])
}
const rect = (id: string, fields: Record<string, unknown>, parentId = 'p') =>
  createNode('rectangle', { id, parentId, index: `a${id}`, ...fields })
const frameNode = (id: string, fields: Record<string, unknown>) => createNode('frame', { id, parentId: 'p', index: `a${id}`, ...fields })

function close(actual: object | undefined, expected: Record<string, number | boolean>) {
  expect(actual).toBeDefined()
  for (const [k, v] of Object.entries(expected)) {
    if (typeof v === 'number') expect((actual as Record<string, unknown>)[k], k).toBeCloseTo(v, 6)
    else expect((actual as Record<string, unknown>)[k], k).toBe(v)
  }
}

/** Applies patches to a copy of the scene. */
function applied(s: Scene, patches: Map<string, object>): Scene {
  const nodes: FidmaNode[] = [s.get('p')!, ...s.paintList('p').map((id) => ({ ...s.get(id)!, ...patches.get(id) }) as FidmaNode)]
  return Scene.fromNodes(nodes, ['p'])
}

describe('selection frame', () => {
  test('one node uses its own rotated box', () => {
    const s = scene(rect('1', { x: 10, y: 20, width: 100, height: 50, rotation: 30 }))
    const f = selectionFrame(s, ['1'])!
    expect(f.width).toBe(100)
    expect(f.height).toBe(50)
    const tl = applyToPoint(f.matrix, { x: 0, y: 0 })
    expect(tl.x).toBeCloseTo(10)
    expect(tl.y).toBeCloseTo(20)
  })

  test('several nodes use their world union', () => {
    const s = scene(rect('1', { x: 0, y: 0, width: 10, height: 10 }), rect('2', { x: 50, y: 40, width: 10, height: 20 }))
    const f = selectionFrame(s, ['1', '2'])!
    expect([f.width, f.height, f.matrix[4], f.matrix[5]]).toEqual([60, 60, 0, 0])
  })

  test('children of a selected node are dropped', () => {
    const s = scene(frameNode('f', { x: 0, y: 0, width: 100, height: 100 }), rect('c', { x: 0, y: 0 }, 'f'))
    expect(topLevel(s, ['c', 'f'])).toEqual(['f'])
  })

  test('hit test finds handles, edges, rotation zones and inside', () => {
    const f = selectionFrame(scene(rect('1', { x: 0, y: 0, width: 100, height: 100 })), ['1'])!
    const sizes = { handle: 4, edge: 3, rotate: 16 }
    expect(hitFrame(f, { x: 101, y: 99 }, sizes)).toEqual({ type: 'resize', handle: 'se' })
    expect(hitFrame(f, { x: 50, y: -2 }, sizes)).toEqual({ type: 'resize', handle: 'n' })
    expect(hitFrame(f, { x: 50, y: 50 }, sizes)).toEqual({ type: 'inside' })
    expect(hitFrame(f, { x: 110, y: -10 }, sizes)).toEqual({ type: 'rotate', corner: 'ne' })
    expect(hitFrame(f, { x: 300, y: 300 }, sizes)).toBeNull()
  })
})

describe('move', () => {
  test('moves by the world delta, locked to an axis with shift', () => {
    const s = scene(rect('1', { x: 10, y: 10 }))
    close(moveNodes(s, ['1'], { x: 5, y: -3 }).get('1'), { x: 15, y: 7 })
    close(moveNodes(s, ['1'], { x: 5, y: -3 }, { shift: true }).get('1'), { x: 15, y: 10 })
  })

  test('a child of a rotated frame moves in the frame axes', () => {
    const s = scene(frameNode('f', { x: 0, y: 0, width: 100, height: 100, rotation: 90 }), rect('c', { x: 0, y: 0 }, 'f'))
    // Frame rotated 90° clockwise: world +x is the frame's -y.
    close(moveNodes(s, ['c'], { x: 10, y: 0 }).get('c'), { x: 0, y: -10 })
  })
})

describe('resize', () => {
  const s = scene(rect('1', { x: 0, y: 0, width: 100, height: 50 }))
  const f = selectionFrame(s, ['1'])!

  test('dragging the south-east corner', () => {
    const box = resizeBox(f, 'se', { x: 150, y: 80 })
    close(resizeNodes(s, ['1'], f, box).get('1'), { x: 0, y: 0, width: 150, height: 80 })
  })

  test('the west edge moves x and keeps the right side', () => {
    const box = resizeBox(f, 'w', { x: 20, y: 999 })
    close(resizeNodes(s, ['1'], f, box).get('1'), { x: 20, width: 80, height: 50 })
  })

  test('shift keeps the aspect ratio', () => {
    const box = resizeBox(f, 'se', { x: 200, y: 60 }, { shift: true })
    close(resizeNodes(s, ['1'], f, box).get('1'), { width: 200, height: 100 })
  })

  test('alt resizes from the center', () => {
    const box = resizeBox(f, 'e', { x: 120, y: 0 }, { alt: true })
    close(resizeNodes(s, ['1'], f, box).get('1'), { x: -20, width: 140 })
  })

  test('crossing the opposite side flips', () => {
    const box = resizeBox(f, 'e', { x: -40, y: 0 })
    close(resizeNodes(s, ['1'], f, box).get('1'), { x: -40, width: 40, flipX: true })
  })

  test('a rotated node keeps its opposite corner in place', () => {
    const r = scene(rect('1', { x: 100, y: 100, width: 100, height: 50, rotation: 30 }))
    const rf = selectionFrame(r, ['1'])!
    const before = boxCorners(r.worldMatrix('1'), 100, 50)
    const target = applyToPoint(rf.matrix, { x: 140, y: 70 })
    const after = applied(r, resizeNodes(r, ['1'], rf, resizeBox(rf, 'se', target)))
    const n = after.get('1') as { width: number; height: number }
    expect(n.width).toBeCloseTo(140)
    expect(n.height).toBeCloseTo(70)
    const corners = boxCorners(after.worldMatrix('1'), n.width, n.height)
    expect(corners[0].x).toBeCloseTo(before[0].x)
    expect(corners[0].y).toBeCloseTo(before[0].y)
    expect(corners[2].x).toBeCloseTo(target.x)
    expect(corners[2].y).toBeCloseTo(target.y)
  })

  test('several nodes scale with the frame', () => {
    const m = scene(rect('1', { x: 0, y: 0, width: 10, height: 10 }), rect('2', { x: 90, y: 90, width: 10, height: 10 }))
    const mf = selectionFrame(m, ['1', '2'])!
    const patches = resizeNodes(m, ['1', '2'], mf, resizeBox(mf, 'se', { x: 200, y: 200 }))
    close(patches.get('1'), { x: 0, y: 0, width: 20, height: 20 })
    close(patches.get('2'), { x: 180, y: 180, width: 20, height: 20 })
  })
})

describe('rotate', () => {
  test('turns around the center and moves the origin', () => {
    const s = scene(rect('1', { x: 0, y: 0, width: 100, height: 100 }))
    const p = rotateNodes(s, ['1'], { x: 50, y: 50 }, 90).get('1')
    close(p, { x: 100, y: 0, rotation: 90 })
  })

  test('shift snaps one node to 15° steps', () => {
    const s = scene(rect('1', { x: 0, y: 0, width: 10, height: 10, rotation: 3 }))
    close(rotateNodes(s, ['1'], { x: 5, y: 5 }, 8, { snap: 15 }).get('1'), { rotation: 15 })
  })

  test('normalizes angles', () => {
    expect(normalizeAngle(190)).toBe(-170)
    expect(normalizeAngle(-180)).toBe(180)
    expect(normalizeAngle(360)).toBe(0)
  })
})
