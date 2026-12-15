import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { createApiClient } from '../api/client.ts'
import { ApiContext } from '../files/api.ts'
import { OAuthConsent } from './OAuthConsent.tsx'
import { authorizeParams } from './oauth.ts'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('OAuth consent', () => {
  test('shows what the app asks for and sends the decision', async () => {
    const posted: unknown[] = []
    const fetch = vi.fn(async (req: Request) => {
      const url = new URL(req.url)
      if (url.pathname === '/api/v1/me') return json({ id: 'u', email: 'a@b.se', name: 'A', isAdmin: false })
      if (url.pathname === '/api/v1/oauth/authorize' && req.method === 'GET') {
        expect(url.searchParams.get('client_id')).toBe('c1')
        return json({ clientId: 'c1', clientName: 'Claude', clientHost: 'claude.ai', redirectUri: 'https://claude.ai/cb', redirectHost: 'claude.ai', scope: 'mcp:read mcp:write', write: true })
      }
      posted.push(await req.json())
      return json({ redirect: 'https://claude.ai/cb?code=x' })
    })
    const client = createApiClient({ baseUrl: 'http://x/api/v1', fetch: fetch as typeof globalThis.fetch })
    const go = vi.fn()
    const params = authorizeParams('?client_id=c1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&response_type=code&code_challenge=abc&code_challenge_method=S256&state=s%2B1')
    expect(params.state).toBe('s+1')
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ApiContext.Provider value={client}>
          <OAuthConsent params={params} go={go} />
        </ApiContext.Provider>
      </QueryClientProvider>,
    )
    expect(await screen.findByText('Connect Claude to Fidma?')).toBeTruthy()
    expect(screen.getByText(/create, change and delete layers/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://claude.ai/cb?code=x'))
    expect(posted[0]).toMatchObject({ approve: true, client_id: 'c1', state: 's+1' })
  })
})
