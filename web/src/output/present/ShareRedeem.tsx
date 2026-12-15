import { Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useApi, useMe } from '../../files/api.ts'
import { SignIn } from '../../files/SignIn.tsx'

/**
 * Opens a share link (/share/{token}): signs in if needed, redeems the link
 * for view access, then opens the prototype (with ?present=1) or the file.
 */
export function ShareRedeem({ token, present, node }: { token: string; present: boolean; node?: string }) {
  const me = useMe()
  const client = useApi()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (!me.data || started.current) return
    started.current = true
    void client.POST('/share/{token}', { params: { path: { token } } }).then((res) => {
      if (!res.data) {
        setError(res.response.status === 404 ? 'This link has been revoked or does not exist.' : 'Could not open this link.')
        return
      }
      const fileId = res.data.id
      if (present) void navigate({ to: '/present/$fileId', params: { fileId }, search: node ? { node } : {}, replace: true })
      else void navigate({ to: '/file/$fileId', params: { fileId }, replace: true })
    })
  }, [me.data, client, token, present, node, navigate])

  if (me.isLoading) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (me.data === null) return <SignIn />
  return (
    <main className="flex h-screen flex-col items-center justify-center gap-3 text-sm text-slate-600">
      {error ? (
        <>
          <p role="alert">{error}</p>
          <Link to="/" className="text-sky-600 hover:underline">
            Go to your files
          </Link>
        </>
      ) : (
        <p role="status">Opening shared file…</p>
      )}
    </main>
  )
}
