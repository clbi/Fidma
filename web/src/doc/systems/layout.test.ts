import { describe, expect, test } from 'vitest'
import { FileDoc } from '../file.ts'
import { createNode, type FrameNode, type SceneNode } from '../schema.ts'
import { installSystems } from './index.ts'
import { addAutoLayout, inferLayout, layoutFrame } from './layout.ts'

function frame(fields: Partial<FrameNode>): FrameNode {
  return createNode('frame', { id: 'f', parentId: 'p', index: 'a0', layoutMode: 'horizontal', width: 300, height: 100, ...fields })
}
function rect(id: string, fields: Partial<SceneNode> = {}): SceneNode {
  return createNode('rectangle', { id, parentId: 'f', index: 'a0', width: 50, height: 20, ...(fields as object) }) as SceneNode
}

function upd(file: FileDoc, id: string, patch: Record<string, unknown>): void {
  file.update(id, patch as never)
}

describe('layoutFrame', () => {
  test('stacks with gap and padding', () => {
    const r = layoutFrame(frame({ itemSpacing: 10, paddingLeft: 5, paddingTop: 7 }), [rect('a'), rect('b')])
    expect(r.children.get('a')).toEqual({ x: 5, y: 7, width: 50, height: 20 })
    expect(r.children.get('b')).toEqual({ x: 65, y: 7, width: 50, height: 20 })
    expect(r.frame).toEqual({ width: 300, height: 100 })
  })

  test('hugs its content', () => {
    const r = layoutFrame(
      frame({ layoutMode: 'vertical', itemSpacing: 4, paddingTop: 2, paddingBottom: 2, paddingLeft: 3, paddingRight: 3, layoutSizingHorizontal: 'hug', layoutSizingVertical: 'hug' }),
      [rect('a'), rect('b', { width: 80 })],
    )
    expect(r.frame).toEqual({ width: 86, height: 48 })
    expect(r.children.get('b')).toMatchObject({ x: 3, y: 26 })
  })

  test('fill children share the free space and fill across', () => {
    const r = layoutFrame(frame({ itemSpacing: 10, paddingLeft: 10, paddingRight: 10 }), [
      rect('a'),
      rect('b', { layoutSizingHorizontal: 'fill', layoutSizingVertical: 'fill' }),
      rect('c', { layoutSizingHorizontal: 'fill' }),
    ])
    expect(r.children.get('b')).toEqual({ x: 70, y: 0, width: 105, height: 100 })
    expect(r.children.get('c')).toMatchObject({ x: 185, width: 105, height: 20 })
  })

  test('aligns along and across', () => {
    const center = layoutFrame(frame({ primaryAxisAlignItems: 'center', counterAxisAlignItems: 'center' }), [rect('a')])
    expect(center.children.get('a')).toMatchObject({ x: 125, y: 40 })
    const end = layoutFrame(frame({ primaryAxisAlignItems: 'max', counterAxisAlignItems: 'max' }), [rect('a')])
    expect(end.children.get('a')).toMatchObject({ x: 250, y: 80 })
    const between = layoutFrame(frame({ primaryAxisAlignItems: 'space-between' }), [rect('a'), rect('b'), rect('c')])
    expect([...between.children.values()].map((b) => b.x)).toEqual([0, 125, 250])
  })

  test('wraps onto rows', () => {
    const r = layoutFrame(frame({ layoutWrap: true, width: 120, itemSpacing: 10, counterAxisSpacing: 5, layoutSizingVertical: 'hug' }), [
      rect('a'),
      rect('b'),
      rect('c', { height: 30 }),
    ])
    expect(r.children.get('c')).toMatchObject({ x: 0, y: 25 })
    expect(r.frame.height).toBe(55)
  })

  test('skips hidden and absolute children', () => {
    const r = layoutFrame(frame({ itemSpacing: 10 }), [rect('a', { visible: false }), rect('b', { layoutPositioning: 'absolute' }), rect('c')])
    expect([...r.children.keys()]).toEqual(['c'])
    expect(r.children.get('c')!.x).toBe(0)
  })
})

describe('layout in a file', () => {
  function setup() {
    const file = FileDoc.create()
    installSystems(file)
    const page = file.pages()[0].id
    const f = file.addNode('frame', { parentId: page }, { id: 'f', width: 10, height: 10, layoutMode: 'horizontal', itemSpacing: 10, layoutSizingHorizontal: 'hug', layoutSizingVertical: 'hug' })
    return { file, page, f }
  }

  test('adding, resizing and removing children relays out in the same transaction', () => {
    const { file, f } = setup()
    let events = 0
    file.onChange(() => events++)
    const a = file.addNode('rectangle', { parentId: f.id }, { width: 50, height: 20, x: 999 })
    expect(events).toBe(1)
    expect(file.node(a.id)).toMatchObject({ x: 0, y: 0 })
    expect(file.node(f.id)).toMatchObject({ width: 50, height: 20 })
    const b = file.addNode('rectangle', { parentId: f.id }, { width: 30, height: 40 })
    expect(file.node(b.id)).toMatchObject({ x: 60 })
    expect(file.node(f.id)).toMatchObject({ width: 90, height: 40 })
    upd(file, a.id, { width: 70 })
    expect(file.node(b.id)).toMatchObject({ x: 80 })
    file.remove(a.id)
    expect(file.node(b.id)).toMatchObject({ x: 0 })
    expect(file.node(f.id)).toMatchObject({ width: 30 })
  })

  test('nested hugging frames grow their parents', () => {
    const { file, f } = setup()
    const inner = file.addNode('frame', { parentId: f.id }, { layoutMode: 'vertical', layoutSizingHorizontal: 'hug', layoutSizingVertical: 'hug' })
    file.addNode('rectangle', { parentId: inner.id }, { width: 40, height: 40 })
    expect(file.node(inner.id)).toMatchObject({ width: 40, height: 40 })
    expect(file.node(f.id)).toMatchObject({ width: 40, height: 40 })
  })

  test('dragging a child past a sibling reorders it', () => {
    const { file, f } = setup()
    const a = file.addNode('rectangle', { parentId: f.id }, { width: 50, height: 20 })
    const b = file.addNode('rectangle', { parentId: f.id }, { width: 50, height: 20 })
    upd(file, a.id, { x: 100 })
    expect(file.children(f.id).map((n) => n.id)).toEqual([b.id, a.id])
    expect(file.node(a.id)).toMatchObject({ x: 60 })
  })

  test('instances lay out their overridden content', () => {
    const { file, page, f } = setup()
    const main = file.addNode('component', { parentId: page }, { id: 'main', layoutMode: 'horizontal', layoutSizingHorizontal: 'hug', layoutSizingVertical: 'hug', itemSpacing: 5 })
    file.addNode('rectangle', { parentId: main.id }, { id: 'a', width: 20, height: 20 })
    file.addNode('rectangle', { parentId: main.id }, { id: 'b', width: 20, height: 20 })
    expect(file.node(main.id)).toMatchObject({ width: 45 })
    const inst = file.addNode('instance', { parentId: page }, { id: 'i', componentId: main.id, width: 45, height: 20, layoutSizingHorizontal: 'hug', layoutSizingVertical: 'hug' })
    upd(file, 'i;a', { width: 60 })
    expect(file.node('i;b')).toMatchObject({ x: 65 })
    expect(file.node(inst.id)).toMatchObject({ width: 85 })
    void f
  })

  test('undo takes back the edit and its layout together', async () => {
    const { FileUndo } = await import('../undo.ts')
    const { file, f } = setup()
    const a = file.addNode('rectangle', { parentId: f.id }, { width: 50, height: 20 })
    const undo = new FileUndo(file)
    upd(file, a.id, { width: 80 })
    expect(file.node(f.id)).toMatchObject({ width: 80 })
    undo.undo()
    expect(file.node(f.id)).toMatchObject({ width: 50 })
    expect(file.node(a.id)).toMatchObject({ width: 50 })
  })
})

describe('add auto layout', () => {
  test('a frame gets a direction, gap and padding from its children', () => {
    const file = FileDoc.create()
    installSystems(file)
    const page = file.pages()[0].id
    const f = file.addNode('frame', { parentId: page }, { width: 200, height: 60 })
    const b = file.addNode('rectangle', { parentId: f.id }, { x: 80, y: 10, width: 40, height: 40 })
    const a = file.addNode('rectangle', { parentId: f.id }, { x: 10, y: 10, width: 40, height: 40 })
    expect(addAutoLayout(file, [f.id])).toBe(f.id)
    expect(file.node(f.id)).toMatchObject({ layoutMode: 'horizontal', itemSpacing: 30, paddingLeft: 10, paddingTop: 10, paddingRight: 80, width: 200, height: 60 })
    expect(file.children(f.id).map((n) => n.id)).toEqual([a.id, b.id])
  })

  test('a selection is wrapped in a new auto layout frame', () => {
    const file = FileDoc.create()
    installSystems(file)
    const page = file.pages()[0].id
    const a = file.addNode('rectangle', { parentId: page }, { x: 100, y: 100, width: 40, height: 40 })
    const b = file.addNode('rectangle', { parentId: page }, { x: 100, y: 160, width: 40, height: 40 })
    const id = addAutoLayout(file, [a.id, b.id])!
    expect(file.node(id)).toMatchObject({ layoutMode: 'vertical', itemSpacing: 20, x: 100, y: 100, width: 40, height: 100 })
    expect(file.node(b.id)).toMatchObject({ x: 0, y: 60 })
  })

  test('inferLayout of nothing gives a default stack', () => {
    expect(inferLayout([], 10, 10).layoutMode).toBe('vertical')
  })
})
