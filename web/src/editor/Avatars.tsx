import { useSyncExternalStore } from 'react'
import { initials, type Presence } from './presence.ts'

/** Most avatars shown before the rest are counted as "+n". */
const MAX_SHOWN = 5

/**
 * The people in the file (K-01): one avatar per person, with this person
 * last. Clicking someone follows their view; clicking again stops.
 */
export function Avatars({ presence }: { presence: Presence }) {
  const snap = useSyncExternalStore(
    (cb) => presence.subscribe(cb),
    () => presence.snapshot,
  )
  // One avatar per user; the first connection of a user is the one followed.
  const seen = new Set<string>()
  const others = snap.others.filter((p) => {
    if (seen.has(p.userId) || p.userId === snap.you?.userId) return false
    seen.add(p.userId)
    return true
  })
  const shown = others.slice(0, MAX_SHOWN)
  const hidden = others.slice(MAX_SHOWN)
  return (
    <div role="group" aria-label="People in this file" className="flex items-center gap-1">
      {shown.map((person) => {
        const following = snap.following === person.clientId
        const label = following ? `Stop following ${person.name}` : `Follow ${person.name}`
        return (
          <button
            key={person.clientId}
            type="button"
            aria-pressed={following}
            title={label}
            aria-label={label}
            onClick={() => presence.follow(following ? null : person.clientId)}
            className={`flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold text-white ${
              following ? 'ring-2 ring-white ring-offset-2 ring-offset-slate-900' : ''
            }`}
            style={{ backgroundColor: person.color }}
          >
            {initials(person.name)}
          </button>
        )
      })}
      {hidden.length > 0 && (
        <span
          title={hidden.map((p) => p.name).join(', ')}
          className="flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-700 px-1 text-[11px] text-slate-200"
        >
          +{hidden.length}
        </span>
      )}
      {snap.you && (
        <span
          title={`${snap.you.name} (you)`}
          className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold text-white opacity-80"
          style={{ backgroundColor: snap.youColor }}
        >
          {initials(snap.you.name)}
        </span>
      )}
    </div>
  )
}
