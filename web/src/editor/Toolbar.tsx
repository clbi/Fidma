import { Link, useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { useFileInfo } from '../files/api.ts'
import { ShareDialog } from '../sharing/ShareDialog.tsx'
import { NotificationBell } from '../notifications/NotificationBell.tsx'
import type { RoomState } from '../doc/room.ts'
import { Avatars } from './Avatars.tsx'
import type { Presence } from './presence.ts'
import { useEditor } from './hooks.ts'
import { formatCombo } from './shortcuts.ts'
import { useEditorState } from './store.ts'
import { tools } from './toolbar.ts'

/** What the sync badge says about the file's room. */
function syncLabel(sync: RoomState): string {
  if (sync.readOnly) return 'View only'
  switch (sync.status) {
    case 'synced':
      return sync.pending > 0 ? 'Saving…' : 'Saved'
    case 'offline':
    case 'closed':
      return sync.pending > 0 ? 'Offline, changes kept' : 'Offline'
    default:
      return 'Connecting…'
  }
}

export function Toolbar({
  fileName,
  fileId,
  sync = null,
  presence,
}: {
  fileName: string
  /** Shows the Present button (O-04) for this file. */
  fileId?: string
  sync?: RoomState | null
  presence?: Presence | null
}) {
  const { store, actions } = useEditor()
  const router = useRouter()
  const active = useEditorState(store, (s) => s.tool)
  // Files on the server (those with a room) have a name, a role and members.
  const info = useFileInfo(fileId ?? '', Boolean(fileId && sync))
  const file = sync ? info.data : undefined
  const [sharing, setSharing] = useState(false)
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-2 text-slate-100">
      <Link to="/" className="rounded px-2 py-1 text-sm font-semibold hover:bg-slate-800">
        Fidma
      </Link>
      <div role="toolbar" aria-label="Tools" className="flex items-center gap-0.5">
        {tools.map((tool) => (
          <button
            key={tool.id}
            type="button"
            aria-pressed={active === tool.id}
            title={tool.keys ? `${tool.label} (${formatCombo(tool.keys)})` : tool.label}
            onClick={() => store.set({ tool: tool.id })}
            className={`h-8 rounded px-2 text-xs ${
              active === tool.id ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            {tool.label}
          </button>
        ))}
        <button
          type="button"
          title={`Place image (${formatCombo('Mod+Shift+K')})`}
          onClick={() => actions.placeImages()}
          className="h-8 rounded px-2 text-xs text-slate-300 hover:bg-slate-800"
        >
          Image
        </button>
      </div>
      <div className="flex-1 truncate text-center text-sm text-slate-300">{file?.name ?? fileName}</div>
      <div className="flex min-w-24 items-center justify-end gap-2">
        {sync && (
          <span role="status" aria-label="Sync status" className="truncate rounded px-2 py-0.5 text-xs text-slate-400">
            {syncLabel(sync)}
          </span>
        )}
        {presence && <Avatars presence={presence} />}
        {sync && <NotificationBell tone="dark" navigate={(link) => router.history.push(link)} />}
        {file && (
          <button
            type="button"
            title="Share this file"
            onClick={() => setSharing(true)}
            className="rounded border border-slate-600 px-2 py-1 text-xs font-medium text-slate-100 hover:bg-slate-800"
          >
            Share
          </button>
        )}
        {fileId && (
          <Link
            to="/present/$fileId"
            params={{ fileId }}
            title="Present the prototype"
            className="rounded bg-sky-600 px-2 py-1 text-xs font-medium text-white hover:bg-sky-500"
          >
            ▶ Present
          </Link>
        )}
      </div>
      {sharing && file && <ShareDialog target={{ kind: 'files', id: file.id, name: file.name, role: file.role }} onClose={() => setSharing(false)} />}
    </header>
  )
}
