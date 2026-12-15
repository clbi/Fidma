import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { createApiClient } from '../api/client.ts'
import { ApiContext } from '../files/api.ts'
import { Settings } from './Settings.tsx'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function setup(fetch: (req: Request) => Promise<Response>) {
  const client = createApiClient({ baseUrl: 'http://x/api/v1', fetch: vi.fn(fetch) as typeof globalThis.fetch })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ApiContext.Provider value={client}>
        <Settings admin />
      </ApiContext.Provider>
    </QueryClientProvider>,
  )
}

const view = {
  secretsEnabled: true,
  sections: [
    {
      id: 'email',
      title: 'Email',
      fields: [
        { key: 'FIDMA_SMTP_HOST', label: 'SMTP server', kind: 'text', secret: false },
        { key: 'FIDMA_SMTP_PORT', label: 'Port', kind: 'number', default: '587', secret: false },
        { key: 'FIDMA_SMTP_PASSWORD', label: 'Password', kind: 'text', secret: true },
      ],
    },
    {
      id: 'signin',
      title: 'Sign-in',
      fields: [{ key: 'FIDMA_OIDC_PROVIDERS', label: 'Identity providers', kind: 'list', secret: false }],
    },
  ],
  providerFields: [{ key: 'CLIENT_ID', label: 'Client id', kind: 'text', secret: false }],
  values: {
    FIDMA_SMTP_HOST: { value: 'smtp.old', set: true, locked: false },
    FIDMA_SMTP_PORT: { value: '2525', set: true, locked: true },
    FIDMA_SMTP_PASSWORD: { value: '', set: true, locked: false },
    FIDMA_OIDC_PROVIDERS: { value: '', set: false, locked: false },
  },
}

describe('Settings', () => {
  test('saves only what changed, and locks what the environment sets', async () => {
    const sent: unknown[] = []
    setup(async (req) => {
      if (req.method === 'PUT') sent.push(await req.json())
      return json(view)
    })
    const email = await screen.findByRole('form', { name: 'Email' })
    expect((within(email).getByLabelText(/^Port/) as HTMLInputElement).disabled).toBe(true)
    expect(within(email).getByPlaceholderText('Saved; type to replace')).toBeTruthy()
    fireEvent.change(within(email).getByLabelText(/^SMTP server/), { target: { value: 'smtp.new' } })
    fireEvent.click(within(email).getByRole('button', { name: 'Save email' }))
    expect(await screen.findByText('Saved and in effect')).toBeTruthy()
    expect(sent).toEqual([{ values: { FIDMA_SMTP_HOST: 'smtp.new' } }])
  })

  test('shows the fields of each identity provider and the server error', async () => {
    setup(async (req) =>
      req.method === 'PUT' ? json({ error: { code: 'invalid', message: 'FIDMA_OIDC_ENTRA_CLIENT_SECRET is required' } }, 400) : json(view),
    )
    const signin = await screen.findByRole('form', { name: 'Sign-in' })
    fireEvent.change(within(signin).getByLabelText(/^Identity providers/), { target: { value: 'entra' } })
    expect(within(signin).getByLabelText(/^Client id/)).toBeTruthy()
    expect(within(signin).getByText('FIDMA_OIDC_ENTRA_CLIENT_ID')).toBeTruthy()
    fireEvent.click(within(signin).getByRole('button', { name: 'Save sign-in' }))
    expect(await screen.findByText('FIDMA_OIDC_ENTRA_CLIENT_SECRET is required')).toBeTruthy()
  })
})
