import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { FileDoc } from '../doc/file.ts'
import { solid } from '../doc/schema.ts'
import { createComponent } from '../doc/systems/components.ts'
import { installSystems } from '../doc/systems/index.ts'
import { libraryContent, type LibraryContent, type LibraryInfo } from '../doc/systems/libraries.ts'
import { EditorProvider } from './context.tsx'
import { AssetsPanel } from './AssetsPanel.tsx'
import type { LibraryApi } from './library-api.ts'

const ME = '00000000-0000-4000-8000-00000000000a'
const KIT = '00000000-0000-4000-8000-00000000000b'

function kit(): LibraryContent {
  const file = FileDoc.create()
  installSystems(file)
  const r = file.addNode('rectangle', { parentId: file.pages()[0].id }, { fills: [solid({ r: 1, g: 0, b: 0, a: 1 })] })
  const c = createComponent(file, [r.id])!
  file.update(c, { name: 'Button' } as never)
  return libraryContent(file, KIT)
}

function fakeApi(version = { value: 1 }) {
  const content = kit()
  const info = (): LibraryInfo => ({ fileId: KIT, name: 'Kit', version: version.value, publishedAt: '2026-12-15T00:00:00Z', publishedByName: 'ed', components: 1, styles: 0, variables: 0 })
  let own: LibraryInfo | null = null
  const api: LibraryApi = {
    list: vi.fn(async () => [info(), ...(own ? [own] : [])]),
    get: vi.fn(async () => ({ info: info(), content })),
    own: vi.fn(async () => own),
    publish: vi.fn(async (fileId: string) => {
      own = { ...info(), fileId, name: 'Mine', version: (own?.version ?? 0) + 1 }
      return own
    }),
    unpublish: vi.fn(async () => {
      own = null
    }),
  }
  return api
}

function setup(api: LibraryApi, readOnly = false) {
  const file = FileDoc.create()
  installSystems(file)
  render(
    <EditorProvider>
      <AssetsPanel file={file} serverFileId={ME} readOnly={readOnly} libraries={api} />
    </EditorProvider>,
  )
  return file
}

describe('LibrariesPanel', () => {
  test('enables a library, lists its components, and offers an update', async () => {
    const version = { value: 1 }
    const api = fakeApi(version)
    const file = setup(api)
    fireEvent.click(await screen.findByLabelText('Use Kit'))
    await screen.findByRole('region', { name: 'Library Kit' })
    expect(file.record('libraries', KIT)?.version).toBe(1)
    expect(screen.getByRole('button', { name: /Button/ })).toBeTruthy()

    version.value = 2
    fireEvent.click(screen.getByLabelText('Use Kit'))
    expect(file.record('libraries', KIT)).toBeNull()
    fireEvent.click(screen.getByLabelText('Use Kit'))
    await waitFor(() => expect(file.record('libraries', KIT)?.version).toBe(2))
  })

  test('shows an update when the server has a newer version', async () => {
    const version = { value: 1 }
    const api = fakeApi(version)
    const file = setup(api)
    fireEvent.click(await screen.findByLabelText('Use Kit'))
    await waitFor(() => expect(file.record('libraries', KIT)).not.toBeNull())
    version.value = 3
    // A publish refreshes the list.
    const r = file.addNode('rectangle', { parentId: file.pages()[0].id }, {})
    createComponent(file, [r.id])
    fireEvent.click(await screen.findByRole('button', { name: 'Publish library' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Update' }))
    await waitFor(() => expect(file.record('libraries', KIT)?.version).toBe(3))
    expect(api.publish).toHaveBeenCalledWith(ME, '', expect.objectContaining({ nodes: expect.any(Array) }))
    expect(await screen.findByText(/published as a library/)).toBeTruthy()
  })

  test('read-only files cannot publish or enable', async () => {
    const api = fakeApi()
    setup(api, true)
    expect(((await screen.findByLabelText('Use Kit')) as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Publish library' })).toBeNull()
  })
})
