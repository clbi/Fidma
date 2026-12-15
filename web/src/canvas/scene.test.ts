import { describe, expect, it, vi } from 'vitest'
import { createNode, type FidmaNode } from '../doc/schema'
import { applyToPoint } from './math'
import { Scene } from './scene'

function doc(): FidmaNode[] {
  return [
    createNode('page', { id: 'p', parentId: null, index: 'a0' }),
    createNode('frame', { id: 'f', parentId: 'p', index: 'a0', x: 100, y: 100, width: 200, height: 200 }),
    createNode('rectangle', { id: 'r', parentId: 'f', index: 'a0', x: 10, y: 20, width: 30, height: 40 }),
    createNode('ellipse', { id: 'e', parentId: 'p', index: 'a1', x: 0, y: 0, width: 10, height: 10 }),
  ]
}

describe('Scene', () => {
  it('derives the tree and paint order', () => {
    const scene = Scene.fromNodes(doc(), ['p'])
    expect(scene.pages).toEqual(['p'])
    expect(scene.childrenOf('p')).toEqual(['f', 'e'])
    expect(scene.paintList('p')).toEqual(['f', 'r', 'e'])
    expect(scene.paintOrder('e')).toBeGreaterThan(scene.paintOrder('r'))
    expect(scene.pageOf('r')).toBe('p')
    expect(scene.ancestorsOf('r')).toEqual(['f', 'p'])
  })

  it('composes world matrices and bounds', () => {
    const scene = Scene.fromNodes(doc(), ['p'])
    expect(applyToPoint(scene.worldMatrix('r'), { x: 0, y: 0 })).toEqual({ x: 110, y: 120 })
    expect(scene.worldBounds('r')).toEqual({ minX: 110, minY: 120, maxX: 140, maxY: 160 })
  })

  it('marks moved subtrees dirty and reports them', () => {
    const scene = Scene.fromNodes(doc(), ['p'])
    scene.worldBounds('r')
    const listener = vi.fn()
    scene.subscribe(listener)
    const frame = scene.get('f')!
    scene.apply({ set: [{ ...frame, x: 0 } as FidmaNode] })
    expect(listener).toHaveBeenCalledOnce()
    const change = listener.mock.calls[0][0]
    expect([...change.changed].sort()).toEqual(['f', 'r'])
    expect(change.structure).toBe(false)
    expect(scene.worldBounds('r').minX).toBe(10)
  })

  it('does not touch the subtree when only paint changes', () => {
    const scene = Scene.fromNodes(doc(), ['p'])
    const listener = vi.fn()
    scene.subscribe(listener)
    const frame = scene.get('f')!
    scene.apply({ set: [{ ...frame, opacity: 0.5 } as FidmaNode] })
    expect([...listener.mock.calls[0][0].changed]).toEqual(['f'])
  })

  it('reparents and removes', () => {
    const scene = Scene.fromNodes(doc(), ['p'])
    const listener = vi.fn()
    scene.subscribe(listener)
    const e = scene.get('e')!
    scene.apply({ set: [{ ...e, parentId: 'f' } as FidmaNode] })
    expect(scene.childrenOf('f')).toEqual(['r', 'e'])
    expect(scene.worldBounds('e').minX).toBe(100)
    expect(listener.mock.calls[0][0].structure).toBe(true)

    scene.apply({ remove: ['f'] })
    // Children of a removed frame become orphans on the first page (ADR 0003).
    expect(scene.has('f')).toBe(false)
    expect(scene.parentOf('r')).toBe('p')
    expect(scene.worldBounds('r').minX).toBe(10)
    expect([...listener.mock.calls[1][0].removed]).toEqual(['f'])
  })

  it('combines visibility and lock with ancestors', () => {
    const nodes = doc()
    nodes[1] = { ...nodes[1], visible: false, locked: true } as FidmaNode
    const scene = Scene.fromNodes(nodes, ['p'])
    expect(scene.isVisible('r')).toBe(false)
    expect(scene.isLocked('r')).toBe(true)
    expect(scene.isVisible('e')).toBe(true)
  })
})
