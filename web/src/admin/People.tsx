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
export function People({ admin, meId }: { admin: boolean; meId?: string }) {
  const client = useApi()
  const users = useQuery({ queryKey: key, queryFn: async () => throwIfError(await client.GET('/users', {})) })
  return (
    <section aria-label="People" className="max-w-3xl p-4 md:p-6">
      <h1 className="mb-4 text-xl font-semibold">People</h1>
      {admin ? <InviteForm /> : <p className="mb-4 text-sm text-slate-500">Ask an admin to invite more people.</p>}
      {users.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {users.error && <p className="text-sm text-red-600">{errorMessage(users.error)}</p>}
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {users.data?.map((u) => (
          <PersonRow key={u.id} user={u} manage={admin && u.id !== meId} />
        ))}
      </ul>
    </section>
  )
}

function PersonRow({ user, manage }: { user: Schemas['User']; manage: boolean }) {
  const client = useApi()
  const qc = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const path = { params: { path: { userId: user.id } } }
  const reset = useMutation({
    mutationFn: async () => throwIfError(await client.POST('/users/{userId}/password-reset', path)),
  })
  const remove = useMutation({
    mutationFn: async () => {
      const res = await client.DELETE('/users/{userId}', path)
      if (!res.response.ok) throwIfError(res)
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  })
  const setAdmin = useMutation({
    mutationFn: async (admin: boolean) => throwIfError(await client.PATCH('/users/{userId}', { ...path, body: { admin } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  })
  const error = reset.error ?? remove.error ?? setAdmin.error
  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 basis-48 truncate">
          <span className="font-medium">{user.name}</span>
          <span className="ml-2 text-slate-500">{user.email}</span>
          {user.admin && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">Admin</span>}
        </span>
        {manage && !confirming && (
          <>
            <button type="button" className="text-sky-700 hover:underline" disabled={setAdmin.isPending} onClick={() => setAdmin.mutate(!user.admin)}>
              {user.admin ? 'Remove admin' : 'Make admin'}
            </button>
            <button type="button" className="text-sky-700 hover:underline" disabled={reset.isPending} onClick={() => reset.mutate()}>
              Reset password
            </button>
            <button type="button" className="text-red-600 hover:underline" onClick={() => setConfirming(true)}>
              Remove
            </button>
          </>
        )}
        {manage && confirming && (
          <>
            <span className="text-slate-600">Remove {user.name}? They are signed out and can no longer sign in.</span>
            <button type="button" className="rounded bg-red-600 px-2 py-0.5 text-white hover:bg-red-700" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Yes, remove
            </button>
            <button type="button" className="text-slate-600 hover:underline" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </>
        )}
      </div>
      {error && <p className="mt-1 text-red-600">{errorMessage(error)}</p>}
      {reset.data && <SetupLink invitation={reset.data} what="choose a new password" />}
    </li>
  )
}

/** A one-time setup link with a copy button. */
export function SetupLink({ invitation, what }: { invitation: Schemas['Invitation']; what: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-3 rounded bg-sky-50 p-3 text-sm">
      <p className="mb-1">
        Send this link to <span className="font-medium">{invitation.user.email}</span>. They {what} there. It works once and expires{' '}
        {new Date(invitation.expiresAt).toLocaleString()}.
      </p>
      <div className="flex gap-2">
        <input readOnly aria-label="Setup link" value={invitation.setupUrl} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs" />
        <button
          type="button"
          className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100"
          onClick={() => void navigator.clipboard?.writeText(invitation.setupUrl).then(() => setCopied(true))}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}

function InviteForm() {
  const client = useApi()
  const qc = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [admin, setAdmin] = useState(false)
  const invite = useMutation({
    mutationFn: async (body: Schemas['InviteUserRequest']) => throwIfError(await client.POST('/users', { body })),
    onSuccess: () => {
      setEmail('')
      setName('')
      setAdmin(false)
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
        <label className="flex w-full flex-col gap-1 sm:w-auto">
          Email
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full rounded border sm:w-64 border-slate-300 px-2 py-1" />
        </label>
        <label className="flex w-full flex-col gap-1 sm:w-auto">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" className="w-full rounded border sm:w-48 border-slate-300 px-2 py-1" />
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
      {result && <SetupLink key={result.setupUrl} invitation={result} what="choose a password" />}
    </div>
  )
}
