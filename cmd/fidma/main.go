// Command fidma runs the Fidma server.
//
//	fidma [serve]   run the HTTP server (default)
//	fidma migrate   apply pending database migrations and exit
//	fidma version   print the version
//
// Configuration comes from FIDMA_* environment variables; see
// internal/config and the README.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/buildinfo"
	"github.com/clbi/fidma/internal/config"
	"github.com/clbi/fidma/internal/db"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/server"
	"github.com/clbi/fidma/internal/web"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr, nil)
	stop()
	os.Exit(code)
}

// run executes one command. ready, when not nil, receives the address the
// server listens on (tests use it with FIDMA_HTTP_ADDR=127.0.0.1:0).
func run(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer, ready chan<- string) int {
	cmd := "serve"
	if len(args) > 0 {
		cmd = args[0]
	}
	switch cmd {
	case "version", "-version", "--version":
		fmt.Fprintln(stdout, buildinfo.Get())
		return 0
	case "serve", "migrate":
	default:
		fmt.Fprintf(stderr, "fidma: unknown command %q\nusage: fidma [serve|migrate|version]\n", cmd)
		return 2
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		fmt.Fprintln(stderr, "fidma:", err)
		return 1
	}
	log := newLogger(cfg, stdout)
	slog.SetDefault(log)

	if cmd == "migrate" {
		err = migrate(ctx, cfg, log)
	} else {
		err = serve(ctx, cfg, log, ready)
	}
	if err != nil {
		log.Error("fidma stopped", "error", err)
		return 1
	}
	return 0
}

func migrate(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	pool, err := openDB(ctx, cfg, log)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := db.Migrate(ctx, pool, cfg.DatabaseSchema, log); err != nil {
		return err
	}
	v, err := db.Version(ctx, pool, cfg.DatabaseSchema)
	if err != nil {
		return err
	}
	log.Info("database is up to date", "version", v)
	return nil
}

func serve(ctx context.Context, cfg config.Config, log *slog.Logger, ready chan<- string) error {
	pool, err := openDB(ctx, cfg, log)
	if err != nil {
		return err
	}
	defer pool.Close()

	if cfg.MigrateOnStart {
		if err := db.Migrate(ctx, pool, cfg.DatabaseSchema, log); err != nil {
			return err
		}
	} else if v, err := db.Version(ctx, pool, cfg.DatabaseSchema); err != nil {
		return err
	} else if v < db.Latest() {
		return fmt.Errorf("database is at migration %d but this build needs %d: run `fidma migrate`", v, db.Latest())
	}

	handler := server.New(server.Deps{
		Log:      log,
		Ready:    pool.Ping,
		Frontend: web.Handler(),
		Rooms:    roomHandler(cfg, log),
		DevMode:  cfg.DevMode,
	})
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
		BaseContext:       func(net.Listener) context.Context { return context.WithoutCancel(ctx) },
	}
	ln, err := net.Listen("tcp", cfg.HTTPAddr)
	if err != nil {
		return err
	}
	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()
	log.Info("fidma listening", "addr", ln.Addr().String(), "base_url", cfg.BaseURL, "build", buildinfo.Get().String(), "dev_mode", cfg.DevMode)
	if ready != nil {
		ready <- ln.Addr().String()
	}

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
	}

	// Fail readiness first so a load balancer stops sending new requests,
	// then let requests in flight finish within the timeout.
	log.Info("shutting down", "timeout", cfg.ShutdownTimeout.String())
	handler.Drain()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("shutdown: %w", err)
	}
	log.Info("stopped")
	return nil
}

// roomHandler serves file rooms. Until accounts and permissions exist
// (F-06, F-08) only development mode lets anyone in, and the log lives in
// memory until D-04 stores it in Postgres.
func roomHandler(cfg config.Config, log *slog.Logger) http.Handler {
	hub := room.NewHub(room.NewMemoryStore(), log)
	authorize := room.DenyAll
	var origins []string
	if u, err := url.Parse(cfg.BaseURL); err == nil && u.Host != "" {
		origins = append(origins, u.Host)
	}
	if cfg.DevMode {
		authorize = room.AllowAnonymous
		origins = append(origins, "localhost:*", "127.0.0.1:*")
	}
	return hub.Handler(authorize, origins)
}

// openDB connects to the database, retrying for a while so the server can
// start alongside a database that is still booting (compose, Fly machines).
func openDB(ctx context.Context, cfg config.Config, log *slog.Logger) (*pgxpool.Pool, error) {
	deadline := time.Now().Add(30 * time.Second)
	wait := 500 * time.Millisecond
	for {
		pool, err := db.Open(ctx, cfg.DatabaseURL, cfg.DatabaseSchema)
		if err == nil {
			return pool, nil
		}
		if time.Now().Add(wait).After(deadline) || ctx.Err() != nil {
			return nil, err
		}
		log.Warn("database not reachable yet; retrying", "error", err, "in", wait.String())
		select {
		case <-time.After(wait):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		wait = min(wait*2, 5*time.Second)
	}
}

func newLogger(cfg config.Config, w io.Writer) *slog.Logger {
	opts := &slog.HandlerOptions{Level: cfg.LogLevel}
	if cfg.LogFormat == "text" {
		return slog.New(slog.NewTextHandler(w, opts))
	}
	return slog.New(slog.NewJSONHandler(w, opts))
}
