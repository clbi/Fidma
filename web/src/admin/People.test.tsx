import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { createApiClient } from '../api/client.ts'
import { ApiContext } from '../files/api.ts'
import { People } from './People.tsx'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function setup(admin: boolean, fetch: (req: Request) => Promise<Response>, meId = claes.id) {
  const client = createApiClient({ baseUrl: 'http://x/api/v1', fetch: vi.fn(fetch) as typeof globalThis.fetch })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ApiContext.Provider value={client}>
        <People admin={admin} meId={meId} />
      </ApiContext.Provider>
    </QueryClientProvider>,
  )
}

const claes = { id: '00000000-0000-0000-0000-000000000001', email: 'a@b.se', name: 'Boss', avatarUrl: '' }

describe('People', () => {
  test('an admin invites someone and gets the setup link', async () => {
    const posted: unknown[] = []
    let users = [claes]
    setup(true, async (req) => {
      if (req.method === 'POST') {
        posted.push(await req.json())
        const user = { id: '00000000-0000-0000-0000-000000000002', email: 'kim@b.se', name: 'Kim', avatarUrl: '' }
        users = [...users, user]
        return json({ user, setupUrl: 'https://fidma.example/set-password#token=abc', expiresAt: '2030-01-01T00:00:00Z' }, 201)
      }
      return json(users)
    })
    expect(await screen.findByText('a@b.se')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'kim@b.se' } })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Kim' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    const link = (await screen.findByLabelText('Setup link')) as HTMLInputElement
    expect(link.value).toBe('https://fidma.example/set-password#token=abc')
    expect(posted[0]).toEqual({ email: 'kim@b.se', name: 'Kim', admin: false })
    await waitFor(() => expect(screen.getByText('Kim')).toBeTruthy())
  })

  test('shows why an invitation failed', async () => {
    setup(true, async (req) =>
      req.method === 'POST' ? json({ error: { code: 'conflict', message: 'a user with this email already exists' } }, 409) : json([claes]),
    )
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@b.se' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    expect(await screen.findByText('a user with this email already exists')).toBeTruthy()
  })

  test('an admin resets a password and removes someone, but not themselves', async () => {
    const kim = { id: '00000000-0000-0000-0000-000000000002', email: 'kim@b.se', name: 'Kim', avatarUrl: '' }
    let users = [claes, kim]
    const calls: string[] = []
    setup(true, async (req) => {
      const path = new URL(req.url).pathname
      calls.push(`${req.method} ${path}`)
      if (req.method === 'POST') return json({ user: kim, setupUrl: 'https://fidma.example/set-password#token=r', expiresAt: '2030-01-01T00:00:00Z' }, 201)
      if (req.method === 'DELETE') {
        users = [claes]
        return new Response(null, { status: 204 })
      }
      return json(users)
    })
    expect(await screen.findByText('kim@b.se')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Reset password' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))
    expect(((await screen.findByLabelText('Setup link')) as HTMLInputElement).value).toBe('https://fidma.example/set-password#token=r')
    expect(calls).toContain(`POST /api/v1/users/${kim.id}/password-reset`)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }))
    await waitFor(() => expect(screen.queryByText('kim@b.se')).toBeNull())
    expect(calls).toContain(`DELETE /api/v1/users/${kim.id}`)
  })

  test('an admin makes someone an admin and takes it away', async () => {
    let kim = { id: '00000000-0000-0000-0000-000000000002', email: 'kim@b.se', name: 'Kim', avatarUrl: '', admin: false }
    const bodies: unknown[] = []
    setup(true, async (req) => {
      if (req.method === 'PATCH') {
        const body = (await req.json()) as { admin: boolean }
        bodies.push(body)
        kim = { ...kim, admin: body.admin }
        return json(kim)
      }
      return json([{ ...claes, admin: true }, kim])
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Make admin' }))
    expect(await screen.findByRole('button', { name: 'Remove admin' })).toBeTruthy()
    expect(screen.getAllByText('Admin', { selector: 'li span' })).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Remove admin' }))
    expect(await screen.findByRole('button', { name: 'Make admin' })).toBeTruthy()
    expect(bodies).toEqual([{ admin: true }, { admin: false }])
  })

  test('others see the list but no invite form', async () => {
    setup(false, async () => json([claes]))
    expect(await screen.findByText('a@b.se')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull()
  })
})
