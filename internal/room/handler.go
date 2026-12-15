package room

import (
	"errors"
	"net/http"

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
		h.Serve(r.Context(), ws, fileID, acc.Peer, acc.CanEdit)
	})
}

// DenyAll refuses every connection; the default until accounts exist.
func DenyAll(*http.Request, string) (Access, error) { return Access{}, ErrForbidden }

// AllowAnonymous lets anyone edit; for development mode only.
func AllowAnonymous(*http.Request, string) (Access, error) {
	return Access{Peer: Peer{Name: "Anonymous"}, CanEdit: true}, nil
}
