import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useApi } from '../files/api.ts'
import { describe, notificationApi, type NotificationApi } from './api.ts'
import { NotificationsStore } from './store.ts'

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(iso).toLocaleDateString()
}

export interface NotificationBellProps {
  api?: NotificationApi
  /** Opens an in-app link; defaults to a full page load. */
  navigate?: (link: string) => void
  /** dark for the editor toolbar, light for the file browser. */
  tone?: 'dark' | 'light'
  /** Which edge of the button the list lines up with. */
  align?: 'left' | 'right'
}

/** The notifications button with its unread count and list (K-03). */
export function NotificationBell({ api, navigate, tone = 'light', align = 'right' }: NotificationBellProps) {
  const client = useApi()
  const [store] = useState(() => new NotificationsStore(api ?? notificationApi(client)))
  const state = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.current,
  )
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    store.start()
    return () => store.stop()
  }, [store])

  useEffect(() => {
    if (!open) return
    void store.reload()
    void store.loadSettings()
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, store])

  const go = (link: string) => {
    setOpen(false)
    if (navigate) navigate(link)
    else window.location.assign(link)
  }

  const label = state.unread > 0 ? `Notifications, ${state.unread} unread` : 'Notifications'
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`relative flex h-8 w-8 items-center justify-center rounded ${
          tone === 'dark' ? 'text-slate-300 hover:bg-slate-800' : 'text-slate-600 hover:bg-slate-100'
        }`}
      >
        <svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
          <path d="M10 2a5 5 0 0 0-5 5v3.6L3.3 13.3A1 1 0 0 0 4.1 15h11.8a1 1 0 0 0 .8-1.7L15 10.6V7a5 5 0 0 0-5-5Zm0 16a2.5 2.5 0 0 1-2.45-2h4.9A2.5 2.5 0 0 1 10 18Z" />
        </svg>
        {state.unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-4 text-white">
            {state.unread > 99 ? '99+' : state.unread}
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} top-full z-50 mt-1 w-80 max-w-[calc(100vw-1rem)] rounded-lg border border-slate-200 bg-white text-slate-800 shadow-xl`}
        >
          <header className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <h2 className="flex-1 text-sm font-semibold">Notifications</h2>
            {state.unread > 0 && (
              <button type="button" onClick={() => void store.markRead('all')} className="text-xs text-sky-700 hover:underline">
                Mark all read
              </button>
            )}
          </header>
          <ul className="max-h-96 overflow-auto">
            {state.items.length === 0 && <li className="px-3 py-4 text-sm text-slate-500">Nothing yet</li>}
            {state.items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (!n.readAt) void store.markRead([n.id])
                    go(n.link)
                  }}
                  className={`flex w-full gap-2 border-b border-slate-100 px-3 py-2 text-left hover:bg-slate-50 ${n.readAt ? '' : 'bg-sky-50/60'}`}
                >
                  <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.readAt ? 'bg-transparent' : 'bg-sky-600'}`} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm">{describe(n)}</span>
                    {n.excerpt && <span className="line-clamp-2 text-xs text-slate-500">{n.excerpt}</span>}
                    <span className="text-[11px] text-slate-400">{ago(n.createdAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {state.settings?.emailAvailable && (
            <label className="flex items-center gap-2 border-t border-slate-200 px-3 py-2 text-xs text-slate-600">
              <input type="checkbox" checked={state.settings.email} onChange={(e) => void store.setEmail(e.target.checked)} />
              Email me what I have not read within a few minutes
            </label>
          )}
          {state.error && <p className="px-3 py-2 text-xs text-red-600">{state.error}</p>}
        </div>
      )}
    </div>
  )
}
