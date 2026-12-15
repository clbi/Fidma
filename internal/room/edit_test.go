package room

import (
	"context"
	"errors"
	"testing"
)

func TestEdit(t *testing.T) {
	s := newServer(t, nil, nil)
	ctx := context.Background()
	a, _ := s.join(t, 1, 0) // seeds
	// While the file is being created, server edits wait.
	if _, err := s.hub.Edit(ctx, fileID, "u", func(Stored) ([]byte, error) { return []byte("x"), nil }); !errors.Is(err, ErrSeeding) {
		t.Fatalf("err = %v", err)
	}
	a.expect(MsgSynced)
	a.update(1, "seed")
	a.expect(MsgAck)

	seq, err := s.hub.Edit(ctx, fileID, "u", func(st Stored) ([]byte, error) {
		if st.Head() != 1 || string(st.Updates[0].Data) != "seed" {
			t.Errorf("stored = %+v", st)
		}
		return []byte("server"), nil
	})
	if err != nil || seq != 2 {
		t.Fatalf("seq, err = %d, %v", seq, err)
	}
	if u := a.expectUpdate(); u.Seq != 2 || string(u.Data) != "server" {
		t.Fatalf("update = %+v", u)
	}
	got, _ := s.store.Load(ctx, fileID)
	if got.Head() != 2 {
		t.Fatalf("stored head = %d", got.Head())
	}

	// No update, nothing stored; errors from fn come back.
	if seq, err := s.hub.Edit(ctx, fileID, "u", func(Stored) ([]byte, error) { return nil, nil }); seq != 0 || err != nil {
		t.Fatalf("empty: %d, %v", seq, err)
	}
	boom := errors.New("boom")
	if _, err := s.hub.Edit(ctx, fileID, "u", func(Stored) ([]byte, error) { return nil, boom }); !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}

	read, err := s.hub.Read(ctx, fileID)
	if err != nil || read.Head() != 2 {
		t.Fatalf("read = %+v, %v", read, err)
	}
}

func TestEditClosedFile(t *testing.T) {
	s := newServer(t, nil, nil)
	ctx := context.Background()
	seq, err := s.hub.Edit(ctx, fileID, "u", func(st Stored) ([]byte, error) { return []byte("first"), nil })
	if err != nil || seq != 1 {
		t.Fatalf("seq, err = %d, %v", seq, err)
	}
	if s.hub.Rooms() != 0 {
		t.Fatal("room left open")
	}
	_, init := s.join(t, 1, 0)
	if init["seed"] != false || init["head"] != 1.0 {
		t.Fatalf("init = %v", init)
	}
}
