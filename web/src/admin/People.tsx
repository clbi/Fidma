import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { throwIfError, type Schemas } from '../api/client.ts'
import { errorMessage, useApi } from '../files/api.ts'

const key = ['users'] as const

/**
 * People in the installation, and a form where an admin invites someone.
 * The invitation gives a one-time link where the person sets a password;
 * the admin passes it on (Fidma sends it by email only when SMTP is set up).
 */
export function People({ admin }: { admin: boolean }) {
  const client = useApi()
  const users = useQuery({ queryKey: key, queryFn: async () => throwIfError(await client.GET('/users', {})) })
  return (
    <section aria-label="People" className="max-w-3xl p-6">
      <h1 className="mb-4 text-xl font-semibold">People</h1>
      {admin ? <InviteForm /> : <p className="mb-4 text-sm text-slate-500">Ask an admin to invite more people.</p>}
      {users.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {users.error && <p className="text-sm text-red-600">{errorMessage(users.error)}</p>}
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {users.data?.map((u) => (
          <li key={u.id} className="px-4 py-3 text-sm">
            <span className="font-medium">{u.name}</span>
            <span className="ml-2 text-slate-500">{u.email}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function InviteForm() {
  const client = useApi()
  const qc = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [admin, setAdmin] = useState(false)
  const [copied, setCopied] = useState(false)
  const invite = useMutation({
    mutationFn: async (body: Schemas['InviteUserRequest']) => throwIfError(await client.POST('/users', { body })),
    onSuccess: () => {
      setEmail('')
      setName('')
      setAdmin(false)
      setCopied(false)
      void qc.invalidateQueries({ queryKey: key })
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    invite.mutate({ email: email.trim(), name: name.trim() || undefined, admin })
  }
  const result = invite.data
  return (
    <div className="mb-6 rounded border border-slate-200 bg-white p-4">
      <h2 className="mb-3 text-sm font-semibold">Invite someone</h2>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          Email
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-64 rounded border border-slate-300 px-2 py-1" />
        </label>
        <label className="flex flex-col gap-1">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" className="w-48 rounded border border-slate-300 px-2 py-1" />
        </label>
        <label className="flex items-center gap-1 py-1">
          <input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
          Admin
        </label>
        <button type="submit" disabled={invite.isPending} className="rounded bg-sky-600 px-3 py-1 text-white hover:bg-sky-700 disabled:opacity-50">
          Invite
        </button>
      </form>
      {invite.error && <p className="mt-2 text-sm text-red-600">{errorMessage(invite.error)}</p>}
      {result && (
        <div className="mt-3 rounded bg-sky-50 p-3 text-sm">
          <p className="mb-1">
            Send this link to <span className="font-medium">{result.user.email}</span>. They choose a password there. It works once and expires{' '}
            {new Date(result.expiresAt).toLocaleString()}.
          </p>
          <div className="flex gap-2">
            <input readOnly aria-label="Setup link" value={result.setupUrl} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs" />
            <button
              type="button"
              className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100"
              onClick={() => void navigator.clipboard?.writeText(result.setupUrl).then(() => setCopied(true))}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
