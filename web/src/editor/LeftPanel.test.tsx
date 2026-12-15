import { act, fireEvent, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { describe, expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { EditorProvider } from './context.tsx'
import type { CanvasActions } from './editor-context.ts'
import { useEditor } from './hooks.ts'
import { moveLayers } from './layers.ts'
import { LeftPanel } from './LeftPanel.tsx'
import { bindScene } from './scene-binding.ts'
import { Selection } from './selection.ts'

function setup() {
  const file = FileDoc.create()
  const page = file.pages()[0]
  const frame = file.addNode('frame', { parentId: page.id }, { name: 'Card', width: 200, height: 200 })
  const a = file.addNode('rectangle', { parentId: page.id }, { name: 'Box', x: 10, y: 10 })
  const inner = file.addNode('text', { parentId: frame.id }, { name: 'Title' })
  const selection = new Selection()
  const { scene } = bindScene(file)
  // Stands in for the canvas, which the panel asks to move layers.
  function Canvas() {
    const { actions } = useEditor()
    useEffect(() => actions.attach({ moveLayers: (ids, target) => moveLayers(file, scene, ids, target) } as CanvasActions), [actions])
    return null
  }
  render(
    <EditorProvider>
      <Canvas />
      <LeftPanel file={file} selection={selection} />
    </EditorProvider>,
  )
  return { file, selection, frame: frame.id, a: a.id, inner: inner.id }
}

const items = () => screen.getAllByRole('treeitem').map((el) => el.querySelector('.truncate')?.textContent)

describe('LeftPanel', () => {
  test('lists layers top first and selects on click', () => {
    const { selection, a, frame } = setup()
    expect(items()).toEqual(['Box', 'Card'])
    fireEvent.click(screen.getByText('Box'))
    expect(selection.list).toEqual([a])
    fireEvent.click(screen.getByText('Card'), { shiftKey: true })
    expect(new Set(selection.list)).toEqual(new Set([a, frame]))
  })

  test('expands to the selection', () => {
    const { selection, inner } = setup()
    act(() => selection.set([inner]))
    expect(items()).toEqual(['Box', 'Card', 'Title'])
    expect(screen.getByText('Title').closest('[role=treeitem]')).toHaveProperty('ariaSelected', 'true')
  })

  test('renames, hides and locks', () => {
    const { file, a } = setup()
    fireEvent.doubleClick(screen.getByText('Box'))
    const input = screen.getByLabelText('Layer name')
    fireEvent.change(input, { target: { value: 'Button' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(file.node(a)?.name).toBe('Button')
    fireEvent.click(screen.getByLabelText('Hide Button'))
    expect(file.node(a)?.visible).toBe(false)
    fireEvent.click(screen.getByLabelText('Lock Button'))
    expect(file.node(a)?.locked).toBe(true)
  })

  test('drag a layer into a frame', () => {
    const { file, a, frame } = setup()
    const box = screen.getByText('Box').closest('[role=treeitem]')!
    const card = screen.getByText('Card').closest('[role=treeitem]')!
    fireEvent.dragStart(box, { dataTransfer: { setData() {}, effectAllowed: '' } })
    // jsdom rows have no height, so the pointer is in the middle: inside the frame.
    fireEvent.dragOver(card, { dataTransfer: { dropEffect: '' } })
    fireEvent.drop(card, { dataTransfer: {} })
    expect(file.parentOf(a)).toBe(frame)
  })
})
