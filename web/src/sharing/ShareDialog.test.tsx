import { createMemoryHistory } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { App } from '../App.tsx'
import { fakeApi, type FakeApi } from '../files/fake-api.ts'
import { givableRoles, mayManage } from './api.ts'

function renderAt(path: string, api: FakeApi) {
  render(<App history={createMemoryHistory({ initialEntries: [path] })} api={api.client} />)
  return api
}

async function pick(name: string, query: string) {
  fireEvent.change(await screen.findByLabelText('Add people'), { target: { value: query } })
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }))
}

describe('share dialog', () => {
  test('roles follow the server rule', () => {
    expect(givableRoles('owner')).toEqual(['viewer', 'commenter', 'editor', 'owner'])
    expect(givableRoles('editor')).toEqual(['viewer', 'commenter'])
    expect(givableRoles('viewer')).toEqual([])
    expect(mayManage('editor', 'editor')).toBe(false)
  })

  test('add someone to a file as editor, change and remove the role', async () => {
    const api = fakeApi()
    renderAt('/', api)
    fireEvent.click(await screen.findByLabelText('Actions for Home page'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share Home page' })
    // The team owner shows as inherited.
    expect(await within(dialog).findByText('from the team')).toBeInTheDocument()

    await pick('Bob', 'bo')
    fireEvent.change(within(dialog).getByLabelText('Role for new person'), { target: { value: 'editor' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
    expect(await within(dialog).findByText('Bob was added.')).toBeInTheDocument()
    const fileId = api.files[0].id
    const bob = api.users.find((u) => u.name === 'Bob')!
    expect(api.members[`files/${fileId}`]).toEqual([{ userId: bob.id, role: 'editor' }])

    fireEvent.change(await within(dialog).findByLabelText('Role for Bob'), { target: { value: 'commenter' } })
    await waitFor(() => expect(api.members[`files/${fileId}`]).toEqual([{ userId: bob.id, role: 'commenter' }]))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Bob' }))
    await waitFor(() => expect(api.members[`files/${fileId}`]).toEqual([]))
    await waitFor(() => expect(within(dialog).queryByText('Bob')).not.toBeInTheDocument())
  })

  test('create and revoke a share link for a file', async () => {
    const api = fakeApi()
    renderAt('/', api)
    fireEvent.click(await screen.findByLabelText('Actions for Icons'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share Icons' })
    fireEvent.change(within(dialog).getByLabelText('Role for new link'), { target: { value: 'commenter' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create link' }))
    const input = await within(dialog).findByLabelText('New share link')
    expect((input as HTMLInputElement).value).toMatch(/^http:\/\/fidma\.test\/share\/tok-/)
    expect(await within(dialog).findByText(/Can comment link, expires/)).toBeInTheDocument()
    expect(api.links[0].expiresAt).toBe('2026-12-16T12:00:00.000Z') // 24 hours by default
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(api.links).toEqual([]))

    fireEvent.change(within(dialog).getByLabelText('Link works for'), { target: { value: '0' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create link' }))
    expect(await within(dialog).findByText(/It never expires/)).toBeInTheDocument()
    expect(await within(dialog).findByText(/Can comment link, never expires/)).toBeInTheDocument()
    expect(api.links[0].expiresAt).toBeUndefined()
  })

  test('share a project from its page', async () => {
    const api = fakeApi()
    renderAt(`/project/${api.projects[0].id}`, api)
    fireEvent.click(await screen.findByRole('button', { name: 'Share' }))
    const dialog = await screen.findByRole('dialog', { name: 'Share Website' })
    expect(within(dialog).queryByLabelText('Share links')).not.toBeInTheDocument()
    await pick('Bob', 'bob@')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(api.members[`projects/${api.projects[0].id}`]).toHaveLength(1))
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('admins invite someone new by email', async () => {
    const api = fakeApi()
    api.me!.admin = true
    renderAt('/', api)
    fireEvent.click(await screen.findByLabelText('Share Design'))
    const dialog = await screen.findByRole('dialog', { name: 'Share Design' })
    await pick('Invite carl@example.com', 'carl@example.com')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Invite' }))
    expect(await within(dialog).findByLabelText('Setup link')).toBeInTheDocument()
    const carl = api.users.find((u) => u.email === 'carl@example.com')!
    expect(api.members[`teams/${api.teams[0].id}`]).toContainEqual({ userId: carl.id, role: 'editor' })
  })

  test('viewers see who has access but cannot change it', async () => {
    const api = fakeApi()
    api.teams[0].role = 'viewer'
    renderAt('/', api)
    fireEvent.click(await screen.findByLabelText('Share Design'))
    const dialog = await screen.findByRole('dialog', { name: 'Share Design' })
    expect(await within(dialog).findByText('(you)')).toBeInTheDocument()
    expect(within(dialog).getByText(/Only editors and owners can share this team/)).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Add people')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
  })
})
