package room

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

// Access is what a person may do in a file's room.
type Access struct {
	Peer Peer
	// CanEdit is false for viewers: they receive updates and awareness but
	// may not send updates.
	CanEdit bool
}

// Errors an Authorize hook returns to refuse a connection.
var (
	ErrUnauthenticated = errors.New("room: not signed in")
	ErrForbidden       = errors.New("room: no access to the file")
	ErrNotFound        = errors.New("room: no such file")
)

// Authorize decides who may join a file's room. The permission engine (F-08)
// provides the real one.
type Authorize func(r *http.Request, fileID string) (Access, error)

// Handler serves GET /rooms/{fileId}: it checks access, upgrades to a
// websocket and joins the room. originPatterns limit the Origin header
// (host patterns as in websocket.AcceptOptions); nil allows same origin only.
func (h *Hub) Handler(authorize Authorize, originPatterns []string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, err := uuid.Parse(r.PathValue("fileId"))
		if err != nil {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		fileID := id.String()
		acc, err := authorize(r, fileID)
		switch {
		case err == nil:
		case errors.Is(err, ErrUnauthenticated):
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		case errors.Is(err, ErrForbidden):
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		case errors.Is(err, ErrNotFound):
			http.Error(w, "not found", http.StatusNotFound)
			return
		default:
			h.Log.Error("room: authorize failed", "file", fileID, "error", err)
			http.Error(w, "internal error", http.StatusInternalServerError)
			return
		}
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: originPatterns})
		if err != nil {
			return // Accept has written the response.
		}
		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		go h.recheck(ctx, cancel, r, fileID, authorize, acc)
		h.Serve(ctx, ws, fileID, acc.Peer, acc.CanEdit)
	})
}

// recheck asks authorize again every RecheckEvery and ends the connection
// (by cancelling it) when the person lost access or edit rights, for
// example because they were removed from the file or it was trashed. The
// client reconnects and gets the current answer. A failed check that is not
// a refusal (a database hiccup) keeps the connection.
func (h *Hub) recheck(ctx context.Context, cancel context.CancelFunc, r *http.Request, fileID string, authorize Authorize, was Access) {
	every := h.RecheckEvery
	if every <= 0 {
		every = 30 * time.Second
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		acc, err := authorize(r.WithContext(ctx), fileID)
		refused := errors.Is(err, ErrUnauthenticated) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrNotFound)
		if refused || (err == nil && was.CanEdit && !acc.CanEdit) {
			h.Log.Info("room: access changed; closing connection", "file", fileID, "user", was.Peer.UserID)
			cancel()
			return
		}
	}
}

// DenyAll refuses every connection; the default until accounts exist.
func DenyAll(*http.Request, string) (Access, error) { return Access{}, ErrForbidden }

// AllowAnonymous lets anyone edit; for development mode only.
func AllowAnonymous(*http.Request, string) (Access, error) {
	return Access{Peer: Peer{Name: "Anonymous"}, CanEdit: true}, nil
}
