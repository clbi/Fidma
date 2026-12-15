/** An in-memory files API for tests of the file browser. */
import { createApiClient } from '../api/client.ts'
import type { FileInfo, Me, Project, Team } from './api.ts'

const now = '2026-12-15T12:00:00Z'

export interface FakeApi {
  client: ReturnType<typeof createApiClient>
  me: Me | null
  teams: Team[]
  projects: Project[]
  files: FileInfo[]
  requests: string[]
}

let n = 0
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

export function fakeApi(opts: { signedIn?: boolean } = {}): FakeApi {
  const team: Team = { id: id(), name: 'Design', role: 'owner', createdAt: now, updatedAt: now }
  const project: Project = { id: id(), teamId: team.id, name: 'Website', role: 'owner', createdAt: now, updatedAt: now }
  const file = (name: string): FileInfo => ({
    id: id(),
    projectId: project.id,
    teamId: team.id,
    name,
    role: 'owner',
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    editedAt: now,
    hasThumbnail: false,
  })
  const state: FakeApi = {
    client: null as unknown as FakeApi['client'],
    me: opts.signedIn === false ? null : { id: id(), email: 'a@example.com', name: 'Ada', avatarUrl: '', admin: false },
    teams: [team],
    projects: [project],
    files: [file('Home page'), file('Icons')],
    requests: [],
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const notFound = () => json({ error: { code: 'not_found', message: 'not found', requestId: 'r' } }, 404)
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init)
    const url = new URL(req.url)
    const path = url.pathname.replace(/^\/api\/v1/, '')
    const body = req.method === 'GET' ? null : await req.text().then((t) => (t ? JSON.parse(t) : {}))
    state.requests.push(`${req.method} ${path}`)
    const m = (re: RegExp) => path.match(re)
    let g: RegExpMatchArray | null
    if (path === '/me') return state.me ? json(state.me) : json({ error: { code: 'unauthorized', message: 'sign in', requestId: 'r' } }, 401)
    if (path === '/meta') return json({ name: 'Fidma', version: 'abc1234', commit: 'abc1234def5678', buildTime: '2026-12-15T18:00:00Z', startedAt: '2026-12-15T18:10:00Z' })
    if (path === '/auth/config') return json({ localAccounts: true, providers: [] })
    if (path === '/auth/login' && req.method === 'POST') {
      if (body.password !== 'secret') return json({ error: { code: 'unauthorized', message: 'Wrong email or password', requestId: 'r' } }, 401)
      state.me = { id: id(), email: body.email, name: 'Ada', avatarUrl: '', admin: false }
      return json(state.me)
    }
    if (path === '/teams' && req.method === 'GET') return json(state.teams)
    if (path === '/teams' && req.method === 'POST') {
      const t: Team = { id: id(), name: body.name, role: 'owner', createdAt: now, updatedAt: now }
      state.teams.push(t)
      return json(t, 201)
    }
    if ((g = m(/^\/teams\/([^/]+)\/projects$/))) {
      if (req.method === 'POST') {
        const p: Project = { id: id(), teamId: g[1], name: body.name, role: 'owner', createdAt: now, updatedAt: now }
        state.projects.push(p)
        return json(p, 201)
      }
      return json(state.projects.filter((p) => p.teamId === g![1] && !p.trashedAt))
    }
    if ((g = m(/^\/projects\/([^/]+)\/files$/))) {
      if (req.method === 'POST') {
        const f = file(body.name ?? 'Untitled')
        f.projectId = g[1]
        state.files.push(f)
        return json(f, 201)
      }
      return json(state.files.filter((f) => f.projectId === g![1] && !f.trashedAt))
    }
    if ((g = m(/^\/projects\/([^/]+)$/))) {
      const p = state.projects.find((x) => x.id === g![1])
      if (!p) return notFound()
      if (req.method === 'PATCH') Object.assign(p, body)
      return json(p)
    }
    if (path === '/files/recent') return json(state.files.filter((f) => !f.trashedAt))
    if (path === '/trash') return json({ projects: state.projects.filter((p) => p.trashedAt), files: state.files.filter((f) => f.trashedAt) })
    if ((g = m(/^\/files\/([^/]+)(\/[a-z]+)?$/))) {
      const f = state.files.find((x) => x.id === g![1])
      if (!f) return notFound()
      const action = g[2]
      if (action === '/trash') f.trashedAt = now
      else if (action === '/restore') delete f.trashedAt
      else if (action === '/duplicate') {
        const copy = { ...file(`${f.name} (copy)`), projectId: f.projectId }
        state.files.push(copy)
        return json(copy, 201)
      } else if (req.method === 'PATCH') Object.assign(f, body)
      else if (req.method === 'DELETE') {
        state.files = state.files.filter((x) => x !== f)
        return new Response(null, { status: 204 })
      }
      return json(f)
    }
    return notFound()
  }
  state.client = createApiClient({ baseUrl: 'http://fidma.test/api/v1', fetch: fetch as typeof globalThis.fetch })
  return state
}
