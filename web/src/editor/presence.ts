/**
 * Presence (K-01): who else has the file open, where their pointer is, what
 * they have selected and what they see. Each person's state travels as
 * awareness through the file's room (docs/protocol/rooms.md, "People"); the
 * names come from the server, never from awareness.
 */
import type { Awareness } from 'y-protocols/awareness'
import type { Rect } from '../canvas'
import type { RoomPeer } from '../doc/room.ts'
import type { NodeId, Vec2 } from '../doc/schema.ts'

/** The awareness state of one connection; every field is optional. */
export interface PresenceState {
  page?: NodeId | null
  cursor?: Vec2 | null
  selection?: NodeId[]
  viewport?: Rect | null
  color?: string
  /** Client id of the person whose view this person follows. */
  following?: number | null
  /** When this person last changed the file's comments (K-02), in ms since the epoch. */
  commentsAt?: number
}

/** A person in the file, as shown: server name joined with their awareness. */
export interface Person {
  clientId: number
  userId: string
  name: string
  color: string
  page: NodeId | null
  cursor: Vec2 | null
  selection: readonly NodeId[]
  viewport: Rect | null
  following: number | null
  commentsAt: number
}

/** Where people come from: a RoomClient fits. */
export interface PresenceSource {
  readonly awareness: Awareness
  readonly current: { you: RoomPeer | null; peers: RoomPeer[] }
  onState(listener: () => void): () => void
}

/** Colours of people, chosen so white names on them stay readable. */
export const PERSON_COLORS = [
  '#e5484d',
  '#d6409f',
  '#8e4ec6',
  '#3e63dd',
  '#0090ff',
  '#12a594',
  '#30a46c',
  '#f76b15',
  '#a18072',
  '#e54666',
] as const

/** A stable colour for a user, so the same person has the same colour everywhere. */
export function colorFor(userId: string): string {
  let h = 2166136261
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return PERSON_COLORS[(h >>> 0) % PERSON_COLORS.length]
}

/** Initials for an avatar: the first letters of the first and last word. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  const first = [...words[0]][0] ?? ''
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? '') : ''
  return (first + last).toUpperCase()
}

const HEX = /^#[0-9a-f]{6}$/i

function isVec(v: unknown): v is Vec2 {
  return typeof v === 'object' && v !== null && Number.isFinite((v as Vec2).x) && Number.isFinite((v as Vec2).y)
}

function isRect(v: unknown): v is Rect {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Rect
  return [r.minX, r.minY, r.maxX, r.maxY].every(Number.isFinite) && r.maxX > r.minX && r.maxY > r.minY
}

/** The people besides this connection, joined with their awareness; anything malformed is left out. */
export function peopleFrom(peers: readonly RoomPeer[], states: ReadonlyMap<number, unknown>): Person[] {
  return peers.map((peer) => {
    const raw = states.get(peer.clientId)
    const s = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    return {
      clientId: peer.clientId,
      userId: peer.userId,
      name: peer.name || 'Anonymous',
      color: typeof s.color === 'string' && HEX.test(s.color) ? s.color : colorFor(peer.userId),
      page: typeof s.page === 'string' ? s.page : null,
      cursor: isVec(s.cursor) ? s.cursor : null,
      selection: Array.isArray(s.selection) ? s.selection.filter((id): id is string => typeof id === 'string').slice(0, 500) : [],
      viewport: isRect(s.viewport) ? s.viewport : null,
      following: typeof s.following === 'number' ? s.following : null,
      commentsAt: typeof s.commentsAt === 'number' ? s.commentsAt : 0,
    }
  })
}

/** Minimum time between two awareness messages of this person, in ms. */
export const PUBLISH_MS = 50

export interface PresenceSnapshot {
  you: RoomPeer | null
  youColor: string
  others: readonly Person[]
  following: number | null
}

/**
 * Presence of one open file. `publish` sets fields of this person's state
 * (sent at most every PUBLISH_MS), `snapshot` is what to draw, and
 * `follow` picks a person whose viewport the canvas tracks.
 */
export class Presence {
  private readonly source: PresenceSource
  private readonly listeners = new Set<() => void>()
  private local: PresenceState = {}
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastSent = 0
  private snap: PresenceSnapshot
  private readonly cleanups: Array<() => void> = []

  constructor(source: PresenceSource) {
    this.source = source
    this.snap = this.build(null)
    const refresh = () => this.refresh()
    source.awareness.on('change', refresh)
    this.cleanups.push(() => source.awareness.off('change', refresh))
    this.cleanups.push(source.onState(refresh))
  }

  /** This connection's Yjs client id. */
  get clientId(): number {
    return this.source.awareness.clientID
  }

  get snapshot(): PresenceSnapshot {
    return this.snap
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Sets fields of this person's state. */
  publish(patch: PresenceState): void {
    const next = { ...this.local, ...patch }
    if (JSON.stringify(next) === JSON.stringify(this.local) && this.lastSent > 0) return
    this.local = next
    if (this.timer) return
    const wait = Math.max(0, this.lastSent + PUBLISH_MS - Date.now())
    if (wait === 0) this.flush()
    else this.timer = setTimeout(() => this.flush(), wait)
  }

  /** Follows a person's viewport, or stops following with null. */
  follow(clientId: number | null): void {
    if (clientId === this.snap.following) return
    this.snap = { ...this.snap, following: clientId }
    this.emit()
  }

  /** The person being followed, if they are still here. */
  get followed(): Person | null {
    const id = this.snap.following
    return id === null ? null : (this.snap.others.find((p) => p.clientId === id) ?? null)
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer)
    for (const c of this.cleanups) c()
    this.listeners.clear()
  }

  private flush(): void {
    this.timer = null
    this.lastSent = Date.now()
    const you = this.source.current.you
    const color = you ? colorFor(you.userId) : undefined
    this.source.awareness.setLocalState({ ...this.local, ...(color ? { color } : {}) })
  }

  private build(following: number | null): PresenceSnapshot {
    const { you, peers } = this.source.current
    const own = this.source.awareness.clientID
    const others = peopleFrom(
      peers.filter((p) => p.clientId !== own),
      this.source.awareness.getStates(),
    )
    const still = following !== null && others.some((p) => p.clientId === following) ? following : null
    return { you, youColor: you ? colorFor(you.userId) : PERSON_COLORS[0], others, following: still }
  }

  private refresh(): void {
    this.snap = this.build(this.snap.following)
    this.emit()
  }

  private emit(): void {
    for (const l of this.listeners) l()
  }
}
