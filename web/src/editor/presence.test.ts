import { afterEach, describe, expect, test, vi } from 'vitest'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { RoomPeer } from '../doc/room.ts'
import { colorFor, initials, peopleFrom, Presence, PERSON_COLORS, PUBLISH_MS, type PresenceSource } from './presence.ts'

class FakeSource implements PresenceSource {
  readonly awareness = new Awareness(new Y.Doc())
  current: { you: RoomPeer | null; peers: RoomPeer[] } = { you: null, peers: [] }
  private listeners = new Set<() => void>()
  onState(l: () => void) {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  set(patch: Partial<FakeSource['current']>) {
    this.current = { ...this.current, ...patch }
    for (const l of this.listeners) l()
  }
}

afterEach(() => vi.useRealTimers())

describe('people', () => {
  test('colours are stable per user and from the palette', () => {
    expect(colorFor('u1')).toBe(colorFor('u1'))
    expect(PERSON_COLORS).toContain(colorFor('someone'))
  })

  test('initials', () => {
    expect(initials('Ada Lovelace')).toBe('AL')
    expect(initials('  bo ')).toBe('B')
    expect(initials('Åsa von Ölund')).toBe('ÅÖ')
    expect(initials('')).toBe('?')
  })

  test('names come from the server; malformed awareness is ignored', () => {
    const peers = [
      { clientId: 1, userId: 'u1', name: 'Ada' },
      { clientId: 2, userId: 'u2', name: '' },
    ]
    const states = new Map<number, unknown>([
      [1, { name: 'Mallory', page: 'p', cursor: { x: 1, y: 2 }, selection: ['a', 3], color: 'red', viewport: { minX: 0, minY: 0, maxX: 0, maxY: 5 } }],
      [3, { page: 'p' }],
    ])
    const people = peopleFrom(peers, states)
    expect(people).toHaveLength(2)
    expect(people[0]).toMatchObject({ name: 'Ada', page: 'p', cursor: { x: 1, y: 2 }, selection: ['a'], color: colorFor('u1'), viewport: null })
    expect(people[1]).toMatchObject({ name: 'Anonymous', page: null, cursor: null, selection: [] })
  })
})

describe('Presence', () => {
  test('publishes at most every PUBLISH_MS, with the colour of the user', () => {
    vi.useFakeTimers()
    const source = new FakeSource()
    source.set({ you: { clientId: source.awareness.clientID, userId: 'me', name: 'Me' } })
    const p = new Presence(source)
    const sent: unknown[] = []
    source.awareness.on('update', () => sent.push(source.awareness.getLocalState()))
    p.publish({ cursor: { x: 1, y: 1 } })
    p.publish({ cursor: { x: 2, y: 2 } })
    p.publish({ cursor: { x: 3, y: 3 } })
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(PUBLISH_MS)
    expect(sent).toHaveLength(2)
    expect(source.awareness.getLocalState()).toEqual({ cursor: { x: 3, y: 3 }, color: colorFor('me') })
    p.destroy()
  })

  test('others are listed and following ends when they leave', () => {
    const source = new FakeSource()
    const p = new Presence(source)
    const changes = vi.fn()
    p.subscribe(changes)
    source.set({ peers: [{ clientId: 42, userId: 'u', name: 'Bo' }] })
    expect(p.snapshot.others.map((o) => o.name)).toEqual(['Bo'])
    p.follow(42)
    expect(p.followed?.name).toBe('Bo')
    source.set({ peers: [] })
    expect(p.snapshot.following).toBeNull()
    expect(p.followed).toBeNull()
    expect(changes).toHaveBeenCalled()
    p.destroy()
  })
})
