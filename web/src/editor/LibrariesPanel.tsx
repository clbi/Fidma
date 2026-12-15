import { useCallback, useEffect, useState } from 'react'
import type { FileDoc } from '../doc/file.ts'
import {
  disableLibrary,
  enableLibrary,
  hasPublishableContent,
  libraryContent,
  librariesWithUpdates,
  toSnapshot,
  usesOf,
  type LibraryInfo,
} from '../doc/systems/libraries.ts'
import type { LibraryApi } from './library-api.ts'
import { useFileChanges } from './use-doc.ts'

interface Props {
  file: FileDoc
  /** The file on the server; libraries need one. */
  fileId: string
  readOnly: boolean
  libraries: LibraryApi
}

type Loaded = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; list: LibraryInfo[]; own: LibraryInfo | null }

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Publishing this file as a team library, and enabling other files' libraries (S-06). */
export function LibrariesPanel({ file, fileId, readOnly, libraries }: Props) {
  useFileChanges(file)
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [description, setDescription] = useState('')

  const refresh = useCallback(() => {
    Promise.all([libraries.list(), libraries.own(fileId)]).then(
      ([list, own]) => setLoaded({ status: 'ready', list, own }),
      (err: unknown) => setLoaded({ status: 'error', message: message(err) }),
    )
  }, [libraries, fileId])
  useEffect(refresh, [refresh])

  const run = async (what: string, action: () => Promise<void>) => {
    setBusy(what)
    setError(null)
    try {
      await action()
      refresh()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(null)
    }
  }
  const enable = (info: LibraryInfo) =>
    run(info.fileId, async () => {
      const { info: latest, content } = await libraries.get(info.fileId)
      enableLibrary(file, toSnapshot(latest, content))
    })

  if (loaded.status === 'loading') return <p className="px-3 pt-2 text-xs text-slate-400">Loading libraries…</p>
  if (loaded.status === 'error') return <p className="px-3 pt-2 text-xs text-red-600">Could not load libraries: {loaded.message}</p>

  const others = loaded.list.filter((l) => l.fileId !== fileId)
  const updates = librariesWithUpdates(file, others)
  const content = libraryContent(file, fileId)
  const canPublish = !readOnly && hasPublishableContent(content)

  return (
    <div aria-label="Team libraries">
      <h3 className="px-3 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Team libraries</h3>
      {error && (
        <p role="alert" className="px-3 pt-1 text-xs text-red-600">
          {error}
        </p>
      )}
      {updates.length > 0 && !readOnly && (
        <div role="status" className="mx-3 mt-2 rounded bg-violet-50 p-2 text-xs text-violet-900">
          {updates.length === 1 ? 'An update is available' : `${updates.length} updates are available`}
          <ul>
            {updates.map((u) => (
              <li key={u.fileId} className="mt-1 flex items-center justify-between gap-2">
                <span className="truncate" title={u.description}>
                  {u.name} v{u.version}
                </span>
                <button type="button" disabled={busy !== null} onClick={() => enable(u)} className="rounded bg-violet-600 px-2 py-0.5 text-white disabled:opacity-50">
                  Update
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="px-3 pt-2 text-xs text-slate-600">
        {loaded.own ? (
          <p>
            This file is published as a library (v{loaded.own.version}: {loaded.own.components} components, {loaded.own.styles} styles,{' '}
            {loaded.own.variables} variables).
          </p>
        ) : (
          <p className="text-slate-400">This file is not published.</p>
        )}
        {canPublish && (
          <div className="mt-1 flex flex-col gap-1">
            <input
              aria-label="What changed"
              placeholder="What changed (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="rounded border border-slate-200 px-1.5 py-0.5"
            />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  run('publish', async () => {
                    await libraries.publish(fileId, description, content)
                    setDescription('')
                  })
                }
                className="rounded bg-slate-900 px-2 py-0.5 text-white disabled:opacity-50"
              >
                {loaded.own ? 'Publish changes' : 'Publish library'}
              </button>
              {loaded.own && (
                <button type="button" disabled={busy !== null} onClick={() => run('unpublish', () => libraries.unpublish(fileId))} className="text-slate-500 hover:text-slate-800 disabled:opacity-50">
                  Unpublish
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {others.length === 0 ? (
        <p className="px-3 pt-2 text-xs text-slate-400">No other libraries are published yet.</p>
      ) : (
        <ul aria-label="Libraries" className="mt-2">
          {others.map((l) => {
            const snapshot = file.record('libraries', l.fileId)
            const uses = snapshot ? usesOf(file, l.fileId) : 0
            return (
              <li key={l.fileId} className="flex items-center gap-2 px-3 py-1 text-xs">
                <input
                  type="checkbox"
                  aria-label={`Use ${l.name}`}
                  checked={snapshot !== null}
                  disabled={readOnly || busy !== null}
                  onChange={(e) => (e.target.checked ? enable(l) : disableLibrary(file, l.fileId))}
                />
                <span className="min-w-0 flex-1 truncate" title={l.description || `Published by ${l.publishedByName}`}>
                  {l.name}
                </span>
                <span className="shrink-0 text-slate-400">
                  {l.components}c · {l.styles}s · {l.variables}v{uses > 0 ? ` · ${uses} in use` : ''}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
