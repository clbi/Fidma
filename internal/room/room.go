// Package room relays live edits between the people who have a file open
// (D-03). Each file is one Yjs document (ADR 0003); the server does not
// understand it. A room numbers every update, stores it through a Store
// before acknowledging it, relays it to the others, replays the log to
// people who join, relays awareness (cursors, selections) and asks an editor
// for a merged snapshot when the log grows. The wire protocol is described
// in docs/protocol/rooms.md. Rooms live in one server process.
package room

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Message types: the first byte of each binary websocket message.
const (
	MsgUpdate    byte = 0x01 // client: u32 ref + Yjs update. server: u64 seq + Yjs update
	MsgAwareness byte = 0x02 // both ways: a y-protocols awareness update
	MsgSnapshot  byte = 0x03 // client: u64 upTo + full Yjs state, in reply to MsgCompact
	MsgHello     byte = 0x05 // client, first message: JSON {clientId, since}
	MsgInit      byte = 0x10 // server: JSON {seed, readOnly, head, you, peers}; the replay follows
	MsgSynced    byte = 0x11 // server: the replay has been sent
	MsgCompact   byte = 0x12 // server: u64 upTo; reply with MsgSnapshot
	MsgLeft      byte = 0x13 // server: JSON {clientId}
	MsgSeed      byte = 0x14 // server: the seeding editor left; you seed now
	MsgAck       byte = 0x15 // server: u32 ref + u64 seq; the update is stored
	MsgJoined    byte = 0x16 // server: JSON {clientId, userId, name}; someone joined
)

// Limits.
const (
	MaxMessage    = 8 << 20
	compactAfter  = 200
	maxLogBytes   = 64 << 20
	sendQueue     = 1024
	writeDeadline = 10 * time.Second
	storeTimeout  = 10 * time.Second
)

// Close codes beyond the standard ones.
const (
	// StatusStoreFailed: an update could not be stored; reconnect and resend.
	StatusStoreFailed websocket.StatusCode = 4500
	// StatusReadOnly: a viewer sent an update.
	StatusReadOnly websocket.StatusCode = 4403
)

// Peer is who is connected.
type Peer struct {
	UserID string `json:"userId"`
	Name   string `json:"name"`
}

// peerInfo is a connection as others see it: the person and the Yjs client
// id their awareness is keyed by.
type peerInfo struct {
	ClientID uint64 `json:"clientId"`
	UserID   string `json:"userId"`
	Name     string `json:"name"`
}

func (c *conn) info() peerInfo {
	return peerInfo{ClientID: c.clientID, UserID: c.peer.UserID, Name: c.peer.Name}
}

// Update is one stored Yjs update and its place in the file's log.
type Update struct {
	Seq  int64
	Data []byte
}

// Stored is what a Store holds for a file: the latest snapshot and the
// updates after it.
type Stored struct {
	// Snapshot is the merged state up to and including SnapshotSeq; empty
	// when the file has none.
	Snapshot    []byte
	SnapshotSeq int64
	// Updates have Seq > SnapshotSeq, in ascending order without gaps.
	Updates []Update
}

// Head is the seq of the newest update.
func (s Stored) Head() int64 {
	if n := len(s.Updates); n > 0 {
		return s.Updates[n-1].Seq
	}
	return s.SnapshotSeq
}

// Store keeps a file's log. D-04 stores it in Postgres; MemoryStore is for
// development and tests.
type Store interface {
	Load(ctx context.Context, fileID string) (Stored, error)
	// Append stores update u; it must fail if u.Seq is already taken.
	Append(ctx context.Context, fileID string, u Update, userID string) error
	// Compact stores a snapshot covering every update up to upTo.
	Compact(ctx context.Context, fileID string, upTo int64, snapshot []byte) error
}

// Hub holds the open rooms.
type Hub struct {
	Store Store
	Log   *slog.Logger
	// RecheckEvery is how often an open connection's access is checked
	// again; 30 seconds when zero.
	RecheckEvery time.Duration

	mu    sync.Mutex
	rooms map[string]*room
}

// NewHub returns a hub over a store.
func NewHub(store Store, log *slog.Logger) *Hub {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Hub{Store: store, Log: log, rooms: map[string]*room{}}
}

type room struct {
	fileID string
	refs   int // guarded by Hub.mu

	mu         sync.Mutex
	loaded     bool
	snapshot   []byte
	snapSeq    int64
	tail       []Update
	head       int64
	tailBytes  int
	conns      map[*conn]bool
	compacting *conn
	seeder     *conn // fills an empty file
}

type conn struct {
	peer      Peer
	canEdit   bool
	clientID  uint64
	send      chan []byte
	awareness []byte
	closeOnce sync.Once
	done      chan struct{}
	// closeStatus and closeReason are set before done is closed by fail.
	closeStatus websocket.StatusCode
	closeReason string
}

func (c *conn) close() { c.closeOnce.Do(func() { close(c.done) }) }

func (c *conn) fail(status websocket.StatusCode, reason string) {
	c.closeOnce.Do(func() {
		c.closeStatus, c.closeReason = status, reason
		close(c.done)
	})
}

// queue sends a message, dropping a connection that can't keep up.
func (c *conn) queue(msg []byte) {
	select {
	case c.send <- msg:
	case <-c.done:
	default:
		c.fail(websocket.StatusTryAgainLater, "too slow")
	}
}

func frame(t byte, parts ...[]byte) []byte {
	n := 1
	for _, p := range parts {
		n += len(p)
	}
	b := make([]byte, 0, n)
	b = append(b, t)
	for _, p := range parts {
		b = append(b, p...)
	}
	return b
}

func frameJSON(t byte, v any) []byte {
	b, _ := json.Marshal(v)
	return frame(t, b)
}

func u64(v int64) []byte { return binary.BigEndian.AppendUint64(nil, uint64(v)) }

func updateFrame(u Update) []byte { return frame(MsgUpdate, u64(u.Seq), u.Data) }

// hello is the first client message.
type hello struct {
	// ClientID is the Yjs client id, so others can drop its awareness when it leaves.
	ClientID uint64 `json:"clientId"`
	// Since is the newest seq the client already has from this room; 0 for none.
	Since int64 `json:"since"`
}

func (h *Hub) acquire(fileID string) *room {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[fileID]
	if r == nil {
		r = &room{fileID: fileID, conns: map[*conn]bool{}}
		h.rooms[fileID] = r
	}
	r.refs++
	return r
}

// RoomCloser is implemented by a Store that wants to know when the last
// connection to a file's room closes (to save a checkpoint, D-07).
type RoomCloser interface {
	RoomClosed(fileID string)
}

func (h *Hub) release(r *room) {
	h.mu.Lock()
	r.refs--
	closed := r.refs == 0 && h.rooms[r.fileID] == r
	if closed {
		delete(h.rooms, r.fileID)
	}
	h.mu.Unlock()
	if c, ok := h.Store.(RoomCloser); ok && closed {
		c.RoomClosed(r.fileID)
	}
}

// Rooms returns the number of open rooms.
func (h *Hub) Rooms() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.rooms)
}

// join adds c to r, loading the log first if the room is new, and queues
// the init message, the replay and the others' awareness.
func (h *Hub) join(ctx context.Context, r *room, c *conn, hi hello) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := h.load(ctx, r); err != nil {
		return err
	}
	c.clientID = hi.ClientID
	seed := c.canEdit && r.head == 0 && len(r.snapshot) == 0 && r.seeder == nil
	if seed {
		r.seeder = c
	}
	peers := []peerInfo{}
	for o := range r.conns {
		peers = append(peers, o.info())
	}
	r.broadcast(nil, frameJSON(MsgJoined, c.info()))
	r.conns[c] = true
	c.queue(frameJSON(MsgInit, map[string]any{
		"seed": seed, "readOnly": !c.canEdit, "head": r.head, "you": c.info(), "peers": peers,
	}))
	if hi.Since < r.snapSeq || hi.Since > r.head {
		// The client is behind the snapshot (or from another log): send it all.
		if len(r.snapshot) > 0 {
			c.queue(updateFrame(Update{Seq: r.snapSeq, Data: r.snapshot}))
		}
		for _, u := range r.tail {
			c.queue(updateFrame(u))
		}
	} else {
		for _, u := range r.tail {
			if u.Seq > hi.Since {
				c.queue(updateFrame(u))
			}
		}
	}
	for o := range r.conns {
		if o != c && o.awareness != nil {
			c.queue(frame(MsgAwareness, o.awareness))
		}
	}
	c.queue([]byte{MsgSynced})
	return nil
}

// load reads the file's log into r unless it has it; r.mu is held.
func (h *Hub) load(ctx context.Context, r *room) error {
	if r.loaded {
		return nil
	}
	lctx, cancel := context.WithTimeout(ctx, storeTimeout)
	s, err := h.Store.Load(lctx, r.fileID)
	cancel()
	if err != nil {
		return err
	}
	r.snapshot, r.snapSeq, r.tail, r.head = s.Snapshot, s.SnapshotSeq, s.Updates, s.Head()
	r.tailBytes = 0
	for _, u := range s.Updates {
		r.tailBytes += len(u.Data)
	}
	r.loaded = true
	return nil
}

func (r *room) leave(c *conn) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.conns[c] {
		return
	}
	delete(r.conns, c)
	if r.compacting == c {
		r.compacting = nil
	}
	if r.seeder == c {
		r.seeder = nil
		if r.head == 0 && len(r.snapshot) == 0 {
			for o := range r.conns {
				if o.canEdit {
					r.seeder = o
					o.queue([]byte{MsgSeed})
					break
				}
			}
		}
	}
	if c.clientID != 0 {
		left := frameJSON(MsgLeft, map[string]any{"clientId": c.clientID})
		for o := range r.conns {
			o.queue(left)
		}
	}
}

func (r *room) broadcast(from *conn, msg []byte) {
	for o := range r.conns {
		if o != from {
			o.queue(msg)
		}
	}
}

// handle processes one client message. A returned error closes the
// connection with the status it carries.
func (h *Hub) handle(ctx context.Context, r *room, c *conn, msg []byte) *closeError {
	if len(msg) == 0 {
		return nil
	}
	t, body := msg[0], msg[1:]
	r.mu.Lock()
	defer r.mu.Unlock()
	switch t {
	case MsgUpdate:
		if !c.canEdit {
			return &closeError{StatusReadOnly, "read-only"}
		}
		if len(body) < 4 {
			return &closeError{websocket.StatusPolicyViolation, "short update"}
		}
		ref, data := body[:4], body[4:]
		if r.tailBytes+len(data) > maxLogBytes {
			return &closeError{websocket.StatusMessageTooBig, "the file log is full"}
		}
		u := Update{Seq: r.head + 1, Data: append([]byte(nil), data...)}
		sctx, cancel := context.WithTimeout(ctx, storeTimeout)
		err := h.Store.Append(sctx, r.fileID, u, c.peer.UserID)
		cancel()
		if err != nil {
			h.Log.Error("room: storing update failed", "file", r.fileID, "seq", u.Seq, "error", err)
			// Our idea of the log may be stale; reload it on the next join.
			r.loaded = false
			for o := range r.conns {
				o.fail(StatusStoreFailed, "storing failed")
			}
			return &closeError{StatusStoreFailed, "storing failed"}
		}
		r.tail = append(r.tail, u)
		r.head = u.Seq
		r.tailBytes += len(u.Data)
		c.queue(frame(MsgAck, ref, u64(u.Seq)))
		r.broadcast(c, updateFrame(u))
		if len(r.tail) > compactAfter && r.compacting == nil {
			r.compacting = c
			c.queue(frame(MsgCompact, u64(r.head)))
		}
	case MsgAwareness:
		// A connection speaks only for its own Yjs client, so nobody can
		// move or rename someone else's cursor.
		own, err := ownAwareness(body, c.clientID)
		if err != nil {
			return &closeError{websocket.StatusPolicyViolation, "malformed awareness"}
		}
		if own == nil {
			return nil
		}
		c.awareness = own
		r.broadcast(c, frame(MsgAwareness, own))
	case MsgSnapshot:
		if r.compacting != c || len(body) < 8 {
			return nil
		}
		r.compacting = nil
		upTo := int64(binary.BigEndian.Uint64(body[:8]))
		if upTo <= r.snapSeq || upTo > r.head {
			return nil
		}
		snap := append([]byte(nil), body[8:]...)
		sctx, cancel := context.WithTimeout(ctx, storeTimeout)
		err := h.Store.Compact(sctx, r.fileID, upTo, snap)
		cancel()
		if err != nil {
			h.Log.Warn("room: compaction failed", "file", r.fileID, "up_to", upTo, "error", err)
			return nil
		}
		keep := r.tail[:0:0]
		r.tailBytes = 0
		for _, u := range r.tail {
			if u.Seq > upTo {
				keep = append(keep, u)
				r.tailBytes += len(u.Data)
			}
		}
		r.tail, r.snapshot, r.snapSeq = keep, snap, upTo
	}
	return nil
}

type closeError struct {
	status websocket.StatusCode
	reason string
}

// Serve runs one connection to a file's room until it closes. The first
// message must be MsgHello.
func (h *Hub) Serve(ctx context.Context, ws *websocket.Conn, fileID string, peer Peer, canEdit bool) {
	ws.SetReadLimit(MaxMessage)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	hctx, hcancel := context.WithTimeout(ctx, 10*time.Second)
	typ, msg, err := ws.Read(hctx)
	hcancel()
	var hi hello
	if err != nil || typ != websocket.MessageBinary || len(msg) == 0 || msg[0] != MsgHello || json.Unmarshal(msg[1:], &hi) != nil {
		_ = ws.Close(websocket.StatusPolicyViolation, "expected hello")
		return
	}

	c := &conn{peer: peer, canEdit: canEdit, send: make(chan []byte, sendQueue), done: make(chan struct{})}
	r := h.acquire(fileID)
	defer h.release(r)
	if err := h.join(ctx, r, c, hi); err != nil {
		h.Log.Error("room: loading file failed", "file", fileID, "error", err)
		_ = ws.Close(websocket.StatusInternalError, "loading failed")
		return
	}
	defer r.leave(c)

	// The writer owns the end of the connection: when c is closed, from the
	// read loop or by another room member's failure, it closes the websocket
	// with c's status, which also ends the read loop below.
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		for {
			select {
			case <-ctx.Done():
				_ = ws.CloseNow()
				return
			case <-c.done:
				if c.closeStatus != 0 {
					// Messages still queued are dropped; the client resends
					// updates it has no ack for when it reconnects.
					_ = ws.Close(c.closeStatus, c.closeReason)
				} else {
					_ = ws.CloseNow()
				}
				return
			case m := <-c.send:
				wctx, wcancel := context.WithTimeout(ctx, writeDeadline)
				err := ws.Write(wctx, websocket.MessageBinary, m)
				wcancel()
				if err != nil {
					c.close()
				}
			}
		}
	}()

	for {
		typ, msg, err := ws.Read(ctx)
		if err != nil {
			break
		}
		if typ != websocket.MessageBinary {
			continue
		}
		if ce := h.handle(ctx, r, c, msg); ce != nil {
			c.fail(ce.status, ce.reason)
			break
		}
	}
	c.close()
	<-writerDone
}
