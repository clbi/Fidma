import { describe, expect, test } from 'vitest'
import { FileDoc } from '../file.ts'
import { createNode, type ConstraintType, type SceneNode } from '../schema.ts'
import { FileUndo } from '../undo.ts'
import { constrain } from './constraints.ts'
import { installSystems } from './index.ts'

function child(h: ConstraintType, v: ConstraintType, fields: Partial<SceneNode> = {}): SceneNode {
  return createNode('rectangle', { id: 'c', parentId: 'f', index: 'a0', x: 10, y: 20, width: 30, height: 40, constraints: { horizontal: h, vertical: v }, ...(fields as object) }) as SceneNode
}
const from = { width: 100, height: 100 }
const to = { width: 200, height: 150 }

function upd(file: FileDoc, id: string, patch: Record<string, unknown>): void {
  file.update(id, patch as never)
}

describe('constrain', () => {
  test('each constraint type', () => {
    expect(constrain(child('min', 'min'), from, to)).toEqual({ x: 10, y: 20, width: 30, height: 40 })
    expect(constrain(child('max', 'max'), from, to)).toEqual({ x: 110, y: 70, width: 30, height: 40 })
    expect(constrain(child('center', 'center'), from, to)).toEqual({ x: 60, y: 45, width: 30, height: 40 })
    expect(constrain(child('stretch', 'stretch'), from, to)).toEqual({ x: 10, y: 20, width: 130, height: 90 })
    expect(constrain(child('scale', 'scale'), from, to)).toEqual({ x: 20, y: 30, width: 60, height: 60 })
  })

  test('rotated children keep their size', () => {
    expect(constrain(child('stretch', 'max', { rotation: 45 }), from, to)).toEqual({ x: 60, y: 70, width: 30, height: 40 })
  })
})

describe('constraints in a file', () => {
  function setup() {
    const file = FileDoc.create()
    installSystems(file)
    const page = file.pages()[0].id
    const frame = file.addNode('frame', { parentId: page }, { width: 100, height: 100 })
    const pinned = file.addNode('rectangle', { parentId: frame.id }, { x: 60, y: 60, width: 30, height: 30, constraints: { horizontal: 'max', vertical: 'max' } })
    const bar = file.addNode('rectangle', { parentId: frame.id }, { x: 10, y: 0, width: 80, height: 10, constraints: { horizontal: 'stretch', vertical: 'min' } })
    return { file, page, frame, pinned, bar }
  }

  test('resizing a frame moves and stretches its children in the same step', () => {
    const { file, frame, pinned, bar } = setup()
    const undo = new FileUndo(file)
    upd(file, frame.id, { width: 150, height: 120 })
    expect(file.node(pinned.id)).toMatchObject({ x: 110, y: 80 })
    expect(file.node(bar.id)).toMatchObject({ x: 10, width: 130 })
    upd(file, frame.id, { width: 100, height: 100 })
    expect(file.node(pinned.id)).toMatchObject({ x: 60, y: 60 })
    undo.undo()
    expect(file.node(frame.id)).toMatchObject({ width: 150 })
    expect(file.node(pinned.id)).toMatchObject({ x: 110, y: 80 })
    undo.undo()
    expect(file.node(pinned.id)).toMatchObject({ x: 60, y: 60 })
    // After an undo the remembered sizes are current again.
    upd(file, frame.id, { width: 120 })
    expect(file.node(pinned.id)).toMatchObject({ x: 80 })
  })

  test('nested frames that stretch carry their own children', () => {
    const { file, frame } = setup()
    const inner = file.addNode('frame', { parentId: frame.id }, { width: 100, height: 50, constraints: { horizontal: 'stretch', vertical: 'min' } })
    const dot = file.addNode('ellipse', { parentId: inner.id }, { x: 90, width: 10, height: 10, constraints: { horizontal: 'max', vertical: 'min' } })
    upd(file, frame.id, { width: 300 })
    expect(file.node(inner.id)).toMatchObject({ width: 300 })
    expect(file.node(dot.id)).toMatchObject({ x: 290 })
  })

  test('group children scale', () => {
    const { file, page } = setup()
    const group = file.addNode('group', { parentId: page }, { width: 100, height: 100 })
    const r = file.addNode('rectangle', { parentId: group.id }, { x: 50, y: 0, width: 50, height: 100 })
    upd(file, group.id, { width: 200 })
    expect(file.node(r.id)).toMatchObject({ x: 100, width: 100, height: 100 })
  })

  test('auto layout children are laid out, absolute ones follow constraints', () => {
    const { file, frame, pinned, bar } = setup()
    upd(file, frame.id, { layoutMode: 'horizontal' })
    upd(file, pinned.id, { layoutPositioning: 'absolute' })
    // Laid out first at x 0, then taken out of the flow.
    const x = (file.node(bar.id) as SceneNode).x
    upd(file, frame.id, { width: 200 })
    expect((file.node(pinned.id) as SceneNode).x).toBe(100)
    expect(file.node(bar.id)).toMatchObject({ x })
  })

  test('a resized instance places its content by the main component constraints', () => {
    const file = FileDoc.create()
    installSystems(file)
    const page = file.pages()[0].id
    const main = file.addNode('component', { parentId: page }, { id: 'm', width: 100, height: 40 })
    file.addNode('text', { parentId: main.id }, { id: 'icon', x: 80, width: 20, height: 20, constraints: { horizontal: 'max', vertical: 'center' } })
    file.addNode('instance', { parentId: page }, { id: 'i', componentId: 'm', width: 100, height: 40 })
    upd(file, 'i', { width: 200, height: 60 })
    expect(file.node('i;icon')).toMatchObject({ x: 180, y: 10 })
  })
})
