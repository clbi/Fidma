import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import type { RectangleNode } from '../doc/schema.ts'
import { EditorProvider } from './context.tsx'
import { DesignPanel } from './DesignPanel.tsx'

function setup() {
  const file = FileDoc.create()
  const page = file.addPage({ name: 'Page 1' })
  const a = file.addNode('rectangle', { parentId: page.id }, { x: 0, y: 0, width: 10, height: 10 })
  const b = file.addNode('rectangle', { parentId: page.id }, { x: 20, y: 0, width: 10, height: 10, opacity: 0.5 })
  return { file, a: a.id, b: b.id }
}

const rect = (file: FileDoc, id: string) => file.node(id) as RectangleNode

function commit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

describe('DesignPanel', () => {
  test('shows Mixed for differing values and sets them on every layer', () => {
    const { file, a, b } = setup()
    render(
      <EditorProvider>
        <DesignPanel file={file} ids={[a, b]} />
      </EditorProvider>,
    )
    const opacity = screen.getByLabelText('Opacity %')
    expect(opacity).toHaveProperty('placeholder', 'Mixed')
    commit(opacity, '80')
    expect(rect(file, a).opacity).toBeCloseTo(0.8)
    expect(rect(file, b).opacity).toBeCloseTo(0.8)
    expect(screen.getByLabelText('Opacity %')).toHaveProperty('value', '80')
  })

  test('adds, edits, hides and removes fills', () => {
    const { file, a } = setup()
    render(
      <EditorProvider>
        <DesignPanel file={file} ids={[a]} />
      </EditorProvider>,
    )
    const before = rect(file, a).fills.length
    fireEvent.click(screen.getByLabelText('Add fill'))
    expect(rect(file, a).fills).toHaveLength(before + 1)
    const row = screen.getByRole('group', { name: `Fill ${before + 1}` })
    commit(within(row).getByLabelText(`Fill ${before + 1} hex`), 'ff0000')
    expect(rect(file, a).fills[before]).toMatchObject({ type: 'solid', color: { r: 1, g: 0, b: 0, a: 1 } })
    fireEvent.click(within(row).getByLabelText(`Hide fill ${before + 1}`))
    expect(rect(file, a).fills[before].visible).toBe(false)
    fireEvent.click(within(row).getByLabelText(`Remove fill ${before + 1}`))
    expect(rect(file, a).fills).toHaveLength(before)
  })

  test('strokes, corner radius and effects', () => {
    const { file, a } = setup()
    render(
      <EditorProvider>
        <DesignPanel file={file} ids={[a]} />
      </EditorProvider>,
    )
    fireEvent.click(screen.getByLabelText('Add stroke'))
    commit(screen.getByLabelText('Weight'), '3')
    expect(rect(file, a).strokeWeight).toBe(3)
    commit(screen.getByLabelText('Dash'), '4')
    expect(rect(file, a).strokeDashes).toEqual([4, 4])

    commit(screen.getByLabelText('Corner radius'), '8')
    expect(rect(file, a).cornerRadius).toBe(8)
    fireEvent.click(screen.getByLabelText('Independent corners'))
    expect(rect(file, a).cornerRadius).toEqual([8, 8, 8, 8])
    commit(screen.getByLabelText('Top right'), '2')
    expect(rect(file, a).cornerRadius).toEqual([8, 2, 8, 8])

    fireEvent.click(screen.getByLabelText('Add effect'))
    expect(rect(file, a).effects[0].type).toBe('drop-shadow')
    fireEvent.change(screen.getByLabelText('Effect 1 type'), { target: { value: 'layer-blur' } })
    expect(rect(file, a).effects[0]).toMatchObject({ type: 'layer-blur', radius: 4 })
  })
})
