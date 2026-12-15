// Package server wires Fidma's HTTP routes: health checks, the API and the
// embedded frontend.
package server

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/clbi/fidma/internal/buildinfo"
)

// Deps are what the server needs from the rest of the binary.
type Deps struct {
	Log *slog.Logger
	// Ready reports whether the server can take traffic, for example by
	// pinging the database. Nil means always ready.
	Ready func(context.Context) error
	// Frontend serves the single-page app for every path the server does
	// not handle itself.
	Frontend http.Handler
	// Rooms serves the live editing websocket of a file (internal/room),
	// at GET /rooms/{fileId}. Nil leaves the route out.
	Rooms http.Handler
	// DevMode relaxes production-only behaviour.
	DevMode bool
}

// Server is Fidma's HTTP handler.
type Server struct {
	deps     Deps
	mux      *http.ServeMux
	handler  http.Handler
	draining atomic.Bool
}

// New builds the server and its routes.
func New(deps Deps) *Server {
	if deps.Log == nil {
		deps.Log = slog.New(slog.DiscardHandler)
	}
	if deps.Frontend == nil {
		deps.Frontend = http.NotFoundHandler()
	}
	s := &Server{deps: deps, mux: http.NewServeMux()}
	s.mux.HandleFunc("GET /healthz", s.healthz)
	s.mux.HandleFunc("GET /readyz", s.readyz)
	// The API arrives with F-05; until then unknown API paths are JSON 404s
	// rather than the frontend's index.html.
	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
	})
	if deps.Rooms != nil {
		s.mux.Handle("GET /rooms/{fileId}", deps.Rooms)
	}
	s.mux.Handle("/", deps.Frontend)
	s.handler = recoverer(deps.Log, accessLog(deps.Log, securityHeaders(s.mux)))
	return s
}

// ServeHTTP implements http.Handler.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.handler.ServeHTTP(w, r) }

// Drain makes /readyz fail so load balancers stop sending new traffic while
// the process shuts down.
func (s *Server) Drain() { s.draining.Store(true) }

// healthz is the liveness check: the process is up and serving HTTP.
func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "build": buildinfo.Get()})
}

// readyz is the readiness check: the server can serve real requests.
func (s *Server) readyz(w http.ResponseWriter, r *http.Request) {
	if s.draining.Load() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "draining"})
		return
	}
	if s.deps.Ready != nil {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := s.deps.Ready(ctx); err != nil {
			s.deps.Log.Warn("not ready", "error", err)
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
