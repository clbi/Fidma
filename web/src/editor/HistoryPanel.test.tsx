import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import type { FileVersion } from '../doc/versions.ts'
import { HistoryPanel, type VersionApi } from './HistoryPanel.tsx'

const FILE = '00000000-0000-0000-0000-000000000001'

function version(id: number, kind: 'checkpoint' | 'named', name = ''): FileVersion {
  return { id, fileId: FILE, kind, name, upToSeq: id * 10, createdAt: '2026-12-15T10:00:00Z', createdBy: null }
}

function fakeApi(initial: FileVersion[]) {
  let list = [...initial]
  const api: VersionApi = {
    listVersions: vi.fn(async () => list),
    saveVersion: vi.fn(async (_f: string, name: string) => {
      const v = version(list.length + 10, 'named', name)
      list = [v, ...list]
      return v
    }),
    renameVersion: vi.fn(async (_f: string, id: number, name: string) => {
      list = list.map((v) => (v.id === id ? { ...v, kind: 'named' as const, name } : v))
      return list.find((v) => v.id === id)!
    }),
    deleteVersion: vi.fn(async (_f: string, id: number) => {
      list = list.filter((v) => v.id !== id)
    }),
    loadVersion: vi.fn(async () => FileDoc.create()),
    restoreFromServer: vi.fn(async () => true),
  }
  return api
}

test('lists versions and saves a named one', async () => {
  const api = fakeApi([version(2, 'named', 'Kickoff'), version(1, 'checkpoint')])
  render(<HistoryPanel file={FileDoc.create()} fileId={FILE} api={api} />)
  expect(await screen.findByText('Kickoff')).toBeTruthy()
  expect(screen.getByText('Autosaved')).toBeTruthy()

  fireEvent.change(screen.getByLabelText('Version name'), { target: { value: 'Review' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Review')).toBeTruthy()
  expect(api.saveVersion).toHaveBeenCalledWith(FILE, 'Review')
})

test('previews a version and restores it after confirming', async () => {
  const file = FileDoc.create()
  const api = fakeApi([version(1, 'checkpoint')])
  render(<HistoryPanel file={file} fileId={FILE} api={api} />)
  fireEvent.click(await screen.findByText('Autosaved'))
  await waitFor(() => expect(api.loadVersion).toHaveBeenCalledWith(FILE, 1))
  fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
  await waitFor(() => expect(api.restoreFromServer).toHaveBeenCalled())
  const [target, fileId, v, label] = vi.mocked(api.restoreFromServer).mock.calls[0]
  expect(target).toBe(file)
  expect(fileId).toBe(FILE)
  expect(v.id).toBe(1)
  expect(label).toBe('Before restoring "Autosaved"')
})

test('names a checkpoint and deletes a named version', async () => {
  const api = fakeApi([version(1, 'checkpoint')])
  render(<HistoryPanel file={FileDoc.create()} fileId={FILE} api={api} />)
  fireEvent.click(await screen.findByText('Autosaved'))
  fireEvent.click(screen.getByRole('button', { name: 'Name version' }))
  fireEvent.change(screen.getByLabelText('New version name'), { target: { value: 'Final' } })
  fireEvent.submit(screen.getByLabelText('New version name'))
  expect(await screen.findByText('Final')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByText('Final')).toBeNull())
})

test('a view-only person can browse but not change versions', async () => {
  const api = fakeApi([version(1, 'named', 'Kickoff')])
  render(<HistoryPanel file={FileDoc.create()} fileId={FILE} api={api} readOnly />)
  fireEvent.click(await screen.findByText('Kickoff'))
  expect(screen.queryByLabelText('Version name')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Restore this version' })).toBeNull()
  expect(screen.getByTestId('version-preview')).toBeTruthy()
})

test('shows an error when the list cannot load', async () => {
  const api = fakeApi([])
  vi.mocked(api.listVersions).mockRejectedValueOnce(new Error('forbidden'))
  render(<HistoryPanel file={FileDoc.create()} fileId={FILE} api={api} />)
  expect((await screen.findByRole('alert')).textContent).toBe('forbidden')
})
