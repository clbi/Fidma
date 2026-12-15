import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { FileDoc } from '../../doc/file.ts'
import type { PageNode, SceneNode } from '../../doc/schema.ts'
import { connections, screensOf } from './edit.ts'
import { connectionPath } from './overlay.ts'
import { PrototypePanel } from './PrototypePanel.tsx'

function setup() {
  const file = FileDoc.create()
  const page = file.pages()[0].id
  const home = file.addNode('frame', { parentId: page }, { name: 'Home' })
  const button = file.addNode('rectangle', { parentId: home.id }, { name: 'Button' })
  const detail = file.addNode('frame', { parentId: page }, { name: 'Detail' })
  const menu = file.addNode('frame', { parentId: page }, { name: 'Menu' })
  return { file, page, home: home.id, button: button.id, detail: detail.id, menu: menu.id }
}

const reactionsOf = (file: FileDoc, id: string) => (file.node(id) as SceneNode).reactions

describe('PrototypePanel', () => {
  test('adds an interaction to another frame and edits it', () => {
    const { file, page, button, detail, menu } = setup()
    render(<PrototypePanel file={file} ids={[button]} pageId={page} />)
    fireEvent.click(screen.getByLabelText('Add interaction'))
    expect(reactionsOf(file, button)).toEqual([
      { trigger: 'click', action: { type: 'navigate', destinationId: menu, transition: { type: 'instant', direction: 'left', durationMs: 300, easing: 'ease-out' } } },
    ])
    // The frame the layer is in is not offered as a destination.
    const dest = screen.getByLabelText('Interaction 1 destination') as HTMLSelectElement
    expect([...dest.options].map((o) => o.text)).toEqual(['Menu', 'Detail'])
    fireEvent.change(dest, { target: { value: detail } })
    fireEvent.change(screen.getByLabelText('Interaction 1 animation'), { target: { value: 'push' } })
    fireEvent.change(screen.getByLabelText('Interaction 1 trigger'), { target: { value: 'hover' } })
    const [r] = reactionsOf(file, button)
    expect(r.trigger).toBe('hover')
    expect(r.action).toMatchObject({ type: 'navigate', destinationId: detail, transition: { type: 'push' } })

    fireEvent.change(screen.getByLabelText('Interaction 1 action'), { target: { value: 'overlay' } })
    expect(reactionsOf(file, button)[0].action).toMatchObject({ type: 'overlay', destinationId: detail, position: 'center', closeOnOutsideClick: true })
    fireEvent.click(screen.getByLabelText('Close when clicking outside'))
    expect(reactionsOf(file, button)[0].action).toMatchObject({ closeOnOutsideClick: false })

    fireEvent.change(screen.getByLabelText('Interaction 1 action'), { target: { value: 'back' } })
    expect(reactionsOf(file, button)[0].action).toEqual({ type: 'back' })
    fireEvent.click(screen.getByLabelText('Remove interaction 1'))
    expect(reactionsOf(file, button)).toEqual([])
  })

  test('marks a top-level frame as a starting frame', () => {
    const { file, page, home } = setup()
    render(<PrototypePanel file={file} ids={[home]} pageId={page} />)
    fireEvent.click(screen.getByLabelText('Start a flow here'))
    expect((file.node(page) as PageNode).flows).toMatchObject([{ name: 'Flow 1', startNodeId: home }])
    fireEvent.click(screen.getByLabelText('Start a flow here'))
    expect((file.node(page) as PageNode).flows).toEqual([])
  })

  test('edits flows and the device with nothing selected', () => {
    const { file, page, home, detail } = setup()
    render(<PrototypePanel file={file} ids={[]} pageId={page} />)
    fireEvent.click(screen.getByLabelText('Add flow'))
    const flows = () => (file.node(page) as PageNode).flows
    // The top frame in the layers list comes first.
    expect(flows()[0].startNodeId).not.toBe(home)
    fireEvent.change(screen.getByLabelText('Flow 1 starting frame'), { target: { value: detail } })
    fireEvent.change(screen.getByLabelText('Flow 1 name'), { target: { value: 'Checkout' } })
    fireEvent.keyDown(screen.getByLabelText('Flow 1 name'), { key: 'Enter' })
    expect(flows()).toMatchObject([{ name: 'Checkout', startNodeId: detail }])
    fireEvent.change(screen.getByLabelText('Prototype device'), { target: { value: 'phone' } })
    expect((file.node(page) as PageNode).prototypeDevice).toBe('phone')
  })

  test('is read-only for viewers', () => {
    const { file, page, button } = setup()
    render(<PrototypePanel file={file} ids={[button]} pageId={page} readOnly />)
    expect(screen.getByLabelText('Add interaction')).toBeDisabled()
  })
})

describe('prototype helpers', () => {
  test('lists screens top first and connections to screens only', () => {
    const { file, page, button, detail, menu, home } = setup()
    expect(screensOf(file, page).map((s) => s.name)).toEqual(['Menu', 'Detail', 'Home'])
    const nodes = [
      { ...(file.node(button) as SceneNode), reactions: [{ trigger: 'click', action: { type: 'navigate', destinationId: detail, transition: { type: 'instant', direction: 'left', durationMs: 0, easing: 'linear' } } }] },
      { ...(file.node(home) as SceneNode), reactions: [{ trigger: 'hover', action: { type: 'navigate', destinationId: button, transition: { type: 'instant', direction: 'left', durationMs: 0, easing: 'linear' } } }] },
    ] as SceneNode[]
    expect(connections(nodes, (id) => [home, detail, menu].includes(id))).toEqual([{ from: button, to: detail, trigger: 'click', overlay: false }])
  })

  test('curves leave the side facing the target', () => {
    const [a, , , b] = connectionPath({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, { minX: 300, minY: 0, maxX: 400, maxY: 200 })
    expect(a).toEqual({ x: 100, y: 50 })
    expect(b).toEqual({ x: 300, y: 24 })
    const [c, , , d] = connectionPath({ minX: 300, minY: 0, maxX: 400, maxY: 100 }, { minX: 0, minY: 0, maxX: 100, maxY: 100 })
    expect(c.x).toBe(300)
    expect(d.x).toBe(100)
  })
})
