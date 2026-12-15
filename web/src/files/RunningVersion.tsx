import { useQuery } from '@tanstack/react-query'
import { throwIfError } from '../api/client.ts'
import { useApi } from './api.ts'

const when = (iso?: string) => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/** Which build of Fidma is running: commit, build time and when it was deployed (started). */
export function RunningVersion() {
  const client = useApi()
  const meta = useQuery({ queryKey: ['meta'], queryFn: async () => throwIfError(await client.GET('/meta')), staleTime: 60_000 })
  if (!meta.data) return null
  const { version, commit, buildTime, startedAt } = meta.data
  const short = commit ? commit.slice(0, 7) : version
  return (
    <div aria-label="Running version" className="mt-2 border-t border-slate-200 px-2 pt-2 text-[11px] leading-4 text-slate-500">
      <div>
        Version{' '}
        {commit ? (
          <a href={`https://github.com/clbi/Fidma/commit/${commit}`} target="_blank" rel="noreferrer" title={commit} className="font-mono hover:underline">
            {short}
          </a>
        ) : (
          <span className="font-mono">{short}</span>
        )}
      </div>
      {buildTime && <div>Built {when(buildTime)}</div>}
      {startedAt && <div>Deployed {when(startedAt)}</div>}
    </div>
  )
}
