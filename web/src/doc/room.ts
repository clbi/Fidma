/**
 * Room client (D-03): keeps a FileDoc in sync with the file's room on the
 * server over a websocket, and relays awareness (cursors, selections).
 *
 * The protocol is described in docs/protocol/rooms.md. In short: the client
 * says hello, the server replays the log and says synced, then both sides
 * send Yjs updates. The server numbers and stores each update before it
 * acknowledges it, so `pending` counts the local edits not stored yet.
 */
import * as awarenessProtocol from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { FileDoc } from './file.ts'

/** Message types: the first byte of each binary message. */
export const MSG = {
  update: 0x01,
  awareness: 0x02,
  snapshot: 0x03,
  hello: 0x05,
  init: 0x10,
  synced: 0x11,
  compact: 0x12,
  left: 0x13,
  seed: 0x14,
  ack: 0x15,
  joined: 0x16,
} as const

/** Close codes the server uses beyond the standard ones. */
export const CLOSE = {
  storeFailed: 4500,
  readOnly: 4403,
} as const

export type RoomStatus = 'connecting' | 'syncing' | 'synced' | 'offline' | 'closed'

/** A connection to the room as the server names it (not as its awareness claims). */
export interface RoomPeer {
  /** Yjs client id; the key of this connection's awareness state. */
  clientId: number
  userId: string
  name: string
}

/** The subset of WebSocket the client uses, so tests can pass a fake. */
export interface RoomSocket {
  binaryType: string
  readonly readyState: number
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: { code: number; reason: string }) => void) | null
  onerror: ((ev: unknown) => void) | null
  send(data: Uint8Array): void
  close(code?: number, reason?: string): void
}

export interface RoomOptions {
  /** Websocket URL of the room, for example roomUrl(fileId). */
  url: string
  file: FileDoc
  /** Awareness to relay; one is created on the file's Y.Doc when omitted. */
  awareness?: awarenessProtocol.Awareness
  /** Creates the socket; defaults to the browser WebSocket. */
  createSocket?: (url: string) => RoomSocket
  /** Reconnect delays in ms: first and largest. */
  minDelay?: number
  maxDelay?: number
}

export interface RoomState {
  status: RoomStatus
  /** True when this person may only view the file. */
  readOnly: boolean
  /** Local updates sent or waiting to be sent, not yet stored by the server. */
  pending: number
  /** This connection, as the server knows it; null before the first init. */
  you: RoomPeer | null
  /** The other connections to the room, in the order they joined. */
  peers: RoomPeer[]
}

/** The websocket URL of a file's room on this origin. */
export function roomUrl(fileId: string, base: { protocol: string; host: string } = window.location): string {
  const scheme = base.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${base.host}/rooms/${encodeURIComponent(fileId)}`
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function frame(type: number, ...parts: Uint8Array[]): Uint8Array {
  let length = 1
  for (const p of parts) length += p.length
  const out = new Uint8Array(length)
  out[0] = type
  let at = 1
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function u32(value: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, value)
  return b
}

function u64(value: number): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(value))
  return b
}

function readU32(b: Uint8Array, at: number): number {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at)
}

function readU64(b: Uint8Array, at: number): number {
  return Number(new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at))
}

export class RoomClient {
  readonly file: FileDoc
  readonly awareness: awarenessProtocol.Awareness
  private readonly url: string
  private readonly createSocket: (url: string) => RoomSocket
  private readonly minDelay: number
  private readonly maxDelay: number

  private socket: RoomSocket | null = null
  private state: RoomState = { status: 'closed', readOnly: false, pending: 0, you: null, peers: [] }
  private readonly listeners = new Set<(state: RoomState) => void>()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private delay: number
  private destroyed = false

  /** Newest seq this client has: every update up to it is applied. */
  private lastSeq = 0
  /** Highest clock per Yjs client that the server has stored, as far as we know. */
  private readonly serverClock = new Map<number, number>()
  /** Sent updates by ref, until acknowledged. */
  private readonly inFlight = new Map<number, Uint8Array>()
  /** Local edits made while not synced; they go out after the next sync. */
  private unsent = 0
  private nextRef = 1
  private seed = false
  /** Whether this client has synced once; the first sync sends restored edits. */
  private syncedOnce = false

  constructor(options: RoomOptions) {
    this.file = options.file
    this.url = options.url
    this.awareness = options.awareness ?? new awarenessProtocol.Awareness(options.file.ydoc)
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as RoomSocket)
    this.minDelay = options.minDelay ?? 500
    this.maxDelay = options.maxDelay ?? 15_000
    this.delay = this.minDelay
    this.file.ydoc.on('update', this.onDocUpdate)
    this.awareness.on('update', this.onAwarenessUpdate)
  }

  /** Current status; see onState. */
  get current(): RoomState {
    return this.state
  }

  /** Calls `listener` whenever the state changes. Returns an unsubscribe. */
  onState(listener: (state: RoomState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Opens the connection; it reconnects by itself until destroy. */
  connect(): void {
    if (this.destroyed || this.socket) return
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const socket = this.createSocket(this.url)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    this.setState({ status: 'connecting' })
    socket.onopen = () => {
      this.setState({ status: 'syncing' })
      const hello = { clientId: this.file.ydoc.clientID, since: this.lastSeq }
      socket.send(frame(MSG.hello, encoder.encode(JSON.stringify(hello))))
    }
    socket.onmessage = (ev) => {
      const data = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : (ev.data as Uint8Array)
      if (data instanceof Uint8Array && data.length > 0) this.onMessage(socket, data)
    }
    socket.onclose = () => this.onClose(socket)
    socket.onerror = () => {}
  }

  /** Closes for good and stops relaying. The FileDoc is left alone. */
  destroy(): void {
    this.destroyed = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.file.ydoc.off('update', this.onDocUpdate)
    this.awareness.off('update', this.onAwarenessUpdate)
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.file.ydoc.clientID], 'destroy')
    const socket = this.socket
    this.socket = null
    socket?.close(1000, 'closed')
    this.setState({ status: 'closed' })
    this.listeners.clear()
  }

  /** Drops the connection as if the network went away; it reconnects (tests, debugging). */
  disconnect(): void {
    this.socket?.close(1000, 'disconnect')
  }

  private setState(patch: Partial<RoomState>): void {
    this.state = { ...this.state, ...patch, pending: this.inFlight.size + this.unsent }
    for (const listener of this.listeners) listener(this.state)
  }

  private send(data: Uint8Array): void {
    if (this.socket && this.socket.readyState === 1) this.socket.send(data)
  }

  private noteServerState(update: Uint8Array): void {
    const sv = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(update))
    for (const [client, clock] of sv) {
      if ((this.serverClock.get(client) ?? 0) < clock) this.serverClock.set(client, clock)
    }
  }

  private serverStateVector(): Uint8Array {
    return Y.encodeStateVector(this.serverClock)
  }

  /** Whether the local doc has content the server has not stored. */
  private aheadOfServer(): boolean {
    for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(this.file.ydoc))) {
      if ((this.serverClock.get(client) ?? 0) < clock) return true
    }
    return false
  }

  private sendUpdate(update: Uint8Array): void {
    const ref = this.nextRef++ >>> 0
    this.inFlight.set(ref, update)
    this.send(frame(MSG.update, u32(ref), update))
  }

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || this.state.readOnly) return
    if (this.state.status === 'synced') this.sendUpdate(update)
    else this.unsent++
    this.setState({})
  }

  private readonly onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === this || this.state.status !== 'synced') return
    // Only this client's own state goes out; others' states that time out
    // here are dropped locally (the server relays only one's own anyway).
    const own = this.file.ydoc.clientID
    if (![...added, ...updated, ...removed].includes(own)) return
    this.send(frame(MSG.awareness, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [own])))
  }

  private onMessage(socket: RoomSocket, data: Uint8Array): void {
    if (socket !== this.socket) return
    const body = data.subarray(1)
    switch (data[0]) {
      case MSG.init: {
        const init = JSON.parse(decoder.decode(body)) as {
          seed: boolean
          readOnly: boolean
          you?: RoomPeer
          peers?: RoomPeer[]
        }
        this.seed = init.seed
        this.setState({ readOnly: init.readOnly, you: init.you ?? null, peers: init.peers ?? [] })
        break
      }
      case MSG.joined: {
        const peer = JSON.parse(decoder.decode(body)) as RoomPeer
        this.setState({ peers: [...this.state.peers.filter((p) => p.clientId !== peer.clientId), peer] })
        break
      }
      case MSG.update: {
        const seq = readU64(body, 0)
        const update = body.slice(8)
        Y.applyUpdate(this.file.ydoc, update, this)
        this.noteServerState(update)
        if (seq > this.lastSeq) this.lastSeq = seq
        break
      }
      case MSG.ack: {
        const ref = readU32(body, 0)
        const seq = readU64(body, 4)
        const update = this.inFlight.get(ref)
        if (update) {
          this.inFlight.delete(ref)
          this.noteServerState(update)
        }
        if (seq > this.lastSeq) this.lastSeq = seq
        this.setState({})
        break
      }
      case MSG.synced:
        this.onSynced()
        break
      case MSG.seed:
        this.seed = true
        if (!this.state.readOnly) this.file.initialize()
        break
      case MSG.compact: {
        if (this.state.readOnly) break
        const upTo = readU64(body, 0)
        this.send(frame(MSG.snapshot, u64(upTo), Y.encodeStateAsUpdate(this.file.ydoc)))
        break
      }
      case MSG.awareness:
        awarenessProtocol.applyAwarenessUpdate(this.awareness, body, this)
        break
      case MSG.left: {
        const { clientId } = JSON.parse(decoder.decode(body)) as { clientId: number }
        awarenessProtocol.removeAwarenessStates(this.awareness, [clientId], this)
        this.setState({ peers: this.state.peers.filter((p) => p.clientId !== clientId) })
        break
      }
    }
  }

  private onSynced(): void {
    this.delay = this.minDelay
    // Everything sent on an earlier connection without an ack, edits made
    // while offline and edits restored from local storage go out as one
    // update: what the local doc has beyond what the server has.
    const resend = this.inFlight.size > 0 || this.unsent > 0 || (!this.syncedOnce && this.aheadOfServer())
    this.inFlight.clear()
    this.unsent = 0
    this.syncedOnce = true
    this.setState({ status: 'synced' })
    if (!this.state.readOnly) {
      if (resend) this.sendUpdate(Y.encodeStateAsUpdate(this.file.ydoc, this.serverStateVector()))
      if (this.seed) this.file.initialize()
    }
    this.seed = false
    if (this.awareness.getLocalState() !== null) {
      this.send(
        frame(MSG.awareness, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.file.ydoc.clientID])),
      )
    }
    this.setState({})
  }

  private onClose(socket: RoomSocket): void {
    if (socket !== this.socket) return
    this.socket = null
    // Updates in flight may or may not be stored; they are resent after the
    // next sync (Yjs ignores what it already has).
    this.unsent += this.inFlight.size
    this.inFlight.clear()
    // Others' cursors are stale until the next sync replays them.
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.file.ydoc.clientID)
    awarenessProtocol.removeAwarenessStates(this.awareness, others, this)
    if (this.destroyed) return
    this.setState({ status: 'offline', peers: [] })
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.connect()
    }, this.delay)
    this.delay = Math.min(this.delay * 2, this.maxDelay)
  }
}
