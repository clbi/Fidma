package room

import (
	"context"
	"errors"
	"fmt"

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
}

// NewPGStore returns a store over a pool.
func NewPGStore(pool *pgxpool.Pool) *PGStore { return &PGStore{pool: pool} }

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
		q := dbq.New(tx)
		snap, err := q.LatestFileSnapshot(ctx, id)
		switch {
		case err == nil:
			out.Snapshot, out.SnapshotSeq = snap.Data, snap.UpToSeq
		case errors.Is(err, pgx.ErrNoRows):
		default:
			return err
		}
		rows, err := q.ListFileUpdatesAfter(ctx, dbq.ListFileUpdatesAfterParams{FileID: id, Seq: out.SnapshotSeq})
		if err != nil {
			return err
		}
		out.Updates = make([]Update, 0, len(rows))
		for i, r := range rows {
			if r.Seq != out.SnapshotSeq+int64(i)+1 {
				return fmt.Errorf("room: file %s log has a gap before seq %d", fileID, r.Seq)
			}
			out.Updates = append(out.Updates, Update{Seq: r.Seq, Data: r.Data})
		}
		return nil
	})
	return out, err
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
	return nil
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
