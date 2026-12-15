import { describe, expect, test } from 'vitest'
import { nodeShape, SpatialIndex } from '../canvas'
import { FileDoc } from '../doc/file.ts'
import { createNode, type VectorNetwork, type VectorNode } from '../doc/schema.ts'
import { booleanNodes, flattenNodes, writeNetwork } from './path-ops.ts'
import { bindScene } from './scene-binding.ts'
import { Selection } from './selection.ts'
import { PenTool, penNetwork } from './tools/pen.ts'
import { writePatches } from './tools/select.ts'
import type { ToolContext, ToolPointer } from './tools/types.ts'
import { deleteVertices, networkBounds, normalizeNetwork, setTangent, shapeToNetwork } from './vector.ts'

const z = { x: 0, y: 0 }
const line = (start: number, end: number) => ({ start, end, tangentStart: z, tangentEnd: z })

/** A square 0..10 as a closed loop. */
const square: VectorNetwork = {
  vertices: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ],
  segments: [line(0, 1), line(1, 2), line(2, 3), line(3, 0)],
  regions: [{ windingRule: 'nonzero', loops: [[0, 1, 2, 3]] }],
}

describe('vector networks', () => {
  test('bounds include curves, normalize moves to 0,0', () => {
    const curve: VectorNetwork = {
      vertices: [
        { x: 5, y: 5 },
        { x: 15, y: 5 },
      ],
      segments: [{ start: 0, end: 1, tangentStart: { x: 0, y: -8 }, tangentEnd: { x: 0, y: -8 } }],
      regions: [],
    }
    expect(networkBounds(curve)!.minY).toBeCloseTo(-1)
    const n = normalizeNetwork(curve)
    expect(n.offset.x).toBe(5)
    expect(n.offset.y).toBeCloseTo(-1)
    expect(n.width).toBe(10)
    expect(n.net.vertices[0].x).toBe(0)
  })

  test('deleting a corner of a square bridges it and keeps the loop', () => {
    const net = deleteVertices(square, [1])
    expect(net.vertices).toHaveLength(3)
    expect(net.segments).toHaveLength(3)
    expect(net.segments[0]).toMatchObject({ start: 0, end: 1 })
    expect(net.regions[0].loops[0]).toHaveLength(3)
  })

  test('deleting the end of an open path drops its segment', () => {
    const open: VectorNetwork = { vertices: square.vertices.slice(0, 3), segments: [line(0, 1), line(1, 2)], regions: [] }
    const net = deleteVertices(open, [2])
    expect(net.segments).toEqual([line(0, 1)])
  })

  test('setTangent mirrors the opposite handle', () => {
    const net = setTangent(square, { segment: 1, side: 'start' }, { x: 0, y: 4 }, true)
    expect(net.segments[1].tangentStart).toEqual({ x: 0, y: 4 })
    expect(net.segments[0].tangentEnd).toEqual({ x: -0, y: -4 })
    expect(setTangent(square, { segment: 1, side: 'start' }, { x: 0, y: 4 }, false).segments[0].tangentEnd).toEqual(z)
  })

  test('an ellipse outline becomes a closed curved network', () => {
    const ellipse = createNode('ellipse', { id: 'e', parentId: 'p', index: 'a0', width: 20, height: 10 })
    const net = shapeToNetwork(nodeShape(ellipse)!)
    expect(net.regions).toHaveLength(1)
    expect(net.segments.length).toBe(net.vertices.length)
    const b = networkBounds(net)!
    expect(b.maxX - b.minX).toBeCloseTo(20)
    expect(b.maxY - b.minY).toBeCloseTo(10)
  })
})

describe('pen tool', () => {
  function setup() {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const { scene } = bindScene(file)
    let tool = 'pen'
    const ctx: ToolContext = {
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
    return { file, page, ctx, tool: () => tool }
  }
  const at = (x: number, y: number, mods: Partial<ToolPointer> = {}): ToolPointer => ({
    world: { x, y },
    screen: { x, y },
    shift: false,
    alt: false,
    mod: false,
    clicks: 1,
    ...mods,
  })
  const click = (pen: PenTool, x: number, y: number) => {
    pen.down(at(x, y))
    pen.up()
  }

  test('clicking the first point closes the path into a filled vector', () => {
    const { file, ctx, tool } = setup()
    const pen = new PenTool(ctx)
    click(pen, 100, 100)
    click(pen, 200, 100)
    click(pen, 200, 200)
    click(pen, 101, 101)
    const node = file.node(ctx.selection.list[0]) as VectorNode
    expect(node).toMatchObject({ type: 'vector', x: 100, y: 100, width: 100, height: 100 })
    expect(node.vectorNetwork.regions[0].loops[0]).toEqual([0, 1, 2])
    expect(tool()).toBe('move')
  })

  test('dragging pulls out mirrored handles; finish keeps an open path', () => {
    const { file, ctx } = setup()
    const pen = new PenTool(ctx)
    click(pen, 0, 0)
    pen.down(at(100, 0))
    pen.move(at(100, 50))
    pen.up()
    expect(pen.points[1].handle).toEqual({ x: 0, y: 50 })
    expect(pen.finish()).toBe(true)
    const node = file.node(ctx.selection.list[0]) as VectorNode
    expect(node.vectorNetwork.regions).toEqual([])
    expect(node.vectorNetwork.segments[0].tangentEnd).toMatchObject({ y: -50 })
  })

  test('penNetwork closes with a loop', () => {
    const pts = [
      { at: { x: 0, y: 0 }, handle: z },
      { at: { x: 1, y: 0 }, handle: z },
      { at: { x: 1, y: 1 }, handle: z },
    ]
    expect(penNetwork(pts, true).segments).toHaveLength(3)
    expect(penNetwork(pts, false).segments).toHaveLength(2)
  })
})

describe('path operations', () => {
  function fileWithTwoSquares() {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const a = file.addNode('rectangle', { parentId: page }, { x: 0, y: 0, width: 100, height: 100 })
    const b = file.addNode('rectangle', { parentId: page }, { x: 50, y: 50, width: 100, height: 100 })
    const { scene } = bindScene(file)
    return { file, page, scene, a: a.id, b: b.id }
  }

  test('union makes one vector covering both', () => {
    const { file, page, scene, a, b } = fileWithTwoSquares()
    const id = booleanNodes(file, scene, [a, b], 'union')!
    expect(file.children(page).map((n) => n.id)).toEqual([id])
    expect(file.node(id)).toMatchObject({ type: 'vector', x: 0, y: 0, width: 150, height: 150, name: 'Union' })
  })

  test('subtract takes the top from the bottom; intersect keeps the overlap', () => {
    const s = fileWithTwoSquares()
    expect(s.file.node(booleanNodes(s.file, s.scene, [s.a, s.b], 'subtract')!)).toMatchObject({ width: 100, height: 100 })
    const t = fileWithTwoSquares()
    expect(t.file.node(booleanNodes(t.file, t.scene, [t.a, t.b], 'intersect')!)).toMatchObject({ x: 50, y: 50, width: 50, height: 50 })
  })

  test('flatten keeps placement and style', () => {
    const { file, page, scene, a } = fileWithTwoSquares()
    file.update<'rectangle'>(a, { rotation: 20 })
    const [id] = flattenNodes(file, scene, [a])
    expect(file.node(id)).toMatchObject({ type: 'vector', rotation: 20, width: 100, height: 100 })
    expect(file.children(page)[0].id).toBe(id)
  })

  test('writeNetwork fits the box and keeps the drawing in place', () => {
    const file = FileDoc.create()
    const page = file.pages()[0].id
    const v = file.addNode('vector', { parentId: page }, { x: 10, y: 10, width: 10, height: 10, vectorNetwork: square })
    writeNetwork(file, v.id, { ...square, vertices: square.vertices.map((p, i) => (i === 2 ? { x: 30, y: 10 } : p)) })
    expect(file.node(v.id)).toMatchObject({ x: 10, y: 10, width: 30, height: 10 })
  })
})

describe('resizing a vector', () => {
  test('writePatches scales the network with the box', () => {
    const file = FileDoc.create()
    const page = file.addPage({ name: 'P' })
    const net = {
      vertices: [
        { x: 0, y: 0 },
        { x: 10, y: 20 },
      ],
      segments: [{ start: 0, end: 1, tangentStart: { x: 2, y: 0 }, tangentEnd: { x: 0, y: -4 } }],
      regions: [],
    }
    const v = file.addNode('vector', { parentId: page.id }, { width: 10, height: 20, vectorNetwork: net })
    writePatches(file, new Map([[v.id, { width: 20, height: 10 }]]))
    const out = file.node(v.id)
    if (out?.type !== 'vector') throw new Error('not a vector')
    expect(out.vectorNetwork.vertices[1]).toMatchObject({ x: 20, y: 10 })
    expect(out.vectorNetwork.segments[0].tangentStart).toEqual({ x: 4, y: 0 })
    expect(out.vectorNetwork.segments[0].tangentEnd).toEqual({ x: 0, y: -2 })
  })
})
