import { describe, expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import type { RectangleNode } from '../doc/schema.ts'
import { ancestorsToExpand, canDrop, dropPosition, dropTarget, layerRows, moveLayers } from './layers.ts'
import { bindScene } from './scene-binding.ts'

function setup() {
  const file = FileDoc.create()
  const page = file.pages()[0]
  const frame = file.addNode('frame', { parentId: page.id }, { name: 'Frame', x: 100, y: 100, width: 200, height: 200 })
  const a = file.addNode('rectangle', { parentId: page.id }, { name: 'A', x: 10, y: 10 })
  const b = file.addNode('rectangle', { parentId: page.id }, { name: 'B', x: 150, y: 150 })
  const inner = file.addNode('ellipse', { parentId: frame.id }, { name: 'Inner', x: 5, y: 5 })
  const binding = bindScene(file)
  return { file, page: page.id, frame: frame.id, a: a.id, b: b.id, inner: inner.id, scene: binding.scene }
}

const names = (file: FileDoc, page: string, expanded: string[] = []) => layerRows(file, page, new Set(expanded)).map((r) => `${'  '.repeat(r.depth)}${r.name}`)

describe('rows', () => {
  test('top-most first, children only when expanded', () => {
    const { file, page, frame } = setup()
    expect(names(file, page)).toEqual(['B', 'A', 'Frame'])
    expect(names(file, page, [frame])).toEqual(['B', 'A', 'Frame', '  Inner'])
    const rows = layerRows(file, page, new Set())
    expect(rows[2]).toMatchObject({ hasChildren: true, expanded: false })
  })

  test('ancestors to expand', () => {
    const { file, frame, inner, a } = setup()
    expect(ancestorsToExpand(file, [inner, a])).toEqual([frame])
  })
})

describe('drop targets', () => {
  test('positions in a row', () => {
    expect(dropPosition(1, 20, true)).toBe('before')
    expect(dropPosition(10, 20, true)).toBe('inside')
    expect(dropPosition(19, 20, true)).toBe('after')
    expect(dropPosition(9, 20, false)).toBe('before')
    expect(dropPosition(11, 20, false)).toBe('after')
  })

  test('before, after and inside rows', () => {
    const { file, page, frame, a, inner } = setup()
    const rows = layerRows(file, page, new Set([frame]))
    const row = (id: string) => rows.find((r) => r.id === id)!
    expect(dropTarget(file, row(a), 'before')).toEqual({ parentId: page, above: a })
    expect(dropTarget(file, row(a), 'after')).toEqual({ parentId: page, above: frame })
    expect(dropTarget(file, row(frame), 'after')).toEqual({ parentId: frame, above: inner })
    expect(dropTarget(file, row(a), 'inside')).toBeNull()
    expect(canDrop(file, [frame], { parentId: frame, above: null })).toBe(false)
  })
})

describe('moving layers', () => {
  test('reorders siblings', () => {
    const { file, page, scene, b, frame } = setup()
    // B to the bottom, under the frame.
    expect(moveLayers(file, scene, [b], { parentId: page, above: null })).toBe(true)
    expect(names(file, page)).toEqual(['A', 'Frame', 'B'])
    // And back above A? A is now top; put B just above Frame.
    moveLayers(file, scene, [b], { parentId: page, above: frame })
    expect(names(file, page)).toEqual(['A', 'B', 'Frame'])
  })

  test('reparenting keeps the canvas position and the stacking among the moved', () => {
    const { file, page, scene, frame, a, b } = setup()
    moveLayers(file, scene, [b, a], { parentId: frame, above: null })
    expect(names(file, page, [frame])).toEqual(['Frame', '  Inner', '  B', '  A'])
    const moved = file.node(b) as RectangleNode
    expect(moved.parentId).toBe(frame)
    expect(moved.x).toBeCloseTo(50)
    expect(moved.y).toBeCloseTo(50)
  })

  test('dropping above a sibling that also moves', () => {
    const { file, page, scene, a, b } = setup()
    // Target "above B" while B moves too: they go above A instead.
    moveLayers(file, scene, [a, b], { parentId: page, above: b })
    expect(names(file, page)).toEqual(['B', 'A', 'Frame'])
  })
})
