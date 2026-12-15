import { afterEach, describe, expect, test, vi } from 'vitest'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as Y from 'yjs'
import { FileDoc } from './file.ts'
import { MSG, RoomClient, roomUrl, type RoomSocket } from './room.ts'

/**
 * A room server in memory that follows docs/protocol/rooms.md closely
 * enough to test the client: seeding, ordering, acks, replay since a seq,
 * awareness relay and compaction requests.
 */
class FakeRoom {
  online = true
  log: { seq: number; data: Uint8Array }[] = []
  conns = new Set<FakeSocket>()
  seeder: FakeSocket | null = null
  readOnly = false
  compactAfter = Infinity
  snapshots: { upTo: number; data: Uint8Array }[] = []
  /** Frames sent to clients, by type, for assertions. */
  sent: number[] = []

  socket = (_url: string): RoomSocket => new FakeSocket(this)

  deliver(to: FakeSocket, data: Uint8Array) {
    this.sent.push(data[0])
    queueMicrotask(() => to.onmessage?.({ data: data.slice().buffer }))
  }

  receive(from: FakeSocket, data: Uint8Array) {
    const body = data.subarray(1)
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    switch (data[0]) {
      case MSG.hello: {
        const { since, clientId } = JSON.parse(new TextDecoder().decode(body)) as { since: number; clientId: number }
        const seed = !this.readOnly && this.log.length === 0 && this.seeder === null
        if (seed) this.seeder = from
        from.peer = { clientId, userId: `u${clientId}`, name: `Person ${clientId}` }
        const peers = [...this.conns].map((o) => o.peer)
        for (const o of this.conns) this.deliver(o, json(MSG.joined, from.peer))
        this.conns.add(from)
        this.deliver(from, json(MSG.init, { seed, readOnly: this.readOnly, head: this.log.length, you: from.peer, peers }))
        for (const u of this.log) if (u.seq > since) this.deliver(from, updateFrame(u.seq, u.data))
        for (const o of this.conns) if (o !== from && o.awareness) this.deliver(from, frame(MSG.awareness, o.awareness))
        this.deliver(from, frame(MSG.synced))
        break
      }
      case MSG.update: {
        const ref = view.getUint32(0)
        const seq = this.log.length + 1
        const u = { seq, data: body.slice(4) }
        this.log.push(u)
        const ack = new Uint8Array(12)
        new DataView(ack.buffer).setUint32(0, ref)
        new DataView(ack.buffer).setBigUint64(4, BigInt(seq))
        this.deliver(from, frame(MSG.ack, ack))
        for (const o of this.conns) if (o !== from) this.deliver(o, updateFrame(seq, u.data))
        if (this.log.length >= this.compactAfter) {
          const upTo = new Uint8Array(8)
          new DataView(upTo.buffer).setBigUint64(0, BigInt(seq))
          this.deliver(from, frame(MSG.compact, upTo))
        }
        break
      }
      case MSG.awareness:
        from.awareness = body.slice()
        for (const o of this.conns) if (o !== from) this.deliver(o, frame(MSG.awareness, from.awareness))
        break
      case MSG.snapshot:
        this.snapshots.push({ upTo: Number(view.getBigUint64(0)), data: body.slice(8) })
        break
    }
  }

  drop(sock: FakeSocket) {
    if (!this.conns.delete(sock)) return
    if (this.seeder === sock) this.seeder = null
    for (const o of this.conns) this.deliver(o, json(MSG.left, { clientId: sock.peer?.clientId }))
  }
}

class FakeSocket implements RoomSocket {
  binaryType = 'blob'
  readyState = 0
  awareness: Uint8Array | null = null
  peer: { clientId: number; userId: string; name: string } | null = null
  onopen: RoomSocket['onopen'] = null
  onmessage: RoomSocket['onmessage'] = null
  onclose: RoomSocket['onclose'] = null
  onerror: RoomSocket['onerror'] = null
  private readonly room: FakeRoom
  constructor(room: FakeRoom) {
    this.room = room
    queueMicrotask(() => {
      if (!room.online) {
        this.readyState = 3
        this.onclose?.({ code: 1006, reason: '' })
        return
      }
      this.readyState = 1
      this.onopen?.({})
    })
  }
  send(data: Uint8Array) {
    if (this.readyState !== 1) throw new Error('socket not open')
    this.room.receive(this, data.slice())
  }
  close(code = 1000, reason = '') {
    if (this.readyState === 3) return
    this.readyState = 3
    this.room.drop(this)
    queueMicrotask(() => this.onclose?.({ code, reason }))
  }
}

function frame(type: number, ...parts: Uint8Array[]) {
  const out = new Uint8Array(1 + parts.reduce((n, p) => n + p.length, 0))
  out[0] = type
  let at = 1
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
function json(type: number, v: unknown) {
  return frame(type, new TextEncoder().encode(JSON.stringify(v)))
}
function updateFrame(seq: number, data: Uint8Array) {
  const s = new Uint8Array(8)
  new DataView(s.buffer).setBigUint64(0, BigInt(seq))
  return frame(MSG.update, s, data)
}

const clients: RoomClient[] = []
afterEach(() => {
  for (const c of clients.splice(0)) c.destroy()
  vi.useRealTimers()
})

function client(room: FakeRoom, file = new FileDoc()) {
  const c = new RoomClient({ url: 'ws://test/rooms/f', file, createSocket: room.socket, minDelay: 5, maxDelay: 20 })
  clients.push(c)
  c.connect()
  return c
}

async function settle(ms = 30) {
  await new Promise((r) => setTimeout(r, ms))
}

describe('room client', () => {
  test('roomUrl', () => {
    expect(roomUrl('abc', { protocol: 'https:', host: 'fidma.example' })).toBe('wss://fidma.example/rooms/abc')
    expect(roomUrl('abc', { protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/rooms/abc')
  })

  test('the first editor seeds the file, the second gets it', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    expect(a.current.status).toBe('synced')
    expect(a.file.pages()).toHaveLength(1)
    const b = client(room)
    await settle()
    expect(b.file.pages().map((p) => p.id)).toEqual(a.file.pages().map((p) => p.id))
    expect(a.current.pending).toBe(0)
  })

  test('edits flow both ways and are acknowledged', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    const b = client(room)
    await settle()
    const page = a.file.pages()[0].id
    const rect = a.file.addNode('rectangle', { parentId: page }, { name: 'from a' })
    expect(a.current.pending).toBe(1)
    await settle()
    expect(a.current.pending).toBe(0)
    expect(b.file.node(rect.id)?.name).toBe('from a')
    b.file.update<'rectangle'>(rect.id, { name: 'from b' })
    await settle()
    expect(a.file.node(rect.id)?.name).toBe('from b')
  })

  test('offline edits are sent after reconnecting', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    const b = client(room)
    await settle()
    const page = a.file.pages()[0].id

    room.online = false
    a.disconnect()
    await settle()
    expect(a.current.status).not.toBe('synced')
    const rect = a.file.addNode('rectangle', { parentId: page }, { name: 'offline' })
    a.file.remove(rect.id)
    const kept = a.file.addNode('ellipse', { parentId: page }, { name: 'kept' })
    expect(a.current.pending).toBeGreaterThan(0)

    room.online = true
    await settle(100)
    expect(a.current.status).toBe('synced')
    expect(a.current.pending).toBe(0)
    expect(b.file.has(rect.id)).toBe(false)
    expect(b.file.node(kept.id)?.name).toBe('kept')
  })

  test('a reconnect catches up with what was missed', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    const b = client(room)
    await settle()
    const page = a.file.pages()[0].id
    a.file.addNode('rectangle', { parentId: page })
    await settle()

    b.disconnect()
    await settle(2)
    a.file.addNode('rectangle', { parentId: page }, { name: 'missed' })
    await settle(100)
    expect(b.current.status).toBe('synced')
    expect(b.file.children(page).map((n) => n.name)).toContain('missed')
  })

  test('local content restored from storage is sent on first sync', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    const restored = FileDoc.fromUpdate(a.file.encode())
    const page = restored.pages()[0].id
    const rect = restored.addNode('rectangle', { parentId: page }, { name: 'restored' })
    const b = client(room, restored)
    await settle()
    expect(b.current.pending).toBe(0)
    expect(a.file.node(rect.id)?.name).toBe('restored')
  })

  test('answers a compaction request with a snapshot', async () => {
    const room = new FakeRoom()
    room.compactAfter = 2
    const a = client(room)
    await settle()
    a.file.addNode('rectangle', { parentId: a.file.pages()[0].id })
    await settle()
    expect(room.snapshots).toHaveLength(1)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, room.snapshots[0].data)
    expect(new FileDoc(doc).pages()).toHaveLength(1)
    expect(room.snapshots[0].upTo).toBe(2)
  })

  test('a viewer does not send edits', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    room.readOnly = true
    const v = client(room)
    await settle()
    expect(v.current.readOnly).toBe(true)
    const before = room.log.length
    v.file.addPage()
    await settle()
    expect(room.log.length).toBe(before)
    expect(v.current.pending).toBe(0)
    expect(a.file.pages()).toHaveLength(1)
  })

  test('awareness is relayed', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    const b = client(room)
    await settle()
    a.awareness.setLocalStateField('user', { name: 'Ada' })
    await settle()
    const state = b.awareness.getStates().get(a.file.ydoc.clientID)
    expect(state).toEqual({ user: { name: 'Ada' } })
  })

  test('the server names the people in the room', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    expect(a.current.you?.clientId).toBe(a.file.ydoc.clientID)
    expect(a.current.peers).toEqual([])
    const b = client(room)
    await settle()
    const id = b.file.ydoc.clientID
    expect(b.current.peers.map((p) => p.clientId)).toEqual([a.file.ydoc.clientID])
    expect(a.current.peers).toEqual([{ clientId: id, userId: `u${id}`, name: `Person ${id}` }])
    b.destroy()
    await settle()
    expect(a.current.peers).toEqual([])
  })

  test('only the own awareness state is sent', async () => {
    const room = new FakeRoom()
    const a = client(room)
    await settle()
    const b = client(room)
    await settle()
    a.awareness.setLocalStateField('cursor', { x: 1, y: 2 })
    await settle()
    const sent = room.sent.length
    // b times out a's state locally; that must not go back to the room.
    awarenessProtocol.removeAwarenessStates(b.awareness, [a.file.ydoc.clientID], 'timeout')
    await settle()
    expect(room.sent.length).toBe(sent)
  })
})
