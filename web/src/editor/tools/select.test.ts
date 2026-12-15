import { beforeEach, describe, expect, test } from 'vitest'
import { SpatialIndex } from '../../canvas'
import { FileDoc } from '../../doc/file.ts'
import type { NodeId } from '../../doc/schema.ts'
import { bindScene } from '../scene-binding.ts'
import { Selection } from '../selection.ts'
import { SelectTool, type ToolPointer } from './select.ts'

let file: FileDoc
let page: NodeId
let tool: SelectTool
let selection: Selection
let ids: Record<string, NodeId>

function at(x: number, y: number, mods: Partial<ToolPointer> = {}): ToolPointer {
  return { world: { x, y }, screen: { x, y }, shift: false, alt: false, mod: false, clicks: 1, ...mods }
}

function drag(from: [number, number], to: [number, number], mods: Partial<ToolPointer> = {}) {
  tool.down(at(...from, mods))
  tool.move(at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, mods))
  tool.move(at(...to, mods))
  tool.up(at(...to, mods))
}

const node = (id: NodeId) => file.node(id) as unknown as { x: number; y: number; width: number; height: number; rotation: number }

beforeEach(() => {
  file = FileDoc.create()
  page = file.pages()[0].id
  const frame = file.addNode('frame', { parentId: page }, { x: 0, y: 0, width: 200, height: 200 })
  const child = file.addNode('rectangle', { parentId: frame.id }, { x: 20, y: 20, width: 50, height: 50 })
  const a = file.addNode('rectangle', { parentId: page }, { x: 300, y: 0, width: 100, height: 100 })
  const b = file.addNode('rectangle', { parentId: page }, { x: 500, y: 0, width: 100, height: 100 })
  const locked = file.addNode('rectangle', { parentId: page }, { x: 700, y: 0, width: 100, height: 100, locked: true })
  ids = { frame: frame.id, child: child.id, a: a.id, b: b.id, locked: locked.id }
  const { scene } = bindScene(file)
  const index = new SpatialIndex(scene)
  selection = new Selection()
  tool = new SelectTool({ file, scene, index, selection, pageId: () => page, zoom: () => 1, invalidate: () => {} })
})

describe('click selection', () => {
  test('a click selects the top-level node and an empty click clears', () => {
    tool.down(at(30, 30))
    tool.up(at(30, 30))
    expect(selection.list).toEqual([ids.frame])
    tool.down(at(1000, 1000))
    tool.up(at(1000, 1000))
    expect(selection.list).toEqual([])
  })

  test('mod click selects the deepest node; double click goes one level deeper', () => {
    tool.down(at(30, 30, { mod: true }))
    tool.up(at(30, 30))
    expect(selection.list).toEqual([ids.child])

    selection.set([ids.frame])
    tool.down(at(30, 30, { clicks: 2 }))
    tool.up(at(30, 30))
    expect(selection.list).toEqual([ids.child])
  })

  test('with a child selected, clicks stay at its level', () => {
    selection.set([ids.child])
    tool.down(at(30, 30))
    tool.up(at(30, 30))
    expect(selection.list).toEqual([ids.child])
  })

  test('shift click adds and removes', () => {
    tool.down(at(350, 50))
    tool.up(at(350, 50))
    tool.down(at(550, 50, { shift: true }))
    tool.up(at(550, 50))
    expect(selection.list).toEqual([ids.a, ids.b])
    tool.down(at(350, 50, { shift: true }))
    tool.up(at(350, 50))
    expect(selection.list).toEqual([ids.b])
  })

  test('locked nodes are not selected', () => {
    tool.down(at(750, 50))
    tool.up(at(750, 50))
    expect(selection.list).toEqual([])
  })
})

describe('box selection', () => {
  test('selects top-level nodes the box touches', () => {
    drag([250, -10], [560, 20])
    expect(new Set(selection.list)).toEqual(new Set([ids.a, ids.b]))
    expect(tool.marquee).toBeNull()
  })

  test('shift box toggles against the existing selection', () => {
    selection.set([ids.a])
    drag([-10, -10], [350, 20], { shift: true })
    expect(new Set(selection.list)).toEqual(new Set([ids.frame]))
  })
})

describe('transform', () => {
  test('dragging a node moves it; shift locks the axis', () => {
    drag([350, 50], [380, 70])
    expect(node(ids.a)).toMatchObject({ x: 330, y: 20 })
    tool.down(at(380, 70))
    tool.move(at(420, 75, { shift: true }))
    tool.up(at(420, 75))
    expect(node(ids.a)).toMatchObject({ x: 370, y: 20 })
  })

  test('dragging one of several selected nodes moves all of them; a click collapses', () => {
    selection.set([ids.a, ids.b])
    drag([350, 50], [360, 50])
    expect(node(ids.a).x).toBe(310)
    expect(node(ids.b).x).toBe(510)
    tool.down(at(520, 50))
    tool.up(at(520, 50))
    expect(selection.list).toEqual([ids.b])
  })

  test('a small move under the drag threshold is a click', () => {
    tool.down(at(350, 50))
    tool.move(at(351, 50))
    tool.up(at(351, 50))
    expect(node(ids.a).x).toBe(300)
  })

  test('the corner handle resizes', () => {
    selection.set([ids.a])
    drag([400, 100], [450, 120])
    expect(node(ids.a)).toMatchObject({ x: 300, y: 0, width: 150, height: 120 })
  })

  test('outside a corner rotates, shift snaps', () => {
    selection.set([ids.a])
    // Start right of the north-east corner and swing around the center (350, 50).
    tool.down(at(410, -10))
    expect(tool.gesture).toBe('rotate')
    tool.move(at(410, 110, { shift: true }))
    tool.up(at(410, 110))
    expect(node(ids.a).rotation).toBeCloseTo(90)
  })

  test('the moved node keeps moving with the pointer, not from its last position', () => {
    tool.down(at(350, 50))
    for (let x = 351; x <= 360; x++) tool.move(at(x, 50))
    tool.up(at(360, 50))
    expect(node(ids.a).x).toBe(310)
  })
})
