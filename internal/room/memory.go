package room

import (
	"context"
	"errors"
	"sync"
)

// ErrSeqTaken is returned by a Store when an update's seq is already stored.
var ErrSeqTaken = errors.New("room: seq already stored")

// MemoryStore keeps logs in memory. It is for development and tests: the
// content is gone when the process stops.
type MemoryStore struct {
	mu    sync.Mutex
	files map[string]*Stored
}

// NewMemoryStore returns an empty store.
func NewMemoryStore() *MemoryStore { return &MemoryStore{files: map[string]*Stored{}} }

func (m *MemoryStore) file(id string) *Stored {
	s := m.files[id]
	if s == nil {
		s = &Stored{}
		m.files[id] = s
	}
	return s
}

// Load implements Store.
func (m *MemoryStore) Load(_ context.Context, fileID string) (Stored, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.file(fileID)
	return Stored{Snapshot: s.Snapshot, SnapshotSeq: s.SnapshotSeq, Updates: append([]Update(nil), s.Updates...)}, nil
}

// Append implements Store.
func (m *MemoryStore) Append(_ context.Context, fileID string, u Update, _ string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.file(fileID)
	if u.Seq <= s.Head() {
		return ErrSeqTaken
	}
	s.Updates = append(s.Updates, u)
	return nil
}

// Compact implements Store.
func (m *MemoryStore) Compact(_ context.Context, fileID string, upTo int64, snapshot []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.file(fileID)
	if upTo <= s.SnapshotSeq || upTo > s.Head() {
		return errors.New("room: snapshot out of range")
	}
	keep := []Update{}
	for _, u := range s.Updates {
		if u.Seq > upTo {
			keep = append(keep, u)
		}
	}
	s.Snapshot, s.SnapshotSeq, s.Updates = snapshot, upTo, keep
	return nil
}
