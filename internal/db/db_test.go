package db_test

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/clbi/fidma/internal/db"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/testdb"
)

func TestLatest(t *testing.T) {
	if db.Latest() < 1 {
		t.Fatal("no migrations embedded")
	}
}

func TestMigrateUpDownUp(t *testing.T) {
	pool, schema := testdb.Empty(t)
	ctx := context.Background()
	if v, err := db.Version(ctx, pool, schema); err != nil || v != 0 {
		t.Fatalf("empty schema: version %d, %v", v, err)
	}
	if err := db.Migrate(ctx, pool, schema, nil); err != nil {
		t.Fatal(err)
	}
	if v, err := db.Version(ctx, pool, schema); err != nil || v != db.Latest() {
		t.Fatalf("after migrate: version %d, %v", v, err)
	}
	// Migrating again is a no-op.
	if err := db.Migrate(ctx, pool, schema, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.MigrateDownTo(ctx, pool, schema, 0, nil); err != nil {
		t.Fatal(err)
	}
	var tables int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_schema = $1 AND table_name <> 'goose_db_version'`, schema).Scan(&tables); err != nil {
		t.Fatal(err)
	}
	if tables != 0 {
		t.Fatalf("%d tables left after migrating down", tables)
	}
	if err := db.Migrate(ctx, pool, schema, nil); err != nil {
		t.Fatal(err)
	}
}

func TestMigrateConcurrently(t *testing.T) {
	pool, schema := testdb.Empty(t)
	ctx := context.Background()
	errs := make(chan error, 3)
	for range 3 {
		go func() { errs <- db.Migrate(ctx, pool, schema, nil) }()
	}
	for range 3 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
}

func TestCoreTables(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	q := dbq.New(pool)

	user, err := q.CreateUser(ctx, dbq.CreateUserParams{Email: "Ada@Example.com", Name: "Ada"})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := q.GetUserByEmail(ctx, "ada@example.COM"); err != nil || got.ID != user.ID {
		t.Fatalf("email lookup is not case-insensitive: %v", err)
	}
	_, err = q.CreateUser(ctx, dbq.CreateUserParams{Email: "ADA@example.com"})
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		t.Fatalf("duplicate email: %v", err)
	}

	by := uuid.NullUUID{UUID: user.ID, Valid: true}
	team, err := q.CreateTeam(ctx, dbq.CreateTeamParams{Name: "Design", CreatedBy: by})
	if err != nil {
		t.Fatal(err)
	}
	project, err := q.CreateProject(ctx, dbq.CreateProjectParams{TeamID: team.ID, Name: "Website", CreatedBy: by})
	if err != nil {
		t.Fatal(err)
	}
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "Home", SchemaVersion: 1, CreatedBy: by})
	if err != nil {
		t.Fatal(err)
	}
	if file.TrashedAt != nil || file.EditedAt.IsZero() {
		t.Fatalf("file = %+v", file)
	}

	for i, data := range [][]byte{{1}, {2}, {3}} {
		seq, err := q.AppendFileUpdate(ctx, dbq.AppendFileUpdateParams{FileID: file.ID, Data: data, UserID: by})
		if err != nil {
			t.Fatal(err)
		}
		if seq != int64(i+1) {
			t.Fatalf("seq = %d, want %d", seq, i+1)
		}
	}
	if _, err := q.InsertFileSnapshot(ctx, dbq.InsertFileSnapshotParams{FileID: file.ID, UpToSeq: 2, Kind: "compaction", Data: []byte{1, 2}}); err != nil {
		t.Fatal(err)
	}
	snap, err := q.LatestFileSnapshot(ctx, file.ID)
	if err != nil || snap.UpToSeq != 2 {
		t.Fatalf("snapshot = %+v, %v", snap, err)
	}
	tail, err := q.ListFileUpdatesAfter(ctx, dbq.ListFileUpdatesAfterParams{FileID: file.ID, Seq: snap.UpToSeq})
	if err != nil || len(tail) != 1 || tail[0].Seq != 3 {
		t.Fatalf("tail = %+v, %v", tail, err)
	}
	if _, err := q.InsertFileSnapshot(ctx, dbq.InsertFileSnapshotParams{FileID: file.ID, Kind: "nonsense", Data: []byte{}}); err == nil {
		t.Fatal("unknown snapshot kind accepted")
	}

	// Deleting a team removes its projects, files and their history.
	if _, err := pool.Exec(ctx, `DELETE FROM teams WHERE id = $1`, team.ID); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM files) + (SELECT count(*) FROM file_updates) + (SELECT count(*) FROM file_snapshots)`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Fatalf("%d rows left after deleting the team", left)
	}
	if _, err := q.GetFile(ctx, file.ID); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("GetFile after delete: %v", err)
	}
}

func TestWithTxRollsBackOnError(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	boom := errors.New("boom")
	err := db.WithTx(ctx, pool, func(tx pgx.Tx) error {
		if _, err := dbq.New(tx).CreateTeam(ctx, dbq.CreateTeamParams{Name: "gone"}); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("got %v", err)
	}
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM teams`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("teams = %d, %v", n, err)
	}
}
