/** An in-memory files API for tests of the file browser. */
import { createApiClient } from '../api/client.ts'
import type { Schemas } from '../api/client.ts'
import type { FileInfo, Me, Project, Team } from './api.ts'

type Role = Schemas['Role']
type User = Schemas['User']

const now = '2026-12-15T12:00:00Z'

export interface FakeApi {
  client: ReturnType<typeof createApiClient>
  me: Me | null
  teams: Team[]
  projects: Project[]
  files: FileInfo[]
  requests: string[]
  /** Everyone in the installation. */
  users: User[]
  /** Direct roles, keyed by "kind/id". */
  members: Record<string, Array<{ userId: string; role: Role }>>
  links: Array<{ id: string; fileId: string; role: 'viewer' | 'commenter'; createdAt: string; expiresAt?: string }>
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
    users: [],
    members: {},
    links: [],
  }
  if (state.me) state.users.push(state.me, { id: id(), email: 'bob@example.com', name: 'Bob', avatarUrl: '' })
  state.members[`teams/${team.id}`] = state.me ? [{ userId: state.me.id, role: 'owner' }] : []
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
    if (path === '/users' && req.method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      return json(state.users.filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)))
    }
    if (path === '/users' && req.method === 'POST') {
      const u: User = { id: id(), email: body.email, name: body.email.split('@')[0], avatarUrl: '' }
      state.users.push(u)
      return json({ user: u, setupUrl: `http://fidma.test/set-password?token=${u.id}`, expiresAt: now }, 201)
    }
    if ((g = m(/^\/(teams|projects|files)\/([^/]+)\/members(?:\/([^/]+))?$/))) {
      const k = `${g[1]}/${g[2]}`
      const list = (state.members[k] ??= [])
      const userId = g[3]
      if (req.method === 'PUT') {
        const u = state.users.find((x) => x.id === userId)
        if (!u) return notFound()
        const e = list.find((x) => x.userId === userId)
        if (e) e.role = body.role
        else list.push({ userId: userId!, role: body.role })
        return json({ user: u, role: body.role, inherited: false })
      }
      if (req.method === 'DELETE') {
        state.members[k] = list.filter((x) => x.userId !== userId)
        return new Response(null, { status: 204 })
      }
      // Files inherit from their project's team, as far as tests need.
      const inherited = g[1] !== 'teams' ? (state.members[`teams/${state.teams[0].id}`] ?? []) : []
      const out = [
        ...inherited.filter((i) => !list.some((x) => x.userId === i.userId)).map((i) => ({ ...i, inherited: true, inheritedFrom: 'teams' })),
        ...list.map((x) => ({ ...x, inherited: false })),
      ]
      return json(out.map((x) => ({ user: state.users.find((u) => u.id === x.userId), role: x.role, inherited: x.inherited, ...('inheritedFrom' in x ? { inheritedFrom: x.inheritedFrom } : {}) })))
    }
    if ((g = m(/^\/files\/([^/]+)\/share-links$/))) {
      if (req.method === 'POST') {
        const hours = body.expiresInHours ?? 24
        const l = { id: id(), fileId: g[1], role: body.role, createdAt: now, ...(hours ? { expiresAt: new Date(Date.parse(now) + hours * 3600_000).toISOString() } : {}) }
        state.links.push(l)
        return json({ ...l, url: `http://fidma.test/share/tok-${l.id}` }, 201)
      }
      return json(state.links.filter((l) => l.fileId === g![1]))
    }
    if ((g = m(/^\/share-links\/([^/]+)$/))) {
      state.links = state.links.filter((l) => l.id !== g![1])
      return new Response(null, { status: 204 })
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
