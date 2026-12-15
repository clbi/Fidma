import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { EditorProvider } from './context.tsx'
import { MobileBar } from './MobileBar.tsx'

describe('MobileBar', () => {
  test('opens and closes the panels from its ends', () => {
    const onDrawer = vi.fn()
    const { rerender } = render(
      <EditorProvider>
        <MobileBar drawer={null} onDrawer={onDrawer} readOnly={false} rightLabel="Design" />
      </EditorProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Layers' }))
    expect(onDrawer).toHaveBeenLastCalledWith('left')
    rerender(
      <EditorProvider>
        <MobileBar drawer="left" onDrawer={onDrawer} readOnly={false} rightLabel="Design" />
      </EditorProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Layers' }))
    expect(onDrawer).toHaveBeenLastCalledWith(null)
    fireEvent.click(screen.getByRole('button', { name: 'Design' }))
    expect(onDrawer).toHaveBeenLastCalledWith('right')
  })

  test('picks tools, and offers only hand and comment in view-only files', () => {
    const { rerender } = render(
      <EditorProvider>
        <MobileBar drawer={null} onDrawer={() => {}} readOnly={false} rightLabel="Design" />
      </EditorProvider>,
    )
    const tools = () => within(screen.getByRole('toolbar', { name: 'Tools' }))
    fireEvent.click(tools().getByRole('button', { name: 'Rectangle' }))
    expect(tools().getByRole('button', { name: 'Rectangle' }).getAttribute('aria-pressed')).toBe('true')
    rerender(
      <EditorProvider>
        <MobileBar drawer={null} onDrawer={() => {}} readOnly rightLabel="Comments" />
      </EditorProvider>,
    )
    expect(tools().getAllByRole('button').map((b) => b.textContent)).toEqual(['Hand', 'Comment'])
  })
})
