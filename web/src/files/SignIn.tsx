import { useState } from 'react'
import { errorMessage, useAuthConfig, useFileActions } from './api.ts'

/** Sign-in page: local accounts by email and password, and the configured providers (F-06). */
export function SignIn() {
  const config = useAuthConfig()
  const { login } = useFileActions()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const local = config.data?.localAccounts ?? true
  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 p-4 text-slate-800">
      <div className="w-full max-w-80 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold">Sign in to Fidma</h1>
        {local && (
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              login.mutate({ email, password })
            }}
          >
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              Email
              <input
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1.5 text-base focus:border-sky-500 md:text-sm focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate-600">
              Password
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1.5 text-base focus:border-sky-500 md:text-sm focus:outline-none"
              />
            </label>
            {login.error && (
              <p role="alert" className="text-xs text-red-600">
                {errorMessage(login.error)}
              </p>
            )}
            <button
              type="submit"
              disabled={login.isPending}
              className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-60"
            >
              Sign in
            </button>
          </form>
        )}
        {(config.data?.providers ?? []).map((p) => (
          <a
            key={p.id}
            href={p.loginUrl}
            className="mt-3 block rounded border border-slate-300 px-3 py-1.5 text-center text-sm hover:bg-slate-50"
          >
            Sign in with {p.name}
          </a>
        ))}
      </div>
    </main>
  )
}
