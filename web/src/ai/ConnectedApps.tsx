import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { throwIfError } from '../api/client.ts'
import { useApi } from '../files/api.ts'

const key = ['oauth-grants'] as const

/** Apps the user connected to the MCP server, with a way to disconnect them (O-06). */
export function ConnectedApps() {
  const client = useApi()
  const qc = useQueryClient()
  const grants = useQuery({
    queryKey: key,
    queryFn: async () => throwIfError(await client.GET('/me/oauth-grants')).grants,
  })
  const revoke = useMutation({
    mutationFn: async (grantId: string) => {
      const res = await client.DELETE('/me/oauth-grants/{grantId}', { params: { path: { grantId } } })
      if (!res.response.ok) throw new Error('Could not disconnect the app')
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  })
  return (
    <section aria-label="Connected apps" className="p-4 md:p-6">
      <h1 className="mb-1 text-xl font-semibold">Connected apps</h1>
      <p className="mb-4 max-w-xl text-sm text-slate-500">
        AI assistants such as Claude can work with your files through Fidma&apos;s MCP server at{' '}
        <span className="font-mono">{`${window.location.origin}/mcp`}</span>. Add it as a connector in the app; it asks you here for access.
      </p>
      {grants.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {grants.data?.length === 0 && <p className="text-sm text-slate-500">No apps are connected.</p>}
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {grants.data?.map((g) => (
          <li key={g.id} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
            <span>
              <span className="font-medium">{g.clientName}</span>
              <span className="ml-2 text-slate-500">{g.scope.includes('mcp:write') ? 'can read and change files' : 'can read files'}</span>
              <span className="block text-xs text-slate-400">
                Connected {new Date(g.createdAt).toLocaleDateString()}
                {g.lastUsedAt ? `, last used ${new Date(g.lastUsedAt).toLocaleString()}` : ''}
              </span>
            </span>
            <button type="button" className="text-sm text-red-600 hover:underline" disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)}>
              Disconnect
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
