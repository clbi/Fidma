package room

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/db/dbq"
)

// PGStore keeps file logs in Postgres (D-04): updates in file_updates,
// written before the room acknowledges them, and compaction snapshots in
// file_snapshots. Loading a file reads its latest compaction snapshot and
// the updates after it.
type PGStore struct {
	pool *pgxpool.Pool
	// Log reports failed checkpoints; nil discards.
	Log *slog.Logger
	// CheckpointEvery is how long a file is edited before a checkpoint is
	// saved (D-07); 30 minutes when zero.
	CheckpointEvery time.Duration
	// Now is the clock; time.Now when nil (tests set it).
	Now func() time.Time

	mu          sync.Mutex
	checkpoints map[uuid.UUID]*checkpointState
}

// checkpointState is what the store knows about a file's last checkpoint.
type checkpointState struct {
	seq     int64     // up_to_seq of the last checkpoint
	at      time.Time // when it was saved, or when editing started without one
	running bool
}

// NewPGStore returns a store over a pool.
func NewPGStore(pool *pgxpool.Pool) *PGStore {
	return &PGStore{pool: pool, checkpoints: map[uuid.UUID]*checkpointState{}}
}

// Load implements Store.
func (s *PGStore) Load(ctx context.Context, fileID string) (Stored, error) {
	id, err := uuid.Parse(fileID)
	if err != nil {
		return Stored{}, err
	}
	var out Stored
	// One snapshot of the database, so a compaction in between cannot leave
	// a gap between the snapshot and the updates.
	err = pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		out, err = loadLog(ctx, dbq.New(tx), id)
		return err
	})
	return out, err
}

// loadLog reads the latest compaction snapshot and the updates after it.
func loadLog(ctx context.Context, q *dbq.Queries, id uuid.UUID) (Stored, error) {
	var out Stored
	snap, err := q.LatestFileSnapshot(ctx, id)
	switch {
	case err == nil:
		out.Snapshot, out.SnapshotSeq = snap.Data, snap.UpToSeq
	case errors.Is(err, pgx.ErrNoRows):
	default:
		return out, err
	}
	rows, err := q.ListFileUpdatesAfter(ctx, dbq.ListFileUpdatesAfterParams{FileID: id, Seq: out.SnapshotSeq})
	if err != nil {
		return out, err
	}
	out.Updates = make([]Update, 0, len(rows))
	for i, r := range rows {
		if r.Seq != out.SnapshotSeq+int64(i)+1 {
			return out, fmt.Errorf("room: file %s log has a gap before seq %d", id, r.Seq)
		}
		out.Updates = append(out.Updates, Update{Seq: r.Seq, Data: r.Data})
	}
	return out, nil
}

// Append implements Store. The update is committed when it returns nil.
func (s *PGStore) Append(ctx context.Context, fileID string, u Update, userID string) error {
	id, err := uuid.Parse(fileID)
	if err != nil {
		return err
	}
	var user uuid.NullUUID
	if uid, err := uuid.Parse(userID); err == nil {
		user = uuid.NullUUID{UUID: uid, Valid: true}
	}
	q := dbq.New(s.pool)
	err = q.InsertFileUpdate(ctx, dbq.InsertFileUpdateParams{FileID: id, Seq: u.Seq, Data: u.Data, UserID: user})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrSeqTaken
	}
	if err != nil {
		return err
	}
	// "Recent files" ordering; not worth failing the update for.
	_ = q.TouchFileEdited(ctx, id)
	s.checkpointIfDue(id, false)
	return nil
}

// RoomClosed implements RoomCloser: when the last person leaves a file, a
// checkpoint keeps what they did.
func (s *PGStore) RoomClosed(fileID string) {
	if id, err := uuid.Parse(fileID); err == nil {
		s.checkpointIfDue(id, true)
	}
}

func (s *PGStore) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// checkpointIfDue saves a checkpoint in the background when the file was
// edited for CheckpointEvery since the last one, or, with closing, when it
// changed at all since then.
func (s *PGStore) checkpointIfDue(id uuid.UUID, closing bool) {
	every := s.CheckpointEvery
	if every <= 0 {
		every = 30 * time.Minute
	}
	s.mu.Lock()
	st := s.checkpoints[id]
	if st == nil {
		st = &checkpointState{seq: -1, at: s.now()}
		s.checkpoints[id] = st
	}
	due := closing || s.now().Sub(st.at) >= every
	if !due || st.running {
		s.mu.Unlock()
		return
	}
	st.running = true
	s.mu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		defer cancel()
		seq, err := s.checkpoint(ctx, id, st)
		s.mu.Lock()
		defer s.mu.Unlock()
		st.running = false
		if err != nil {
			if s.Log != nil {
				s.Log.Warn("room: checkpoint failed", "file", id, "error", err)
			}
			return
		}
		st.seq, st.at = seq, s.now()
		if closing {
			// Nobody is editing; forget the file until someone does.
			delete(s.checkpoints, id)
		}
	}()
}

// checkpoint saves a checkpoint unless nothing changed since the last one.
func (s *PGStore) checkpoint(ctx context.Context, id uuid.UUID, st *checkpointState) (int64, error) {
	q := dbq.New(s.pool)
	s.mu.Lock()
	last := st.seq
	s.mu.Unlock()
	if last < 0 {
		row, err := q.LastCheckpoint(ctx, id)
		switch {
		case err == nil:
			last = row.UpToSeq
		case errors.Is(err, pgx.ErrNoRows):
			last = 0
		default:
			return 0, err
		}
	}
	head, err := q.HeadSeq(ctx, id)
	if err != nil {
		return 0, err
	}
	if head <= last {
		return last, nil
	}
	v, err := SaveVersion(ctx, s.pool, id, "checkpoint", "", uuid.NullUUID{})
	if err != nil {
		return 0, err
	}
	if err := q.PruneCheckpoints(ctx, id); err != nil {
		return 0, err
	}
	return v.UpToSeq, nil
}

// SaveVersion stores the file's current stored state as a version (kind
// "checkpoint" or "named") and returns it.
func SaveVersion(ctx context.Context, pool *pgxpool.Pool, fileID uuid.UUID, kind, name string, by uuid.NullUUID) (dbq.GetFileVersionRow, error) {
	var out dbq.GetFileVersionRow
	err := pgx.BeginTxFunc(ctx, pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead}, func(tx pgx.Tx) error {
		q := dbq.New(tx)
		log, err := loadLog(ctx, q, fileID)
		if err != nil {
			return err
		}
		parts := make([][]byte, 0, len(log.Updates)+1)
		if len(log.Snapshot) > 0 {
			parts = append(parts, log.Snapshot)
		}
		for _, u := range log.Updates {
			parts = append(parts, u.Data)
		}
		id, err := q.InsertFileSnapshot(ctx, dbq.InsertFileSnapshotParams{
			FileID: fileID, UpToSeq: log.Head(), Kind: kind, Name: name, Data: EncodeBundle(parts...), CreatedBy: by,
		})
		if err != nil {
			return err
		}
		out, err = q.GetFileVersion(ctx, dbq.GetFileVersionParams{ID: id, FileID: fileID})
		return err
	})
	return out, err
}

// EncodeBundle encodes Yjs updates as a version bundle: each update as a
// 4-byte big endian length and the bytes.
func EncodeBundle(updates ...[]byte) []byte {
	n := 0
	for _, u := range updates {
		n += 4 + len(u)
	}
	out := make([]byte, 0, n)
	for _, u := range updates {
		out = binary.BigEndian.AppendUint32(out, uint32(len(u)))
		out = append(out, u...)
	}
	return out
}

// DecodeBundle splits a version bundle into its updates.
func DecodeBundle(b []byte) ([][]byte, error) {
	var out [][]byte
	for len(b) > 0 {
		if len(b) < 4 {
			return nil, errors.New("room: truncated version bundle")
		}
		n := binary.BigEndian.Uint32(b)
		b = b[4:]
		if uint64(len(b)) < uint64(n) {
			return nil, errors.New("room: truncated version bundle")
		}
		out = append(out, b[:n])
		b = b[n:]
	}
	return out, nil
}

// Compact implements Store: it stores the snapshot and deletes the updates
// and older compaction snapshots it covers, in one transaction.
func (s *PGStore) Compact(ctx context.Context, fileID string, upTo int64, snapshot []byte) error {
	id, err := uuid.Parse(fileID)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		q := dbq.New(tx)
		if _, err := q.InsertFileSnapshot(ctx, dbq.InsertFileSnapshotParams{
			FileID: id, UpToSeq: upTo, Kind: "compaction", Data: snapshot,
		}); err != nil {
			return err
		}
		if err := q.DeleteFileUpdatesUpTo(ctx, dbq.DeleteFileUpdatesUpToParams{FileID: id, UpToSeq: upTo}); err != nil {
			return err
		}
		return q.DeleteCompactionsBefore(ctx, dbq.DeleteCompactionsBeforeParams{FileID: id, UpToSeq: upTo})
	})
}
