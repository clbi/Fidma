import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import type { RectangleNode } from '../doc/schema.ts'
import { ExportSection } from './ExportSection.tsx'
import { nextSetting } from './export/export.ts'

function setup() {
  const file = FileDoc.create()
  const page = file.addPage({ name: 'Page 1' })
  const rect = file.addNode('rectangle', { parentId: page.id }, { name: 'Logo' })
  const frame = file.addNode('frame', { parentId: page.id }, { name: 'Home' })
  return { file, page: page.id, rect: rect.id, frame: frame.id }
}

describe('ExportSection', () => {
  test('adds and edits export settings of the layer', () => {
    const { file, rect } = setup()
    render(<ExportSection file={file} ids={[rect]} run={vi.fn()} />)
    fireEvent.click(screen.getByLabelText('Add export setting'))
    fireEvent.click(screen.getByLabelText('Add export setting'))
    const node = () => file.node(rect) as RectangleNode
    expect(node().exportSettings).toEqual([
      { format: 'png', scale: 1, suffix: '' },
      { format: 'png', scale: 2, suffix: '' },
    ])
    fireEvent.change(screen.getByLabelText('Export 2 format'), { target: { value: 'svg' } })
    expect(node().exportSettings[1].format).toBe('svg')
    expect(screen.getByLabelText('Export 2 scale')).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByLabelText('Remove export 1'))
    expect(node().exportSettings).toEqual([{ format: 'svg', scale: 2, suffix: '' }])
  })

  test('exports the selection, or the page frames when nothing is selected', async () => {
    const { file, page, rect, frame } = setup()
    const run = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(<ExportSection file={file} ids={[rect]} pageId={page} run={run} />)
    fireEvent.click(screen.getByRole('button', { name: 'Export Logo' }))
    expect(run).toHaveBeenCalledWith(file, [rect], undefined)
    await screen.findByRole('button', { name: 'Export Logo' })
    rerender(<ExportSection file={file} ids={[]} pageId={page} run={run} />)
    fireEvent.click(screen.getByRole('button', { name: 'Export 1 frame' }))
    expect(run).toHaveBeenLastCalledWith(file, [frame], undefined)
  })

  test('shows errors', async () => {
    const { file, rect } = setup()
    render(<ExportSection file={file} ids={[rect]} run={() => Promise.reject(new Error('Too large'))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Export Logo' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Too large')
  })

  test('suggests the next scale', () => {
    expect(nextSetting([])).toEqual({ format: 'png', scale: 1, suffix: '' })
    expect(nextSetting([{ format: 'jpg', scale: 2, suffix: 'x' }])).toEqual({ format: 'jpg', scale: 3, suffix: '' })
    expect(nextSetting([{ format: 'png', scale: 4, suffix: '' }])).toEqual({ format: 'png', scale: 4, suffix: '' })
  })
})
