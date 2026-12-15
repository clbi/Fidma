import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { throwIfError } from '../api/client.ts'
import { errorMessage, keys, useApi } from './api.ts'

/** The token of an invitation or reset link: /set-password#token=… */
function tokenFromHash(hash: string): string {
  return new URLSearchParams(hash.replace(/^#/, '')).get('token') ?? ''
}

/** Sets a password from an invitation or reset link, then signs in (F-06). */
export function SetPassword() {
  const client = useApi()
  const qc = useQueryClient()
  const [token] = useState(() => tokenFromHash(window.location.hash))
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const set = useMutation({
    mutationFn: async () => throwIfError(await client.POST('/auth/password', { body: { token, password } })),
    onSuccess: (me) => qc.setQueryData(keys.me, me),
  })
  const mismatch = repeat !== '' && repeat !== password
  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 p-4 text-slate-800">
      <div className="w-full max-w-80 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold">Choose a password</h1>
        {set.isSuccess ? (
          <p className="mt-4 text-sm">
            Your password is set.{' '}
            <Link to="/" className="text-sky-700 underline">
              Go to your files
            </Link>
          </p>
        ) : !token ? (
          <p role="alert" className="mt-4 text-sm text-red-600">
            This link has no token. Ask for a new invitation.
          </p>
        ) : (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (!mismatch) set.mutate()
            }}
          >
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              New password (at least 12 characters)
              <input
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1.5 text-base focus:border-sky-500 md:text-sm focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              Repeat it
              <input
                type="password"
                required
                autoComplete="new-password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1.5 text-base focus:border-sky-500 md:text-sm focus:outline-none"
              />
            </label>
            {(mismatch || set.error) && (
              <p role="alert" className="text-xs text-red-600">
                {mismatch ? 'The passwords differ.' : errorMessage(set.error)}
              </p>
            )}
            <button
              type="submit"
              disabled={set.isPending || mismatch}
              className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-60"
            >
              Set password
            </button>
          </form>
        )}
      </div>
    </main>
  )
}
