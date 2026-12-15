import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FileDoc } from './file.ts'
import { FileUndo } from './undo.ts'

function setup() {
  const file = FileDoc.create()
  const page = file.pages()[0].id
  let selection: string[] = []
  const undo = new FileUndo<string[]>(file, {
    getSelection: () => selection,
    setSelection: (s) => {
      selection = s
    },
  })
  return {
    file,
    page,
    undo,
    select: (ids: string[]) => {
      selection = ids
    },
    selection: () => selection,
  }
}

describe('undo and redo', () => {
  test('creating the file is not a step', () => {
    const { undo } = setup()
    expect(undo.state).toEqual({ canUndo: false, canRedo: false })
  })

  test('undo and redo a node', () => {
    const { file, page, undo } = setup()
    const rect = file.addNode('rectangle', { parentId: page })
    expect(undo.state.canUndo).toBe(true)
    expect(undo.undo()).toBe(true)
    expect(file.has(rect.id)).toBe(false)
    expect(undo.state).toEqual({ canUndo: false, canRedo: true })
    expect(undo.redo()).toBe(true)
    expect(file.has(rect.id)).toBe(true)
    expect(undo.undo()).toBe(true)
    expect(undo.undo()).toBe(false)
  })

  test('separate writes are separate steps', () => {
    const { file, page, undo } = setup()
    const rect = file.addNode('rectangle', { parentId: page })
    file.update<'rectangle'>(rect.id, { x: 10 })
    file.update<'rectangle'>(rect.id, { x: 20 })
    undo.undo()
    expect(file.nodeOfType(rect.id, 'rectangle')?.x).toBe(10)
    undo.undo()
    expect(file.nodeOfType(rect.id, 'rectangle')?.x).toBe(0)
  })

  test('a drag is one step', () => {
    const { file, page, undo } = setup()
    const rect = file.addNode('rectangle', { parentId: page })
    undo.begin()
    for (let x = 1; x <= 30; x++) file.update<'rectangle'>(rect.id, { x, y: x })
    undo.end()
    file.update<'rectangle'>(rect.id, { name: 'after' })

    undo.undo()
    expect(file.node(rect.id)?.name).toBe(rect.name)
    expect(file.nodeOfType(rect.id, 'rectangle')?.x).toBe(30)
    undo.undo()
    expect(file.nodeOfType(rect.id, 'rectangle')?.x).toBe(0)
    expect(file.has(rect.id)).toBe(true)
    undo.redo()
    expect(file.nodeOfType(rect.id, 'rectangle')?.x).toBe(30)
  })

  test('group() runs a function as one step, and nested groups join', () => {
    const { file, page, undo } = setup()
    undo.group(() => {
      file.addNode('rectangle', { parentId: page })
      undo.group(() => file.addNode('ellipse', { parentId: page }))
      file.addNode('frame', { parentId: page })
    })
    expect(file.children(page)).toHaveLength(3)
    undo.undo()
    expect(file.children(page)).toHaveLength(0)
  })

  test('only own edits are undone', () => {
    const { file, page, undo } = setup()
    const other = FileDoc.fromUpdate(file.encode())
    file.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== 'peer') Y.applyUpdate(other.ydoc, u, 'peer')
    })
    other.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== 'peer') Y.applyUpdate(file.ydoc, u, 'peer')
    })

    const mine = file.addNode('rectangle', { parentId: page }, { name: 'mine' })
    const theirs = other.addNode('rectangle', { parentId: page }, { name: 'theirs' })
    other.update<'rectangle'>(mine.id, { name: 'renamed by them' })
    undo.undo()
    expect(file.has(mine.id)).toBe(false)
    expect(file.has(theirs.id)).toBe(true)
    expect(other.has(mine.id)).toBe(false)
  })

  test('the selection is restored', () => {
    const { file, page, undo, select, selection } = setup()
    select([])
    const a = file.addNode('rectangle', { parentId: page })
    select([a.id])
    const b = file.addNode('rectangle', { parentId: page })
    select([b.id])
    undo.begin()
    file.update<'rectangle'>(b.id, { x: 5 })
    select([a.id, b.id])
    file.update<'rectangle'>(a.id, { x: 5 })
    undo.end()
    select(['elsewhere'])

    undo.undo()
    expect(selection()).toEqual([b.id])
    undo.undo()
    expect(selection()).toEqual([a.id])
    undo.redo()
    expect(selection()).toEqual([b.id])
    // The selection after the last step is the one when undo was called.
    undo.redo()
    expect(selection()).toEqual(['elsewhere'])
  })

  test('onChange reports when undo and redo become available', () => {
    const { file, page, undo } = setup()
    const states: boolean[][] = []
    undo.onChange((s) => states.push([s.canUndo, s.canRedo]))
    file.addNode('rectangle', { parentId: page })
    undo.undo()
    expect(states[0]).toEqual([true, false])
    expect(states.at(-1)).toEqual([false, true])
  })
})
