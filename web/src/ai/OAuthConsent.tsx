import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useApi, useMe } from '../files/api.ts'
import { SignIn } from '../files/SignIn.tsx'
import type { AuthorizeParams } from './oauth.ts'

/**
 * The consent page of the OAuth flow (/oauth/authorize, O-06): an MCP
 * client such as Claude asks for access to the user's files.
 */
export function OAuthConsent({ params, go = (url) => window.location.assign(url) }: { params: AuthorizeParams; go?: (url: string) => void }) {
  const me = useMe()
  const client = useApi()
  const [busy, setBusy] = useState(false)
  const info = useQuery({
    queryKey: ['oauth-authorize', params],
    enabled: !!me.data,
    retry: false,
    queryFn: async () => {
      const res = await client.GET('/oauth/authorize', { params: { query: params } as never })
      if (!res.data) throw new Error(res.error?.error.message ?? 'This request is not valid.')
      return res.data
    },
  })

  if (me.isPending) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (me.data === null) return <SignIn />

  const decide = async (approve: boolean) => {
    setBusy(true)
    const res = await client.POST('/oauth/authorize', { body: { ...params, approve } })
    if (res.data) go(res.data.redirect)
    else setBusy(false)
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-800">
      <section aria-label="Connect an app" className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        {info.isPending && <p className="text-sm text-slate-500">Checking the request…</p>}
        {info.isError && (
          <>
            <h1 className="mb-2 text-lg font-semibold">This app cannot connect</h1>
            <p role="alert" className="text-sm text-slate-600">
              {info.error.message}
            </p>
          </>
        )}
        {info.data && info.data.error && (
          <>
            <h1 className="mb-2 text-lg font-semibold">This app cannot connect</h1>
            <p role="alert" className="mb-4 text-sm text-slate-600">
              {info.data.error}
            </p>
            <button type="button" className="rounded bg-slate-200 px-3 py-1.5 text-sm" onClick={() => go(info.data.redirect!)}>
              Back to the app
            </button>
          </>
        )}
        {info.data && !info.data.error && (
          <>
            <h1 className="mb-1 text-lg font-semibold">Connect {info.data.clientName} to Fidma?</h1>
            <p className="mb-4 text-sm text-slate-500">
              {info.data.clientHost ? `Verified by ${info.data.clientHost}. ` : ''}It will act as you ({me.data?.email}).
            </p>
            <p className="mb-2 text-sm">It will be able to:</p>
            <ul className="mb-4 list-disc pl-5 text-sm text-slate-700">
              <li>see your files, their pages and layers, and comments</li>
              {info.data.write && <li>create, change and delete layers, and comment, in files you can edit</li>}
            </ul>
            <p className="mb-4 text-xs text-slate-500">
              You will be sent back to <span className="font-mono">{info.data.redirectHost}</span>. You can disconnect the app at any time under
              Connected apps.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} className="rounded px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-100" onClick={() => void decide(false)}>
                Deny
              </button>
              <button type="button" disabled={busy} className="rounded bg-sky-600 px-3 py-1.5 text-sm text-white hover:bg-sky-700" onClick={() => void decide(true)}>
                Allow
              </button>
            </div>
          </>
        )}
      </section>
    </main>
  )
}
