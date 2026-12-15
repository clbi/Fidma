package room

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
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

func countCheckpoints(t *testing.T, pool *pgxpool.Pool, id string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM file_snapshots WHERE file_id = $1 AND kind = 'checkpoint'", id).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for " + what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestCheckpointWhenRoomCloses(t *testing.T) {
	pool := testdb.New(t)
	id := newFile(t, pool)
	store := NewPGStore(pool)
	ctx := context.Background()
	_ = store.Append(ctx, id, Update{Seq: 1, Data: []byte("a")}, "")
	if countCheckpoints(t, pool, id) != 0 {
		t.Fatal("checkpoint on the first edit")
	}
	store.RoomClosed(id)
	waitFor(t, "checkpoint", func() bool { return countCheckpoints(t, pool, id) == 1 })

	// Nothing changed: no second checkpoint.
	store.RoomClosed(id)
	time.Sleep(100 * time.Millisecond)
	if n := countCheckpoints(t, pool, id); n != 1 {
		t.Fatalf("%d checkpoints after closing an unchanged file", n)
	}

	v, err := dbq.New(pool).LastCheckpoint(ctx, uuid.MustParse(id))
	if err != nil || v.UpToSeq != 1 {
		t.Fatalf("last checkpoint %+v %v", v, err)
	}
}

func TestCheckpointWhileEditing(t *testing.T) {
	pool := testdb.New(t)
	id := newFile(t, pool)
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	store := NewPGStore(pool)
	store.CheckpointEvery = time.Minute
	store.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	ctx := context.Background()
	_ = store.Append(ctx, id, Update{Seq: 1, Data: []byte("a")}, "")
	mu.Lock()
	now = now.Add(30 * time.Second)
	mu.Unlock()
	_ = store.Append(ctx, id, Update{Seq: 2, Data: []byte("b")}, "")
	time.Sleep(50 * time.Millisecond)
	if countCheckpoints(t, pool, id) != 0 {
		t.Fatal("checkpoint before the interval")
	}
	mu.Lock()
	now = now.Add(time.Minute)
	mu.Unlock()
	_ = store.Append(ctx, id, Update{Seq: 3, Data: []byte("c")}, "")
	waitFor(t, "checkpoint", func() bool { return countCheckpoints(t, pool, id) == 1 })

	// The bundle holds the log as it was: a compaction does not change it.
	if err := store.Compact(ctx, id, 3, []byte("ABC")); err != nil {
		t.Fatal(err)
	}
	var data []byte
	_ = pool.QueryRow(ctx, "SELECT data FROM file_snapshots WHERE file_id = $1 AND kind = 'checkpoint'", id).Scan(&data)
	parts, err := DecodeBundle(data)
	if err != nil || len(parts) != 3 || string(parts[2]) != "c" {
		t.Fatalf("checkpoint bundle %q %v", parts, err)
	}
}

func TestBundleRoundTrip(t *testing.T) {
	b := EncodeBundle([]byte("x"), nil, []byte("yz"))
	parts, err := DecodeBundle(b)
	if err != nil || len(parts) != 3 || string(parts[0]) != "x" || len(parts[1]) != 0 || string(parts[2]) != "yz" {
		t.Fatalf("%q %v", parts, err)
	}
	if _, err := DecodeBundle(b[:len(b)-1]); err == nil {
		t.Fatal("truncated bundle decoded")
	}
}
