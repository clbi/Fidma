package room

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/testdb"
)

// newFile creates a user, team, project and file, and returns the file id.
func newFile(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	ctx := context.Background()
	q := dbq.New(pool)
	team, err := q.CreateTeam(ctx, dbq.CreateTeamParams{Name: "Team"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := q.CreateProject(ctx, dbq.CreateProjectParams{TeamID: team.ID, Name: "Project"})
	if err != nil {
		t.Fatal(err)
	}
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "File", SchemaVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	return file.ID.String()
}

// storeContract checks what the room relies on from any Store.
func storeContract(t *testing.T, s Store, id string) {
	ctx := context.Background()
	st, err := s.Load(ctx, id)
	if err != nil || st.Head() != 0 || len(st.Snapshot) != 0 || len(st.Updates) != 0 {
		t.Fatalf("empty load: %+v %v", st, err)
	}
	for seq, d := range []string{"a", "b"} {
		if err := s.Append(ctx, id, Update{Seq: int64(seq + 1), Data: []byte(d)}, ""); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Append(ctx, id, Update{Seq: 2, Data: []byte("dup")}, ""); !errors.Is(err, ErrSeqTaken) {
		t.Fatalf("duplicate seq: %v", err)
	}
	if err := s.Compact(ctx, id, 2, []byte("AB")); err != nil {
		t.Fatal(err)
	}
	if err := s.Append(ctx, id, Update{Seq: 3, Data: []byte("c")}, ""); err != nil {
		t.Fatal(err)
	}
	st, err = s.Load(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if string(st.Snapshot) != "AB" || st.SnapshotSeq != 2 || len(st.Updates) != 1 || st.Updates[0].Seq != 3 || st.Head() != 3 {
		t.Fatalf("after compaction: %+v", st)
	}
	if err := s.Compact(ctx, id, 3, []byte("ABC")); err != nil {
		t.Fatal(err)
	}
	st, _ = s.Load(ctx, id)
	if string(st.Snapshot) != "ABC" || len(st.Updates) != 0 || st.Head() != 3 {
		t.Fatalf("after second compaction: %+v", st)
	}
}

func TestMemoryStoreContract(t *testing.T) {
	storeContract(t, NewMemoryStore(), fileID)
}

func TestPGStoreContract(t *testing.T) {
	pool := testdb.New(t)
	id := newFile(t, pool)
	storeContract(t, NewPGStore(pool), id)

	var snapshots, updates int
	ctx := context.Background()
	_ = pool.QueryRow(ctx, "SELECT count(*) FROM file_snapshots WHERE file_id = $1", id).Scan(&snapshots)
	_ = pool.QueryRow(ctx, "SELECT count(*) FROM file_updates WHERE file_id = $1", id).Scan(&updates)
	if snapshots != 1 || updates != 0 {
		t.Fatalf("compaction left %d snapshots and %d updates", snapshots, updates)
	}
}

func TestPGStoreUnknownFile(t *testing.T) {
	pool := testdb.New(t)
	s := NewPGStore(pool)
	missing := "00000000-0000-0000-0000-000000000001"
	if err := s.Append(context.Background(), missing, Update{Seq: 1, Data: []byte("x")}, ""); err == nil {
		t.Fatal("append to a missing file succeeded")
	}
	if ok, err := FileExists(context.Background(), pool, missing); ok || err != nil {
		t.Fatalf("FileExists = %v, %v", ok, err)
	}
}

// startServer runs a hub over store, as one server process would.
func startServer(t *testing.T, store Store) (*testServer, func()) {
	hub := NewHub(store, nil)
	mux := http.NewServeMux()
	mux.Handle("GET /rooms/{fileId}", hub.Handler(AllowAnonymous, []string{"*"}))
	srv := httptest.NewServer(mux)
	return &testServer{hub: hub, url: "ws" + strings.TrimPrefix(srv.URL, "http") + "/rooms/"}, srv.Close
}

// TestRestartLosesNothing: every acknowledged update is there after the
// server restarts, also across a compaction.
func TestRestartLosesNothing(t *testing.T) {
	pool := testdb.New(t)
	id := newFile(t, pool)

	s1, stop1 := startServer(t, NewPGStore(pool))
	a := s1.dial(t, id)
	a.hello(1, 0)
	a.expect(MsgInit)
	a.expect(MsgSynced)
	for i := range compactAfter + 1 {
		a.update(uint32(i), "u")
		a.expectAck()
	}
	upTo := a.expect(MsgCompact)
	a.send(MsgSnapshot, upTo, []byte("SNAP"))
	a.update(1000, "last")
	if _, seq := a.expectAck(); seq != compactAfter+2 {
		t.Fatalf("last seq %d", seq)
	}
	_ = a.ws.CloseNow()
	stop1()

	s2, stop2 := startServer(t, NewPGStore(pool))
	defer stop2()
	b := s2.dial(t, id)
	b.hello(2, 0)
	b.expect(MsgInit)
	if u := b.expectUpdate(); string(u.Data) != "SNAP" || u.Seq != compactAfter+1 {
		t.Fatalf("replayed snapshot %d %q", u.Seq, u.Data)
	}
	if u := b.expectUpdate(); string(u.Data) != "last" || u.Seq != compactAfter+2 {
		t.Fatalf("replayed update %d %q", u.Seq, u.Data)
	}
	b.expect(MsgSynced)
}
