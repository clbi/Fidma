import { beforeEach, describe, expect, test } from 'vitest'
import { SpatialIndex } from '../../canvas'
import { FileDoc } from '../../doc/file.ts'
import type { NodeId, SceneNode } from '../../doc/schema.ts'
import { bindScene } from '../scene-binding.ts'
import { Selection } from '../selection.ts'
import type { ToolId } from '../toolbar.ts'
import { LineTool, linePlacement } from './line.ts'
import { drawBox, ShapeTool } from './shape.ts'
import type { ToolContext, ToolPointer } from './types.ts'

let file: FileDoc
let page: NodeId
let ctx: ToolContext
let tool: ToolId

function at(x: number, y: number, mods: Partial<ToolPointer> = {}): ToolPointer {
  return { world: { x, y }, screen: { x, y }, shift: false, alt: false, mod: false, clicks: 1, ...mods }
}

const selected = () => file.node(ctx.selection.list[0]) as SceneNode

beforeEach(() => {
  file = FileDoc.create()
  page = file.pages()[0].id
  const { scene } = bindScene(file)
  tool = 'rectangle'
  ctx = {
    file,
    scene,
    index: new SpatialIndex(scene),
    selection: new Selection(),
    pageId: () => page,
    zoom: () => 1,
    invalidate: () => {},
    setTool: (id) => {
      tool = id
    },
  }
})

describe('drawBox', () => {
  test('normalizes a box dragged up and left', () => {
    expect(drawBox({ x: 10, y: 10 }, { x: 0, y: 4 })).toEqual({ x: 0, y: 4, width: 10, height: 6 })
  })
  test('shift draws a square, alt from the center', () => {
    expect(drawBox({ x: 0, y: 0 }, { x: 30, y: 10 }, { shift: true })).toEqual({ x: 0, y: 0, width: 30, height: 30 })
    expect(drawBox({ x: 0, y: 0 }, { x: 30, y: 10 }, { alt: true })).toEqual({ x: -30, y: -10, width: 60, height: 20 })
  })
})

describe('shape tools', () => {
  test('dragging draws a node, selects it and returns to Move', () => {
    const t = new ShapeTool('rectangle', ctx)
    t.down(at(10, 20))
    t.move(at(50, 40))
    t.move(at(110, 80))
    t.up(at(110, 80))
    expect(selected()).toMatchObject({ type: 'rectangle', name: 'Rectangle 1', x: 10, y: 20, width: 100, height: 60 })
    expect(tool).toBe('move')
    expect(file.children(page)).toHaveLength(1)
  })

  test('a click makes a 100 × 100 node', () => {
    const t = new ShapeTool('ellipse', ctx)
    t.down(at(5, 5))
    t.up(at(5, 5))
    expect(selected()).toMatchObject({ type: 'ellipse', x: 5, y: 5, width: 100, height: 100 })
  })

  test('a shape drawn inside a frame goes into it, in its coordinates', () => {
    const frame = file.addNode('frame', { parentId: page }, { x: 100, y: 100, width: 300, height: 300 })
    for (const type of ['star', 'polygon'] as const) {
      const t = new ShapeTool(type, ctx)
      t.down(at(150, 160))
      t.move(at(200, 200))
      t.up(at(200, 200))
      expect(selected()).toMatchObject({ type, parentId: frame.id, x: 50, y: 60, width: 50, height: 40 })
    }
  })

  test('a frame drawn inside a frame nests', () => {
    const outer = file.addNode('frame', { parentId: page }, { x: 0, y: 0, width: 300, height: 300 })
    const t = new ShapeTool('frame', ctx)
    t.down(at(10, 10))
    t.move(at(60, 60))
    t.up(at(60, 60))
    expect(selected()).toMatchObject({ type: 'frame', parentId: outer.id, name: 'Frame 2' })
  })
})

describe('line tools', () => {
  test('linePlacement turns the line to its end and snaps with shift', () => {
    const p = linePlacement({ x: 0, y: 0 }, { x: 0, y: 50 })
    expect(p).toMatchObject({ x: 0, y: 0, width: 50, height: 0 })
    expect(p.rotation).toBeCloseTo(90)
    expect(linePlacement({ x: 0, y: 0 }, { x: 100, y: 10 }, { shift: true }).rotation).toBe(0)
  })

  test('the arrow tool draws a line with an arrow head', () => {
    const t = new LineTool('arrow', ctx)
    t.down(at(0, 0))
    t.move(at(30, 40))
    t.up(at(30, 40))
    expect(selected()).toMatchObject({ type: 'line', name: 'Arrow 1', endCap: 'arrow-lines', width: 50 })
    expect(tool).toBe('move')
  })
})
