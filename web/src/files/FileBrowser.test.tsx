import { createMemoryHistory } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { App } from '../App.tsx'
import { fakeApi } from './fake-api.ts'

function renderAt(path: string, api = fakeApi()) {
  render(<App history={createMemoryHistory({ initialEntries: [path] })} api={api.client} />)
  return api
}

describe('file browser', () => {
  test('signs in when nobody is signed in', async () => {
    const api = renderAt('/', fakeApi({ signedIn: false }))
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password')
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Recent files' })).toBeInTheDocument()
    expect(api.requests).toContain('POST /auth/login')
  })

  test('shows the running version and when it was deployed', async () => {
    renderAt('/')
    const box = await screen.findByLabelText('Running version')
    expect(within(box).getByRole('link', { name: 'abc1234' })).toHaveAttribute('href', 'https://github.com/clbi/Fidma/commit/abc1234def5678')
    expect(box).toHaveTextContent('Built')
    expect(box).toHaveTextContent('Deployed')
  })

  test('recent files, teams and projects', async () => {
    renderAt('/')
    expect(await screen.findByText('Home page')).toBeInTheDocument()
    expect(screen.getByText('Icons')).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Website' })).toBeInTheDocument()
  })

  test('create a project and a file in it', async () => {
    const api = renderAt('/')
    fireEvent.click(await screen.findByLabelText('New project in Design'))
    const input = screen.getByLabelText('Project name')
    fireEvent.change(input, { target: { value: 'App' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('link', { name: 'App' }))
    expect(await screen.findByRole('heading', { name: 'App' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New file' }))
    expect(await screen.findByText('Untitled')).toBeInTheDocument()
    expect(api.files.some((f) => f.name === 'Untitled')).toBe(true)
  })

  test('rename, duplicate and trash a file, then restore it', async () => {
    const api = renderAt('/')
    fireEvent.click(await screen.findByLabelText('Actions for Icons'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = screen.getByLabelText('File name')
    fireEvent.change(input, { target: { value: 'Icon set' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Icon set')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Actions for Icon set'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
    expect(await screen.findByText('Icon set (copy)')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Actions for Home page'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    await waitFor(() => expect(screen.queryByText('Home page')).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('link', { name: 'Trash' }))
    const trash = await screen.findByRole('list', { name: 'Trash' })
    fireEvent.click(await within(trash).findByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(api.files.find((f) => f.name === 'Home page')?.trashedAt).toBeUndefined())
  })

  test('delete forever asks first', async () => {
    const api = fakeApi()
    api.files[0].trashedAt = '2026-12-15T12:00:00Z'
    renderAt('/trash', api)
    fireEvent.click(await screen.findByLabelText('Delete Home page forever'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(api.files.some((f) => f.name === 'Home page')).toBe(false))
  })
})
