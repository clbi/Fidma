package room

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const fileID = "6f9a3c1e-8a4b-4e1f-9d2c-1a2b3c4d5e6f"

type testServer struct {
	hub   *Hub
	store *MemoryStore
	url   string
}

func newServer(t *testing.T, store Store, authorize Authorize) *testServer {
	t.Helper()
	mem, _ := store.(*MemoryStore)
	if store == nil {
		mem = NewMemoryStore()
		store = mem
	}
	if authorize == nil {
		authorize = AllowAnonymous
	}
	hub := NewHub(store, nil)
	mux := http.NewServeMux()
	mux.Handle("GET /rooms/{fileId}", hub.Handler(authorize, []string{"*"}))
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &testServer{hub: hub, store: mem, url: "ws" + strings.TrimPrefix(srv.URL, "http") + "/rooms/"}
}

type client struct {
	t  *testing.T
	ws *websocket.Conn
}

func (s *testServer) dial(t *testing.T, id string) *client {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, s.url+id, nil)
	if err != nil {
		t.Fatal(err)
	}
	ws.SetReadLimit(MaxMessage + 64)
	t.Cleanup(func() { _ = ws.CloseNow() })
	return &client{t: t, ws: ws}
}

// join dials, says hello and reads the init message.
func (s *testServer) join(t *testing.T, clientID uint64, since int64) (*client, map[string]any) {
	t.Helper()
	c := s.dial(t, fileID)
	c.hello(clientID, since)
	msg := c.expect(MsgInit)
	var init map[string]any
	if err := json.Unmarshal(msg, &init); err != nil {
		t.Fatal(err)
	}
	return c, init
}

func (c *client) send(t byte, parts ...[]byte) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.ws.Write(ctx, websocket.MessageBinary, frame(t, parts...)); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) hello(clientID uint64, since int64) {
	b, _ := json.Marshal(hello{ClientID: clientID, Since: since})
	c.send(MsgHello, b)
}

func (c *client) update(ref uint32, data string) {
	c.send(MsgUpdate, binary.BigEndian.AppendUint32(nil, ref), []byte(data))
}

func (c *client) read() ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, msg, err := c.ws.Read(ctx)
	return msg, err
}

// expect reads the next message and checks its type; it returns the body.
// Joined messages are skipped unless they are what is expected.
func (c *client) expect(t byte) []byte {
	c.t.Helper()
	msg, err := c.read()
	for err == nil && msg[0] == MsgJoined && t != MsgJoined {
		msg, err = c.read()
	}
	if err != nil {
		c.t.Fatalf("waiting for 0x%02x: %v", t, err)
	}
	if msg[0] != t {
		c.t.Fatalf("got message 0x%02x, want 0x%02x", msg[0], t)
	}
	return msg[1:]
}

func (c *client) expectUpdate() Update {
	c.t.Helper()
	b := c.expect(MsgUpdate)
	return Update{Seq: int64(binary.BigEndian.Uint64(b[:8])), Data: b[8:]}
}

func (c *client) expectAck() (uint32, int64) {
	c.t.Helper()
	b := c.expect(MsgAck)
	return binary.BigEndian.Uint32(b[:4]), int64(binary.BigEndian.Uint64(b[4:12]))
}

func (c *client) expectClose(code websocket.StatusCode) {
	c.t.Helper()
	for {
		_, err := c.read()
		if err == nil {
			continue
		}
		if got := websocket.CloseStatus(err); got != code {
			c.t.Fatalf("closed with %v (%v), want %v", got, err, code)
		}
		return
	}
}

func TestFirstEditorSeeds(t *testing.T) {
	s := newServer(t, nil, nil)
	a, init := s.join(t, 1, 0)
	if init["seed"] != true || init["readOnly"] != false || init["head"] != float64(0) {
		t.Fatalf("init = %v", init)
	}
	a.expect(MsgSynced)
	b, init := s.join(t, 2, 0)
	if init["seed"] != false {
		t.Fatalf("second editor seeds too: %v", init)
	}
	if peers := init["peers"].([]any); len(peers) != 1 {
		t.Fatalf("peers = %v", peers)
	}
	b.expect(MsgSynced)
}

func TestUpdatesAreStoredAckedAndRelayed(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	b, _ := s.join(t, 2, 0)
	b.expect(MsgSynced)

	a.update(7, "one")
	if ref, seq := a.expectAck(); ref != 7 || seq != 1 {
		t.Fatalf("ack = %d %d", ref, seq)
	}
	if u := b.expectUpdate(); u.Seq != 1 || string(u.Data) != "one" {
		t.Fatalf("relayed %+v", u)
	}
	b.update(1, "two")
	b.expectAck()
	if u := a.expectUpdate(); u.Seq != 2 || string(u.Data) != "two" {
		t.Fatalf("relayed %+v", u)
	}

	stored, _ := s.store.Load(context.Background(), fileID)
	if len(stored.Updates) != 2 || string(stored.Updates[1].Data) != "two" {
		t.Fatalf("stored %+v", stored)
	}
}

func TestReplayOnJoin(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	for i, d := range []string{"a", "b", "c"} {
		a.update(uint32(i), d)
		a.expectAck()
	}

	b, init := s.join(t, 2, 0)
	if init["head"] != float64(3) || init["seed"] != false {
		t.Fatalf("init = %v", init)
	}
	var got []string
	for range 3 {
		got = append(got, string(b.expectUpdate().Data))
	}
	b.expect(MsgSynced)
	if strings.Join(got, "") != "abc" {
		t.Fatalf("replay %v", got)
	}

	// A client that reconnects with since gets only what it missed.
	c, _ := s.join(t, 3, 2)
	if u := c.expectUpdate(); u.Seq != 3 {
		t.Fatalf("replay since 2 starts at %d", u.Seq)
	}
	c.expect(MsgSynced)
}

// awareness encodes a y-protocols awareness update with one entry per client.
func awareness(entries ...any) []byte {
	out := binary.AppendUvarint(nil, uint64(len(entries)/2))
	for i := 0; i < len(entries); i += 2 {
		out = binary.AppendUvarint(out, entries[i].(uint64))
		out = binary.AppendUvarint(out, 1)
		state := entries[i+1].(string)
		out = binary.AppendUvarint(out, uint64(len(state)))
		out = append(out, state...)
	}
	return out
}

func TestAwarenessRelayAndLeft(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 11, 0)
	a.expect(MsgSynced)
	cursorA := awareness(uint64(11), `{"cursor":1}`)
	a.send(MsgAwareness, cursorA)

	b, _ := s.join(t, 22, 0)
	if got := b.expect(MsgAwareness); !bytes.Equal(got, cursorA) {
		t.Fatalf("awareness on join = %q", got)
	}
	b.expect(MsgSynced)
	a.expect(MsgJoined)
	cursorB := awareness(uint64(22), `{"cursor":2}`)
	b.send(MsgAwareness, cursorB)
	if got := a.expect(MsgAwareness); !bytes.Equal(got, cursorB) {
		t.Fatalf("awareness relay = %q", got)
	}

	_ = b.ws.Close(websocket.StatusNormalClosure, "")
	var left struct {
		ClientID uint64 `json:"clientId"`
	}
	if err := json.Unmarshal(a.expect(MsgLeft), &left); err != nil || left.ClientID != 22 {
		t.Fatalf("left = %+v %v", left, err)
	}
}

func TestAwarenessOnlyForOwnClient(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 11, 0)
	a.expect(MsgSynced)
	b, _ := s.join(t, 22, 0)
	b.expect(MsgSynced)
	a.expect(MsgJoined)

	// b claims to move a's cursor and its own: only its own entry is relayed.
	b.send(MsgAwareness, awareness(uint64(11), `{"fake":true}`, uint64(22), `{"cursor":2}`))
	if got, want := a.expect(MsgAwareness), awareness(uint64(22), `{"cursor":2}`); !bytes.Equal(got, want) {
		t.Fatalf("relayed %q, want %q", got, want)
	}
	// Only someone else's entry: nothing is relayed.
	b.send(MsgAwareness, awareness(uint64(11), `null`))
	a.send(MsgAwareness, awareness(uint64(11), `{"cursor":1}`))
	if got := b.expect(MsgAwareness); !bytes.Equal(got, awareness(uint64(11), `{"cursor":1}`)) {
		t.Fatalf("b got %q", got)
	}
	// A malformed update closes the connection.
	b.send(MsgAwareness, []byte{0x05, 0x01})
	b.expectClose(websocket.StatusPolicyViolation)
}

func TestInitAndJoinedNamePeople(t *testing.T) {
	s := newServer(t, nil, func(r *http.Request, _ string) (Access, error) {
		name := r.URL.Query().Get("as")
		return Access{Peer: Peer{UserID: "u-" + name, Name: name}, CanEdit: true}, nil
	})
	join := func(name string, clientID uint64) (*client, map[string]any) {
		c := s.dial(t, fileID+"?as="+name)
		c.hello(clientID, 0)
		var init map[string]any
		if err := json.Unmarshal(c.expect(MsgInit), &init); err != nil {
			t.Fatal(err)
		}
		c.expect(MsgSynced)
		return c, init
	}
	a, initA := join("Ada", 11)
	if you := initA["you"].(map[string]any); you["name"] != "Ada" || you["userId"] != "u-Ada" || you["clientId"] != float64(11) {
		t.Fatalf("you = %v", you)
	}
	_, initB := join("Bo", 22)
	peers := initB["peers"].([]any)
	if len(peers) != 1 || peers[0].(map[string]any)["clientId"] != float64(11) || peers[0].(map[string]any)["name"] != "Ada" {
		t.Fatalf("peers = %v", peers)
	}
	var joined peerInfo
	if err := json.Unmarshal(a.expect(MsgJoined), &joined); err != nil {
		t.Fatal(err)
	}
	if joined != (peerInfo{ClientID: 22, UserID: "u-Bo", Name: "Bo"}) {
		t.Fatalf("joined = %+v", joined)
	}
}

func TestViewerIsReadOnly(t *testing.T) {
	s := newServer(t, nil, func(*http.Request, string) (Access, error) {
		return Access{Peer: Peer{Name: "Viewer"}}, nil
	})
	v, init := s.join(t, 1, 0)
	if init["readOnly"] != true || init["seed"] != false {
		t.Fatalf("init = %v", init)
	}
	v.expect(MsgSynced)
	v.update(1, "nope")
	v.expectClose(StatusReadOnly)
	stored, _ := s.store.Load(context.Background(), fileID)
	if len(stored.Updates) != 0 {
		t.Fatal("viewer update was stored")
	}
}

func TestSeedPassesOnWhenSeederLeaves(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	b, _ := s.join(t, 2, 0)
	b.expect(MsgSynced)
	_ = a.ws.Close(websocket.StatusNormalClosure, "")
	b.expect(MsgSeed)
	b.expect(MsgLeft)
}

func TestCompaction(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	var upTo int64
	for i := range compactAfter + 1 {
		a.update(uint32(i), "u")
		a.expectAck()
	}
	b := a.expect(MsgCompact)
	upTo = int64(binary.BigEndian.Uint64(b))
	if upTo != compactAfter+1 {
		t.Fatalf("compact up to %d", upTo)
	}
	a.update(999, "after")
	a.expectAck()
	a.send(MsgSnapshot, u64(upTo), []byte("SNAP"))

	// The snapshot is stored once the server has handled it; a joiner sees it.
	deadline := time.Now().Add(5 * time.Second)
	for {
		st, _ := s.store.Load(context.Background(), fileID)
		if st.SnapshotSeq == upTo {
			if len(st.Updates) != 1 || string(st.Updates[0].Data) != "after" {
				t.Fatalf("tail after compaction %+v", st.Updates)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("snapshot not stored")
		}
		time.Sleep(10 * time.Millisecond)
	}
	c, _ := s.join(t, 2, 0)
	if u := c.expectUpdate(); u.Seq != upTo || !bytes.Equal(u.Data, []byte("SNAP")) {
		t.Fatalf("first replay %+v", u)
	}
	if u := c.expectUpdate(); string(u.Data) != "after" {
		t.Fatalf("second replay %+v", u)
	}
	c.expect(MsgSynced)
}

type failingStore struct{ *MemoryStore }

func (failingStore) Append(context.Context, string, Update, string) error {
	return errors.New("disk full")
}

func TestStoreFailureClosesWithoutRelay(t *testing.T) {
	s := newServer(t, failingStore{NewMemoryStore()}, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	b, _ := s.join(t, 2, 0)
	b.expect(MsgSynced)
	a.update(1, "lost")
	a.expectClose(StatusStoreFailed)
	b.expectClose(StatusStoreFailed)
}

func TestRoomClosesWhenEmpty(t *testing.T) {
	s := newServer(t, nil, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	if s.hub.Rooms() != 1 {
		t.Fatalf("rooms = %d", s.hub.Rooms())
	}
	_ = a.ws.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(5 * time.Second)
	for s.hub.Rooms() != 0 {
		if time.Now().After(deadline) {
			t.Fatal("room still open")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestHandlerRefusals(t *testing.T) {
	s := newServer(t, nil, func(_ *http.Request, id string) (Access, error) {
		if id == fileID {
			return Access{}, ErrForbidden
		}
		return Access{}, ErrNotFound
	})
	httpURL := "http" + strings.TrimPrefix(s.url, "ws")
	for path, want := range map[string]int{
		"not-a-uuid":                           http.StatusNotFound,
		fileID:                                 http.StatusForbidden,
		"00000000-0000-0000-0000-000000000001": http.StatusNotFound,
	} {
		res, err := http.Get(httpURL + path)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("%s: status %d, want %d", path, res.StatusCode, want)
		}
	}
}

func TestHelloRequired(t *testing.T) {
	s := newServer(t, nil, nil)
	c := s.dial(t, fileID)
	c.update(1, "too early")
	c.expectClose(websocket.StatusPolicyViolation)
}

func TestAccessIsRechecked(t *testing.T) {
	var mu sync.Mutex
	allowed := true
	s := newServer(t, nil, func(*http.Request, string) (Access, error) {
		mu.Lock()
		defer mu.Unlock()
		if !allowed {
			return Access{}, ErrForbidden
		}
		return Access{CanEdit: true}, nil
	})
	s.hub.RecheckEvery = 20 * time.Millisecond
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	mu.Lock()
	allowed = false
	mu.Unlock()
	if _, err := a.read(); err == nil {
		t.Fatal("connection still open after access was removed")
	}
}

type closingStore struct {
	*MemoryStore
	closed chan string
}

func (s closingStore) RoomClosed(fileID string) { s.closed <- fileID }

func TestHubTellsStoreWhenRoomCloses(t *testing.T) {
	store := closingStore{NewMemoryStore(), make(chan string, 1)}
	s := newServer(t, store, nil)
	a, _ := s.join(t, 1, 0)
	a.expect(MsgSynced)
	_ = a.ws.Close(websocket.StatusNormalClosure, "")
	select {
	case id := <-store.closed:
		if id != fileID {
			t.Fatalf("closed %s", id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("RoomClosed not called")
	}
}
