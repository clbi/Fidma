package room

import (
	"context"
	"errors"
)

// ErrSeeding is returned by Edit while an editor is filling a new file.
var ErrSeeding = errors.New("room: the file is being created; try again")

// ErrLogFull is returned by Edit when the file's log has no room left.
var ErrLogFull = errors.New("room: the file log is full")

// Read returns a file's stored log, as the room has it when the file is open.
// The result must not be changed.
func (h *Hub) Read(ctx context.Context, fileID string) (Stored, error) {
	r := h.acquire(fileID)
	defer h.release(r)
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := h.load(ctx, r); err != nil {
		return Stored{}, err
	}
	return r.stored(), nil
}

func (r *room) stored() Stored {
	return Stored{Snapshot: r.snapshot, SnapshotSeq: r.snapSeq, Updates: r.tail[:len(r.tail):len(r.tail)]}
}

// Edit changes a file from the server (ADR 0005): fn gets the file's log
// and returns a Yjs update, which is stored as the next update by userID
// and sent to everyone who has the file open, like an update from a
// client. No other update is stored while fn runs. An empty update stores
// nothing. Edit returns the update's seq (0 when nothing was stored).
func (h *Hub) Edit(ctx context.Context, fileID, userID string, fn func(Stored) ([]byte, error)) (int64, error) {
	r := h.acquire(fileID)
	defer h.release(r)
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := h.load(ctx, r); err != nil {
		return 0, err
	}
	if r.seeder != nil && r.head == 0 && len(r.snapshot) == 0 {
		return 0, ErrSeeding
	}
	data, err := fn(r.stored())
	if err != nil || len(data) == 0 {
		return 0, err
	}
	if r.tailBytes+len(data) > maxLogBytes {
		return 0, ErrLogFull
	}
	u := Update{Seq: r.head + 1, Data: data}
	sctx, cancel := context.WithTimeout(ctx, storeTimeout)
	err = h.Store.Append(sctx, r.fileID, u, userID)
	cancel()
	if err != nil {
		h.Log.Error("room: storing a server edit failed", "file", r.fileID, "seq", u.Seq, "error", err)
		r.loaded = false
		for o := range r.conns {
			o.fail(StatusStoreFailed, "storing failed")
		}
		return 0, err
	}
	r.tail = append(r.tail, u)
	r.head = u.Seq
	r.tailBytes += len(u.Data)
	r.broadcast(nil, updateFrame(u))
	if len(r.tail) > compactAfter && r.compacting == nil {
		for o := range r.conns {
			if o.canEdit {
				r.compacting = o
				o.queue(frame(MsgCompact, u64(r.head)))
				break
			}
		}
	}
	return u.Seq, nil
}
