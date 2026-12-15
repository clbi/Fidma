package docjs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/clbi/fidma/internal/room"
)

type page struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Children int    `json:"children"`
}

// file is a stored log that edits are appended to, as a room would.
type file struct {
	id  string
	log room.Stored
}

func (f *file) run(t *testing.T, r *Runtime, req Request) Result {
	t.Helper()
	res, err := r.Run(context.Background(), f.id, f.log, req)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Update) > 0 {
		f.log.Updates = append(f.log.Updates, room.Update{Seq: f.log.Head() + 1, Data: res.Update})
	}
	return res
}

func (f *file) pages(t *testing.T, r *Runtime) []page {
	t.Helper()
	var ps []page
	if err := json.Unmarshal(f.run(t, r, Request{Read: &Read{Kind: "pages"}}).Result, &ps); err != nil {
		t.Fatal(err)
	}
	return ps
}

func newRuntime(t *testing.T, size int) *Runtime {
	t.Helper()
	r, err := New(size)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestEditAndRead(t *testing.T) {
	r := newRuntime(t, 2)
	f := &file{id: "a"}
	// An empty file gets its first page from the first edit: the page it
	// creates first.
	f.run(t, r, Request{Ops: []Op{{Op: "createPage", Name: "First"}, {Op: "createPage", Name: "Second"}}})
	ps := f.pages(t, r)
	if len(ps) != 2 || ps[0].Name != "First" || ps[1].Name != "Second" {
		t.Fatalf("pages = %+v", ps)
	}
	res := f.run(t, r, Request{Ops: []Op{
		{Op: "create", Type: "frame", ParentID: ps[0].ID, Fields: map[string]any{"name": "Card", "width": 300}, Ref: "card"},
		{Op: "create", Type: "text", ParentID: "$card", Fields: map[string]any{"characters": "Hej"}},
	}})
	card := res.Created["card"]
	if card == "" {
		t.Fatalf("created = %v", res.Created)
	}
	// A fresh runtime replays the whole log and sees the same.
	for _, rt := range []*Runtime{r, newRuntime(t, 1)} {
		res = f.run(t, rt, Request{Read: &Read{Kind: "nodes", IDs: []string{card}}})
		var nodes []map[string]any
		if err := json.Unmarshal(res.Result, &nodes); err != nil {
			t.Fatal(err)
		}
		if nodes[0]["name"] != "Card" || nodes[0]["width"] != 300.0 {
			t.Fatalf("node = %v", nodes[0])
		}
	}
}

func TestSnapshotAndReplacedLog(t *testing.T) {
	r := newRuntime(t, 1)
	f := &file{id: "b"}
	f.run(t, r, Request{Ops: []Op{{Op: "createPage", Name: "One"}, {Op: "createPage", Name: "Two"}}})
	// Compacted: the cache (seq 1) is not before the snapshot, so nothing is replayed.
	f.log = room.Stored{Snapshot: f.log.Updates[0].Data, SnapshotSeq: 1}
	if n := len(f.pages(t, r)); n != 2 {
		t.Fatalf("pages = %d", n)
	}
	// Another file's log under the same id with a lower head: reload.
	g := &file{id: "b"}
	g.run(t, newRuntime(t, 1), Request{Ops: []Op{{Op: "createPage"}, {Op: "createPage", Name: "X"}}})
	g.log.Updates[0].Seq = 0
	g.log.SnapshotSeq = 0
	if ps := g.pages(t, r); len(ps) != 2 || ps[1].Name != "X" {
		t.Fatalf("pages = %+v", ps)
	}
}

func TestInvalid(t *testing.T) {
	r := newRuntime(t, 1)
	f := &file{id: "c"}
	_, err := r.Run(context.Background(), f.id, f.log, Request{Ops: []Op{{Op: "update", ID: "missing", Fields: map[string]any{"name": "x"}}}})
	if !errors.Is(err, ErrInvalid) || err.Error() != "invalid request: no node missing" {
		t.Fatalf("err = %v", err)
	}
	if len(f.pages(t, r)) != 0 {
		t.Fatal("failed edit left pages behind")
	}
}

func TestTimeout(t *testing.T) {
	r := newRuntime(t, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	ops := make([]Op, 20000)
	for i := range ops {
		ops[i] = Op{Op: "createPage"}
	}
	if _, err := r.Run(ctx, "d", room.Stored{}, Request{Ops: ops}); !errors.Is(err, ErrTimeout) {
		t.Fatalf("err = %v", err)
	}
	f := &file{id: "d"}
	if len(f.pages(t, r)) != 0 {
		t.Fatal("runtime broken after timeout")
	}
}

// TestLargeFile shows what a cache saves: the first read replays the log,
// later ones only what is new.
func TestLargeFile(t *testing.T) {
	if testing.Short() {
		t.Skip("slow")
	}
	r := newRuntime(t, 1)
	f := &file{id: "e"}
	f.run(t, r, Request{Ops: []Op{{Op: "createPage", Name: "P"}}})
	parent := f.pages(t, r)[0].ID
	const n = 300
	for batch := range 3 {
		ops := make([]Op, n/3)
		for i := range ops {
			ops[i] = Op{Op: "create", Type: "rectangle", ParentID: parent, Fields: map[string]any{"name": fmt.Sprint("R", batch, "-", i)}}
		}
		f.run(t, r, Request{Ops: ops})
	}
	r.Forget(f.id)
	start := time.Now()
	f.run(t, r, Request{Read: &Read{Kind: "search", Query: "R2-99"}})
	cold := time.Since(start)
	start = time.Now()
	res := f.run(t, r, Request{Read: &Read{Kind: "search", Query: "R2-99"}})
	warm := time.Since(start)
	t.Logf("%d nodes: cold %v, warm %v", n, cold, warm)
	if string(res.Result) == "[]" {
		t.Fatal("not found")
	}
	if warm > cold {
		t.Errorf("cache did not help: cold %v, warm %v", cold, warm)
	}
}
