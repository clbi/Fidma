import { createMemoryHistory } from '@tanstack/react-router'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { App } from './App.tsx'
import { fakeApi } from './files/fake-api.ts'

function renderAt(path: string) {
  return render(<App history={createMemoryHistory({ initialEntries: [path] })} api={fakeApi().client} />)
}

test('file browser is the start page and links to the editor', async () => {
  renderAt('/')
  expect(await screen.findByRole('heading', { name: 'Recent files' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: /Scratch file/ }))
  expect(await screen.findByRole('toolbar', { name: 'Tools' })).toBeInTheDocument()
})

test('editor shows toolbar, panels and canvas', async () => {
  renderAt('/file/abc')
  expect(await screen.findByRole('toolbar', { name: 'Tools' })).toBeInTheDocument()
  expect(screen.getByRole('complementary', { name: 'Layers' })).toBeInTheDocument()
  expect(screen.getByRole('complementary', { name: 'Properties' })).toBeInTheDocument()
  expect(screen.getByTestId('canvas-host')).toBeInTheDocument()
  expect(screen.getByText('abc')).toBeInTheDocument()
})

test('tool shortcuts and buttons switch the active tool', async () => {
  renderAt('/file/abc')
  const move = await screen.findByRole('button', { name: 'Move' })
  expect(move).toHaveAttribute('aria-pressed', 'true')

  act(() => {
    fireEvent.keyDown(window, { key: 'r' })
  })
  expect(screen.getByRole('button', { name: 'Rectangle' })).toHaveAttribute('aria-pressed', 'true')
  expect(move).toHaveAttribute('aria-pressed', 'false')

  fireEvent.click(screen.getByRole('button', { name: 'Text' }))
  expect(screen.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-pressed', 'true')
})

test('Mod+\\ hides and shows the toolbar and panels', async () => {
  renderAt('/file/abc')
  await screen.findByRole('toolbar', { name: 'Tools' })
  // Ctrl and Cmd together never match.
  act(() => {
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true, metaKey: true })
  })
  expect(screen.getByRole('toolbar', { name: 'Tools' })).toBeInTheDocument()
  act(() => {
    fireEvent.keyDown(window, { key: '\\', [navigator.platform.match(/mac/i) ? 'metaKey' : 'ctrlKey']: true })
  })
  expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  expect(screen.getByTestId('canvas-host')).toBeInTheDocument()
})

test('right panel tabs switch', async () => {
  renderAt('/file/abc')
  const inspect = await screen.findByRole('tab', { name: 'Inspect' })
  fireEvent.click(inspect)
  expect(inspect).toHaveAttribute('aria-selected', 'true')
})
