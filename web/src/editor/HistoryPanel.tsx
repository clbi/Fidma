// Version history of a file on the server (D-07): save a named version,
// browse checkpoints and named versions, preview one and restore it.
import { installSystems } from '../doc/systems/index.ts'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { CanvasEngine, Scene } from '../canvas'
import type { FileDoc } from '../doc/file.ts'
import * as versions from '../doc/versions.ts'
import type { FileVersion } from '../doc/versions.ts'

/** The version calls the panel makes; tests pass fakes. */
export interface VersionApi {
  listVersions(fileId: string): Promise<FileVersion[]>
  saveVersion(fileId: string, name: string): Promise<FileVersion>
  renameVersion(fileId: string, versionId: number, name: string): Promise<FileVersion>
  deleteVersion(fileId: string, versionId: number): Promise<void>
  loadVersion(fileId: string, versionId: number): Promise<FileDoc>
  restoreFromServer(file: FileDoc, fileId: string, version: FileVersion, label: string): Promise<boolean>
}

export interface HistoryPanelProps {
  file: FileDoc
  fileId: string
  readOnly?: boolean
  api?: VersionApi
}

function versionLabel(v: FileVersion): string {
  return v.name || 'Autosaved'
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function HistoryPanel({ file, fileId, readOnly = false, api = versions }: HistoryPanelProps) {
  const [list, setList] = useState<FileVersion[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<number | null>(null)

  const reload = useCallback(async () => {
    try {
      setList(await api.listVersions(fileId))
      setError(null)
    } catch (err) {
      setError(message(err))
    }
  }, [api, fileId])

  useEffect(() => {
    let cancelled = false
    api.listVersions(fileId).then(
      (found) => {
        if (!cancelled) setList(found)
      },
      (err: unknown) => {
        if (!cancelled) setError(message(err))
      },
    )
    return () => {
      cancelled = true
    }
  }, [api, fileId])

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await work()
      await reload()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    void run(async () => {
      await api.saveVersion(fileId, trimmed)
      setName('')
    })
  }

  const current = list?.find((v) => v.id === selected) ?? null

  return (
    <div className="flex flex-col text-slate-700">
      {!readOnly && (
        <form onSubmit={save} className="flex gap-1 border-b border-slate-200 p-2">
          <input
            aria-label="Version name"
            placeholder="Name this version"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
          />
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="rounded bg-slate-900 px-2 py-1 text-xs text-white disabled:opacity-40"
          >
            Save
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="px-3 py-2 text-xs text-red-600">
          {error}
        </p>
      )}
      {list === null && !error && <p className="p-3 text-xs text-slate-400">Loading versions…</p>}
      {list?.length === 0 && <p className="p-3 text-xs text-slate-400">No versions yet. Versions are saved as you edit.</p>}
      <ul aria-label="Versions" className="py-1">
        {list?.map((v) => (
          <li key={v.id}>
            <button
              type="button"
              aria-expanded={selected === v.id}
              onClick={() => setSelected(selected === v.id ? null : v.id)}
              className={`flex w-full flex-col px-3 py-1.5 text-left hover:bg-slate-100 ${selected === v.id ? 'bg-slate-100' : ''}`}
            >
              <span className={`text-xs ${v.kind === 'named' ? 'font-medium text-slate-900' : 'text-slate-600'}`}>
                {versionLabel(v)}
              </span>
              <span className="text-[11px] text-slate-400">
                {formatTime(v.createdAt)}
                {v.createdByName ? ` · ${v.createdByName}` : ''}
              </span>
            </button>
            {selected === v.id && current && (
              <VersionDetails
                key={v.id}
                version={current}
                file={file}
                fileId={fileId}
                api={api}
                readOnly={readOnly}
                busy={busy}
                run={run}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

interface DetailsProps {
  version: FileVersion
  file: FileDoc
  fileId: string
  api: VersionApi
  readOnly: boolean
  busy: boolean
  run: (work: () => Promise<unknown>) => Promise<void>
}

function VersionDetails({ version, file, fileId, api, readOnly, busy, run }: DetailsProps) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(version.name)
  const [confirming, setConfirming] = useState(false)

  const rename = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    void run(async () => {
      await api.renameVersion(fileId, version.id, trimmed)
      setRenaming(false)
    })
  }

  const restore = () =>
    void run(async () => {
      await api.restoreFromServer(file, fileId, version, `Before restoring "${versionLabel(version)}"`)
      setConfirming(false)
    })

  return (
    <div className="space-y-2 border-b border-slate-100 bg-slate-50 px-3 pb-3 pt-1">
      <VersionPreview fileId={fileId} versionId={version.id} api={api} />
      {!readOnly &&
        (renaming ? (
          <form onSubmit={rename} className="flex gap-1">
            <input
              aria-label="New version name"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
            />
            <button type="submit" disabled={busy || !name.trim()} className="rounded bg-slate-900 px-2 py-1 text-xs text-white disabled:opacity-40">
              Save
            </button>
          </form>
        ) : confirming ? (
          <div className="space-y-1">
            <p className="text-xs text-slate-600">
              Replace the file with this version? The current state is saved as a version first.
            </p>
            <div className="flex gap-1">
              <button type="button" onClick={restore} disabled={busy} className="rounded bg-sky-600 px-2 py-1 text-xs text-white disabled:opacity-40">
                Restore
              </button>
              <button type="button" onClick={() => setConfirming(false)} className="rounded px-2 py-1 text-xs hover:bg-slate-200">
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1">
            <button type="button" onClick={() => setConfirming(true)} disabled={busy} className="rounded bg-slate-900 px-2 py-1 text-xs text-white disabled:opacity-40">
              Restore this version
            </button>
            <button type="button" onClick={() => setRenaming(true)} disabled={busy} className="rounded px-2 py-1 text-xs hover:bg-slate-200">
              {version.kind === 'named' ? 'Rename' : 'Name version'}
            </button>
            {version.kind === 'named' && (
              <button
                type="button"
                onClick={() => void run(() => api.deleteVersion(fileId, version.id))}
                disabled={busy}
                className="rounded px-2 py-1 text-xs text-red-600 hover:bg-red-50"
              >
                Delete
              </button>
            )}
          </div>
        ))}
    </div>
  )
}

/** A small picture of the version's first page. */
function VersionPreview({ fileId, versionId, api }: { fileId: string; versionId: number; api: VersionApi }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | string>('loading')

  useEffect(() => {
    let cancelled = false
    let dispose = () => {}
    api.loadVersion(fileId, versionId).then(
      (doc) => {
        if (cancelled || !host.current) return
        const page = doc.pages()[0]?.id
        if (!page) {
          setState('empty')
          return
        }
        installSystems(doc)
        const scene = new Scene()
        scene.reset(doc.nodes(), doc.pages().map((p) => p.id))
        const canvas = document.createElement('canvas')
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        host.current.append(canvas)
        try {
          const engine = new CanvasEngine(canvas, { scene, pageId: page, input: false })
          const bounds = engine.pageBounds(page)
          if (bounds) engine.viewport.zoomToFit(bounds, 8)
          engine.renderNow()
          dispose = () => {
            engine.dispose()
            canvas.remove()
          }
        } catch {
          // No Canvas 2D (tests): the details still work without a picture.
          canvas.remove()
        }
        setState('ready')
      },
      (err: unknown) => {
        if (!cancelled) setState(message(err))
      },
    )
    return () => {
      cancelled = true
      dispose()
    }
  }, [api, fileId, versionId])

  return (
    <div
      ref={host}
      data-testid="version-preview"
      className="relative flex h-28 items-center justify-center overflow-hidden rounded border border-slate-200 bg-white"
    >
      {state !== 'ready' && (
        <span className="text-[11px] text-slate-400">
          {state === 'loading' ? 'Loading preview…' : state === 'empty' ? 'Empty file' : `No preview: ${state}`}
        </span>
      )}
    </div>
  )
}
