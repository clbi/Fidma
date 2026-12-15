import { useEffect, useState, type FormEvent } from 'react'
import { SetupLink } from '../admin/People.tsx'
import { errorMessage, useMe } from '../files/api.ts'
import {
  givableRoles,
  linkDurations,
  mayManage,
  roleLabel,
  useMembers,
  useShareActions,
  useShareLinks,
  useUserSearch,
  type Member,
  type Role,
  type ShareTarget,
  type User,
} from './api.ts'

const kindName: Record<ShareTarget['kind'], string> = { teams: 'team', projects: 'project', files: 'file' }
const fromName: Record<string, string> = { teams: 'the team', projects: 'the project' }

const button = 'rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-50'
const primary = 'rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50'
const select = 'rounded border border-slate-300 bg-white px-1 py-1 text-xs'

/**
 * Who has access to a team, project or file, and the controls to change it:
 * add people with a role, change or remove roles, and (for files) share
 * links that give view or comment access to anyone signed in.
 */
export function ShareDialog({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const canShare = target.role === 'editor' || target.role === 'owner'
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 px-2 pt-4 sm:pt-24" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Share ${target.name}`}
        className="max-h-[85dvh] w-[28rem] max-w-full overflow-y-auto sm:max-h-[75vh] rounded-lg bg-white p-4 text-sm text-slate-800 shadow-xl"
      >
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate font-semibold">Share {target.name}</h2>
          <button type="button" aria-label="Close" className="px-1 text-slate-500 hover:text-slate-900" onClick={onClose}>
            ✕
          </button>
        </div>
        {canShare ? (
          <AddPerson target={target} />
        ) : (
          <p className="mb-3 text-xs text-slate-500">Only editors and owners can share this {kindName[target.kind]}.</p>
        )}
        <Members target={target} onLeft={onClose} />
        {target.kind === 'files' && canShare && <Links target={target} />}
        <p className="mt-4 text-xs text-slate-500">
          {target.kind === 'files'
            ? 'People with a role on the team or project also have access to this file.'
            : `Roles on this ${kindName[target.kind]} reach every ${target.kind === 'teams' ? 'project and file in it' : 'file in it'}.`}
        </p>
      </div>
    </div>
  )
}

type Pick = { kind: 'user'; user: User } | { kind: 'invite'; email: string }

const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim())

function AddPerson({ target }: { target: ShareTarget }) {
  const me = useMe()
  const admin = me.data?.admin ?? false
  const choices = givableRoles(target.role)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [picked, setPicked] = useState<Pick | null>(null)
  const [role, setRole] = useState<Role>(choices.includes('editor') ? 'editor' : 'viewer')
  const [added, setAdded] = useState<string | null>(null)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 150)
    return () => clearTimeout(t)
  }, [query])
  const users = useUserSearch(picked ? '' : debounced)
  const { setMember, invite } = useShareActions(target)
  const pending = setMember.isPending || invite.isPending
  const error = setMember.error ?? invite.error

  const suggestions: Pick[] = (users.data ?? []).slice(0, 6).map((user) => ({ kind: 'user', user }))
  const exact = (users.data ?? []).some((u) => u.email.toLowerCase() === debounced.trim().toLowerCase())
  if (admin && looksLikeEmail(debounced) && !exact && !users.isPending) suggestions.push({ kind: 'invite', email: debounced.trim() })

  const reset = () => {
    setQuery('')
    setDebounced('')
    setPicked(null)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!picked) return
    setMember.reset()
    invite.reset()
    if (picked.kind === 'user') {
      setMember.mutate(
        { userId: picked.user.id, role },
        {
          onSuccess: () => {
            setAdded(`${picked.user.name || picked.user.email} was added.`)
            reset()
          },
        },
      )
    } else {
      setAdded(null)
      invite.mutate({ email: picked.email, role }, { onSuccess: reset })
    }
  }
  return (
    <div className="mb-4">
      <form onSubmit={submit} className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          {picked ? (
            <div className="flex items-center gap-1 rounded border border-sky-500 px-2 py-1 text-xs">
              <span className="min-w-0 flex-1 truncate" aria-label="Chosen person">
                {picked.kind === 'user' ? `${picked.user.name} (${picked.user.email})` : `Invite ${picked.email}`}
              </span>
              <button type="button" aria-label="Clear" className="text-slate-500 hover:text-slate-900" onClick={reset}>
                ✕
              </button>
            </div>
          ) : (
            <input
              aria-label="Add people"
              autoFocus
              placeholder={admin ? 'Name or email' : 'Name or email of someone in Fidma'}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setAdded(null)
              }}
              className="w-full rounded border border-slate-300 px-2 py-1 text-xs focus:border-sky-500 focus:outline-none"
            />
          )}
          {!picked && debounced.trim() !== '' && (
            <ul role="listbox" aria-label="People found" className="absolute left-0 right-0 top-8 z-10 rounded border border-slate-200 bg-white py-1 shadow-lg">
              {suggestions.map((s) => (
                <li key={s.kind === 'user' ? s.user.id : 'invite'}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="block w-full truncate px-2 py-1 text-left text-xs hover:bg-slate-100"
                    onClick={() => setPicked(s)}
                  >
                    {s.kind === 'user' ? (
                      <>
                        <span className="font-medium">{s.user.name}</span> <span className="text-slate-500">{s.user.email}</span>
                      </>
                    ) : (
                      <>Invite {s.email} to Fidma</>
                    )}
                  </button>
                </li>
              ))}
              {suggestions.length === 0 && !users.isPending && (
                <li className="px-2 py-1 text-xs text-slate-500">
                  {admin ? 'Nobody found. Type a full email to invite someone new.' : 'Nobody found. Ask an admin to invite them under People.'}
                </li>
              )}
            </ul>
          )}
        </div>
        <select aria-label="Role for new person" className={select} value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {choices.map((r) => (
            <option key={r} value={r}>
              {roleLabel[r]}
            </option>
          ))}
        </select>
        <button type="submit" className={primary} disabled={!picked || pending}>
          {picked?.kind === 'invite' ? 'Invite' : 'Add'}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {errorMessage(error)}
        </p>
      )}
      {added && (
        <p role="status" className="mt-1 text-xs text-emerald-700">
          {added}
        </p>
      )}
      {invite.data && <SetupLink invitation={invite.data} what="choose a password and then find it under Recent" />}
    </div>
  )
}

function Members({ target, onLeft }: { target: ShareTarget; onLeft: () => void }) {
  const members = useMembers(target)
  const me = useMe()
  if (members.error)
    return (
      <p role="alert" className="text-xs text-red-600">
        {errorMessage(members.error)}
      </p>
    )
  if (!members.data) return <p className="text-xs text-slate-500">Loading…</p>
  return (
    <ul aria-label="People with access" className="divide-y divide-slate-100">
      {members.data.map((m) => (
        <MemberRow key={m.user.id} target={target} member={m} isMe={m.user.id === me.data?.id} onLeft={onLeft} />
      ))}
    </ul>
  )
}

function MemberRow({ target, member, isMe, onLeft }: { target: ShareTarget; member: Member; isMe: boolean; onLeft: () => void }) {
  const { setMember, removeMember } = useShareActions(target)
  const direct = !member.inherited
  const manage = direct && !isMe && mayManage(target.role, member.role)
  const error = setMember.error ?? removeMember.error
  const name = member.user.name || member.user.email
  return (
    <li className="py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">
            {name}
            {isMe && <span className="text-slate-500"> (you)</span>}
          </span>
          <span className="block truncate text-xs text-slate-500">{member.user.email}</span>
        </span>
        {manage ? (
          <>
            <select
              aria-label={`Role for ${name}`}
              className={select}
              value={member.role}
              disabled={setMember.isPending}
              onChange={(e) => setMember.mutate({ userId: member.user.id, role: e.target.value as Role })}
            >
              {givableRoles(target.role).map((r) => (
                <option key={r} value={r}>
                  {roleLabel[r]}
                </option>
              ))}
            </select>
            <button type="button" aria-label={`Remove ${name}`} className={button} disabled={removeMember.isPending} onClick={() => removeMember.mutate(member.user.id)}>
              Remove
            </button>
          </>
        ) : (
          <span className="text-right text-xs text-slate-600">
            {roleLabel[member.role]}
            {member.inherited && member.inheritedFrom && <span className="block text-slate-400">from {fromName[member.inheritedFrom]}</span>}
          </span>
        )}
        {isMe && direct && target.role !== 'owner' && (
          <button
            type="button"
            className={button}
            disabled={removeMember.isPending}
            onClick={() => removeMember.mutate(member.user.id, { onSuccess: onLeft })}
          >
            Leave
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {errorMessage(error)}
        </p>
      )}
    </li>
  )
}

function Links({ target }: { target: ShareTarget }) {
  const links = useShareLinks(target.id, true)
  const { createLink, revokeLink } = useShareActions(target)
  const [role, setRole] = useState<'viewer' | 'commenter'>('viewer')
  const [hours, setHours] = useState(24)
  const [copied, setCopied] = useState(false)
  const created = createLink.data
  return (
    <section aria-label="Share links" className="mt-4 border-t border-slate-200 pt-3">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Links</h3>
      <p className="mb-2 text-xs text-slate-500">Anyone signed in to Fidma who opens a link gets its role on this file.</p>
      <div className="flex gap-2">
        <select aria-label="Role for new link" className={select} value={role} onChange={(e) => setRole(e.target.value as 'viewer' | 'commenter')}>
          <option value="viewer">{roleLabel.viewer}</option>
          <option value="commenter">{roleLabel.commenter}</option>
        </select>
        <select aria-label="Link works for" className={select} value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {linkDurations.map((d) => (
            <option key={d.hours} value={d.hours}>
              {d.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={button}
          disabled={createLink.isPending}
          onClick={() => {
            setCopied(false)
            createLink.mutate({ role, expiresInHours: hours })
          }}
        >
          Create link
        </button>
      </div>
      {created?.url && (
        <div className="mt-2 rounded bg-sky-50 p-2">
          <p className="mb-1 text-xs">
            Copy the link now; it is only shown once. {created.expiresAt ? `It works until ${formatTime(created.expiresAt)}.` : 'It never expires.'}
          </p>
          <div className="flex gap-1">
            <input aria-label="New share link" readOnly value={created.url} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs" />
            <button type="button" className={button} onClick={() => void navigator.clipboard?.writeText(created.url ?? '').then(() => setCopied(true))}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}
      {(createLink.error ?? revokeLink.error ?? links.error) && (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {errorMessage(createLink.error ?? revokeLink.error ?? links.error)}
        </p>
      )}
      {links.data && links.data.length > 0 && (
        <ul aria-label="Active links" className="mt-2 divide-y divide-slate-100">
          {links.data.map((l) => (
            <li key={l.id} className="flex items-center gap-2 py-1 text-xs">
              <span className="flex-1">
                {roleLabel[l.role]} link, {l.expiresAt ? `expires ${formatTime(l.expiresAt)}` : 'never expires'}
              </span>
              <button type="button" className={button} disabled={revokeLink.isPending} onClick={() => revokeLink.mutate(l.id)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
