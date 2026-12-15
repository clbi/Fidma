import { ConnectedApps } from '../ai/ConnectedApps.tsx'
import { People } from '../admin/People.tsx'
import { Settings } from '../admin/Settings.tsx'
import { Link, useRouter } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import {
  errorMessage,
  thumbnailUrl,
  useFileActions,
  useMe,
  useProject,
  useProjectFiles,
  useProjects,
  useRecentFiles,
  useTeams,
  useTrash,
  type FileInfo,
  type Project,
  type Team,
} from './api.ts'
import { SignIn } from './SignIn.tsx'
import { RunningVersion } from './RunningVersion.tsx'
import { NotificationBell } from '../notifications/NotificationBell.tsx'
import { ShareDialog } from '../sharing/ShareDialog.tsx'
import { useNarrow } from '../ui/media.ts'

export type BrowserView = { kind: 'recent' } | { kind: 'project'; projectId: string } | { kind: 'trash' } | { kind: 'apps' } | { kind: 'people' } | { kind: 'settings' }

/** The file browser (E-02): recent files, teams and their projects, and the trash. */
export function FileBrowser({ view = { kind: 'recent' } }: { view?: BrowserView }) {
  const me = useMe()
  const narrow = useNarrow()
  const [navOpen, setNavOpen] = useState(false)
  const router = useRouter()
  if (me.isPending) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (me.data === null) return <SignIn />
  const sidebar = <Sidebar view={view} name={me.data?.name ?? ''} admin={me.data?.admin ?? false} bell={!narrow} />
  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-800 md:flex-row">
      {narrow ? (
        <>
          <div className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-2">
            <button
              type="button"
              aria-label="Menu"
              aria-expanded={navOpen}
              className="flex h-10 w-10 items-center justify-center rounded text-xl text-slate-700 hover:bg-slate-100"
              onClick={() => setNavOpen(true)}
            >
              ☰
            </button>
            <span className="flex-1 text-lg font-semibold">Fidma</span>
            <NotificationBell navigate={(link) => router.history.push(link)} />
          </div>
          {navOpen && (
            <div className="fixed inset-0 z-40 flex">
              {/* A tap on a link or beside the menu closes it. */}
              <div className="flex h-full max-w-[85vw] overflow-y-auto shadow-xl" onClick={(e) => (e.target as HTMLElement).closest('a') && setNavOpen(false)}>
                {sidebar}
              </div>
              <button type="button" aria-label="Close menu" className="flex-1 bg-slate-900/40" onClick={() => setNavOpen(false)} />
            </div>
          )}
        </>
      ) : (
        sidebar
      )}
      <main className="min-w-0 flex-1">
        {view.kind === 'recent' && <RecentView />}
        {view.kind === 'project' && <ProjectView key={view.projectId} projectId={view.projectId} />}
        {view.kind === 'trash' && <TrashView />}
        {view.kind === 'apps' && <ConnectedApps />}
        {view.kind === 'people' && <People admin={me.data?.admin ?? false} meId={me.data?.id} />}
        {view.kind === 'settings' && <Settings admin={me.data?.admin ?? false} />}
      </main>
    </div>
  )
}

const navItem = (active: boolean) =>
  `block truncate rounded px-2 py-2 text-sm md:py-1 ${active ? 'bg-sky-100 text-slate-900' : 'text-slate-700 hover:bg-slate-100'}`

function Sidebar({ view, name, admin, bell }: { view: BrowserView; name: string; admin: boolean; bell: boolean }) {
  const teams = useTeams()
  const { createTeam, logout } = useFileActions()
  const router = useRouter()
  const [adding, setAdding] = useState(false)
  return (
    <nav aria-label="Browse" className="flex min-h-full w-60 shrink-0 flex-col gap-1 border-r border-slate-200 bg-white p-3 md:min-h-0">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-lg font-semibold">Fidma</span>
        <span className="flex items-center gap-1">
          {bell && <NotificationBell align="left" navigate={(link) => router.history.push(link)} />}
          <button type="button" className="text-xs text-slate-500 hover:text-slate-800" onClick={() => logout.mutate()} title={`Signed in as ${name}`}>
            Sign out
          </button>
        </span>
      </div>
      <Link to="/" className={navItem(view.kind === 'recent')}>
        Recent
      </Link>
      <Link to="/file/$fileId" params={{ fileId: 'scratch' }} className={navItem(false)}>
        Scratch file (this browser)
      </Link>
      <div className="mt-3 flex items-center justify-between px-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Teams</h2>
        <button type="button" aria-label="New team" title="New team" className="text-slate-500 hover:text-slate-900" onClick={() => setAdding(true)}>
          +
        </button>
      </div>
      {adding && (
        <NameInput
          label="Team name"
          onDone={(n) => {
            setAdding(false)
            if (n) createTeam.mutate(n)
          }}
        />
      )}
      {teams.data?.map((team) => <TeamNav key={team.id} team={team} view={view} />)}
      <div className="flex-1" />
      <Link to="/people" className={navItem(view.kind === 'people')}>
        People
      </Link>
      {admin && (
        <Link to="/settings" className={navItem(view.kind === 'settings')}>
          Settings
        </Link>
      )}
      <Link to="/apps" className={navItem(view.kind === 'apps')}>
        Connected apps
      </Link>
      <Link to="/trash" className={navItem(view.kind === 'trash')}>
        Trash
      </Link>
      <RunningVersion />
    </nav>
  )
}

function TeamNav({ team, view }: { team: Team; view: BrowserView }) {
  const projects = useProjects(team.id)
  const { createProject } = useFileActions()
  const [adding, setAdding] = useState(false)
  const [sharing, setSharing] = useState(false)
  const canEdit = team.role === 'editor' || team.role === 'owner'
  return (
    <section aria-label={team.name} className="mt-1">
      <div className="group flex items-center gap-1 px-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{team.name}</span>
        <button
          type="button"
          aria-label={`Share ${team.name}`}
          title="Share team"
          className="text-xs text-slate-400 hover:text-slate-900"
          onClick={() => setSharing(true)}
        >
          Share
        </button>
        {canEdit && (
          <button type="button" aria-label={`New project in ${team.name}`} title="New project" className="text-slate-500 hover:text-slate-900" onClick={() => setAdding(true)}>
            +
          </button>
        )}
      </div>
      {sharing && <ShareDialog target={{ kind: 'teams', id: team.id, name: team.name, role: team.role }} onClose={() => setSharing(false)} />}
      <ul className="ml-2">
        {projects.data?.map((p) => (
          <li key={p.id}>
            <Link to="/project/$projectId" params={{ projectId: p.id }} className={navItem(view.kind === 'project' && view.projectId === p.id)}>
              {p.name}
            </Link>
          </li>
        ))}
      </ul>
      {adding && (
        <NameInput
          label="Project name"
          onDone={(n) => {
            setAdding(false)
            if (n) createProject.mutate({ teamId: team.id, name: n })
          }}
        />
      )}
    </section>
  )
}

function Header({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-3 md:gap-3 md:px-6">
      <h1 className="min-w-0 flex-1 basis-40 truncate text-lg font-semibold">{title}</h1>
      {children}
    </header>
  )
}

function RecentView() {
  const files = useRecentFiles()
  return (
    <>
      <Header title="Recent files" />
      <FileGrid files={files.data} error={files.error} empty="No files yet. Open a project to create one." />
    </>
  )
}

function ProjectView({ projectId }: { projectId: string }) {
  const project = useProject(projectId)
  const files = useProjectFiles(projectId)
  const { createFile, renameProject, trashProject } = useFileActions()
  const [renaming, setRenaming] = useState(false)
  const [sharing, setSharing] = useState(false)
  const p = project.data
  const canEdit = p?.role === 'editor' || p?.role === 'owner'
  return (
    <>
      <Header title={p?.name ?? 'Project'}>
        {p && !p.trashedAt && (
          <button type="button" className={smallButton} onClick={() => setSharing(true)}>
            Share
          </button>
        )}
        {canEdit && (
          <>
            <button type="button" className={smallButton} onClick={() => setRenaming(true)}>
              Rename
            </button>
            <button type="button" className={smallButton} onClick={() => trashProject.mutate(projectId)}>
              Move to trash
            </button>
            <button
              type="button"
              className="rounded bg-sky-600 px-3 py-1 text-sm font-medium text-white hover:bg-sky-700"
              onClick={() => createFile.mutate({ projectId })}
            >
              New file
            </button>
          </>
        )}
      </Header>
      {sharing && p && <ShareDialog target={{ kind: 'projects', id: p.id, name: p.name, role: p.role }} onClose={() => setSharing(false)} />}
      {renaming && p && (
        <div className="px-4 pt-3 md:px-6">
          <NameInput
            label="Project name"
            initial={p.name}
            onDone={(n) => {
              setRenaming(false)
              if (n && n !== p.name) renameProject.mutate({ projectId, name: n })
            }}
          />
        </div>
      )}
      {p?.trashedAt && <p className="px-4 pt-3 text-sm text-amber-700 md:px-6">This project is in the trash.</p>}
      <FileGrid files={files.data} error={files.error ?? project.error} empty="No files in this project yet." />
    </>
  )
}

function TrashView() {
  const trash = useTrash()
  const { restoreFile, deleteFile, restoreProject, deleteProject } = useFileActions()
  const rows: Array<{ id: string; name: string; kind: string; restore: () => void; remove: () => void }> = [
    ...(trash.data?.projects ?? []).map((p: Project) => ({
      id: p.id,
      name: p.name,
      kind: 'Project',
      restore: () => restoreProject.mutate(p.id),
      remove: () => deleteProject.mutate(p.id),
    })),
    ...(trash.data?.files ?? []).map((f: FileInfo) => ({
      id: f.id,
      name: f.name,
      kind: 'File',
      restore: () => restoreFile.mutate(f.id),
      remove: () => deleteFile.mutate(f.id),
    })),
  ]
  return (
    <>
      <Header title="Trash" />
      {trash.error && <ErrorText error={trash.error} />}
      {rows.length === 0 && !trash.isPending ? (
        <p className="p-6 text-sm text-slate-500">The trash is empty.</p>
      ) : (
        <ul aria-label="Trash" className="divide-y divide-slate-200 p-4 md:p-6">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-sm md:gap-3">
              <span className="w-14 text-xs text-slate-500">{r.kind}</span>
              <span className="min-w-0 flex-1 basis-32 truncate">{r.name}</span>
              <button type="button" className={smallButton} onClick={r.restore}>
                Restore
              </button>
              <ConfirmButton label={`Delete ${r.name} forever`} onConfirm={r.remove}>
                Delete forever
              </ConfirmButton>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const smallButton = 'rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100'

function FileGrid({ files, error, empty }: { files: FileInfo[] | undefined; error: unknown; empty: string }) {
  if (error) return <ErrorText error={error} />
  if (!files) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (files.length === 0) return <p className="p-6 text-sm text-slate-500">{empty}</p>
  return (
    <ul aria-label="Files" className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] sm:gap-4 sm:p-6">
      {files.map((f) => (
        <FileCard key={f.id} file={f} />
      ))}
    </ul>
  )
}

function FileCard({ file }: { file: FileInfo }) {
  const { updateFile, duplicateFile, trashFile } = useFileActions()
  const [menu, setMenu] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [moving, setMoving] = useState(false)
  const [sharing, setSharing] = useState(false)
  const canEdit = file.role === 'editor' || file.role === 'owner'
  return (
    <li className="relative rounded-lg border border-slate-200 bg-white hover:border-sky-500">
      <Link to="/file/$fileId" params={{ fileId: file.id }} className="block p-3">
        <div className="flex h-28 items-center justify-center overflow-hidden rounded bg-slate-100">
          {file.hasThumbnail && <img src={thumbnailUrl(file)} alt="" className="max-h-full max-w-full object-contain" />}
        </div>
        {!renaming && <p className="mt-2 truncate text-sm font-medium">{file.name}</p>}
        <p className="text-xs text-slate-500">Edited {relativeTime(file.editedAt ?? file.updatedAt)}</p>
      </Link>
      {renaming && (
        <div className="px-3 pb-3">
          <NameInput
            label="File name"
            initial={file.name}
            onDone={(n) => {
              setRenaming(false)
              if (n && n !== file.name) updateFile.mutate({ fileId: file.id, name: n })
            }}
          />
        </div>
      )}
      {moving && <MoveFile file={file} onDone={() => setMoving(false)} />}
      {sharing && <ShareDialog target={{ kind: 'files', id: file.id, name: file.name, role: file.role }} onClose={() => setSharing(false)} />}
      {canEdit && (
        <button
          type="button"
          aria-label={`Actions for ${file.name}`}
          aria-expanded={menu}
          className="absolute right-2 top-2 rounded bg-white/90 px-2 py-0.5 text-base text-slate-600 shadow-sm hover:bg-white md:px-1.5 md:py-0 md:text-sm"
          onClick={() => setMenu(!menu)}
        >
          ⋯
        </button>
      )}
      {menu && (
        <div role="menu" className="absolute right-2 top-9 z-10 w-40 rounded border border-slate-200 bg-white py-1 text-sm shadow-lg">
          {(
            [
              ['Share…', () => setSharing(true)],
              ['Rename', () => setRenaming(true)],
              ['Duplicate', () => duplicateFile.mutate(file.id)],
              ['Move to project…', () => setMoving(true)],
              ['Move to trash', () => trashFile.mutate(file.id)],
            ] as Array<[string, () => void]>
          ).map(([label, run]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              className="block w-full px-3 py-2 text-left hover:bg-slate-100 md:py-1"
              onClick={() => {
                setMenu(false)
                run()
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </li>
  )
}

function MoveFile({ file, onDone }: { file: FileInfo; onDone: () => void }) {
  const projects = useProjects(file.teamId)
  const { updateFile } = useFileActions()
  return (
    <div className="px-3 pb-3">
      <select
        aria-label="Move to project"
        className="w-full rounded border border-slate-300 px-1 py-1 text-xs"
        value={file.projectId}
        onChange={(e) => {
          if (e.target.value !== file.projectId) updateFile.mutate({ fileId: file.id, projectId: e.target.value })
          onDone()
        }}
        onBlur={onDone}
      >
        {projects.data?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  )
}

function NameInput({ label, initial = '', onDone }: { label: string; initial?: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial)
  const [done, setDone] = useState(false)
  const finish = (name: string | null) => {
    if (done) return
    setDone(true)
    onDone(name?.trim() || null)
  }
  return (
    <input
      aria-label={label}
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(value)
        if (e.key === 'Escape') finish(null)
      }}
      className="w-full rounded border border-sky-500 px-2 py-1 text-sm focus:outline-none"
    />
  )
}

function ConfirmButton({ label, onConfirm, children }: { label: string; onConfirm: () => void; children: ReactNode }) {
  const [asking, setAsking] = useState(false)
  if (!asking)
    return (
      <button type="button" aria-label={label} className={`${smallButton} text-red-700`} onClick={() => setAsking(true)}>
        {children}
      </button>
    )
  return (
    <span className="flex gap-1">
      <button type="button" className={`${smallButton} border-red-600 bg-red-600 text-white hover:bg-red-700`} onClick={onConfirm}>
        Confirm
      </button>
      <button type="button" className={smallButton} onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  )
}

function ErrorText({ error }: { error: unknown }) {
  return (
    <p role="alert" className="p-6 text-sm text-red-600">
      {errorMessage(error)}
    </p>
  )
}

/** "3 minutes ago" from an ISO time. */
function relativeTime(iso: string, now = Date.now()): string {
  const s = Math.round((now - new Date(iso).getTime()) / 1000)
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (s < 60) return rtf.format(-s, 'second')
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute')
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour')
  if (s < 86400 * 30) return rtf.format(-Math.round(s / 86400), 'day')
  return new Date(iso).toLocaleDateString()
}
