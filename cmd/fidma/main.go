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
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/assets"
	"github.com/clbi/fidma/internal/assistant"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/buildinfo"
	"github.com/clbi/fidma/internal/comments"
	"github.com/clbi/fidma/internal/config"
	"github.com/clbi/fidma/internal/db"
	"github.com/clbi/fidma/internal/docjs"
	"github.com/clbi/fidma/internal/libraries"
	"github.com/clbi/fidma/internal/mcpserver"
	"github.com/clbi/fidma/internal/notify"
	"github.com/clbi/fidma/internal/oauth"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/server"
	"github.com/clbi/fidma/internal/settings"
	"github.com/clbi/fidma/internal/tools"
	"github.com/clbi/fidma/internal/versions"
	"github.com/clbi/fidma/internal/web"
	"github.com/clbi/fidma/internal/workspace"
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
	case "serve", "migrate", "backup":
	default:
		fmt.Fprintf(stderr, "fidma: unknown command %q\nusage: fidma [serve|migrate|backup|version]\n", cmd)
		return 2
	}

	cfg, err := config.Load(getenv)
	if err != nil {
		fmt.Fprintln(stderr, "fidma:", err)
		return 1
	}
	log := newLogger(cfg, stdout)
	slog.SetDefault(log)

	switch cmd {
	case "migrate":
		err = migrate(ctx, cfg, log)
	case "backup":
		err = backupCommand(ctx, cfg, getenv, log, args[1:], os.Stdin, stdout)
	default:
		err = serve(ctx, cfg, getenv, log, ready)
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

func serve(ctx context.Context, cfg config.Config, getenv func(string) string, log *slog.Logger, ready chan<- string) error {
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

	// Settings saved in the app fill in what the environment leaves out.
	store := settings.New(pool, getenv, log)
	if cfg, err = store.Config(ctx); err != nil {
		return err
	}

	if len(cfg.OIDCProviders) == 0 && !cfg.LocalAccounts && !cfg.DevMode {
		log.Warn("no way to sign in: set FIDMA_OIDC_PROVIDERS or FIDMA_LOCAL_ACCOUNTS=true")
	}
	if link, err := auth.New(cfg, pool, log).BootstrapAdmin(ctx); err != nil {
		return fmt.Errorf("bootstrap admin: %w", err)
	} else if link != "" {
		log.Warn("the bootstrap admin has no password yet; open this one-time link within 24 hours to set it",
			"email", cfg.BootstrapAdminEmail, "link", link)
	}

	// Live rooms and the document runtime outlast settings changes; the
	// services that read settings are rebuilt and swapped in (an app).
	hub, rooms := roomHandler(cfg, log, pool)
	docs, err := docjs.New(2)
	if err != nil {
		return err
	}
	var (
		mu      sync.Mutex
		current atomic.Pointer[server.Server]
		stopBg  context.CancelFunc = func() {}
	)
	shared := shared{pool: pool, log: log, hub: hub, rooms: rooms, docs: docs, settings: store, background: ctx}
	store.Apply = func(c config.Config) (func(), error) {
		h, start, err := buildApp(c, shared)
		if err != nil {
			return nil, err
		}
		return func() {
			mu.Lock()
			defer mu.Unlock()
			stopBg()
			var bg context.Context
			bg, stopBg = context.WithCancel(ctx)
			current.Store(h)
			start(bg)
		}, nil
	}
	commit, err := store.Apply(cfg)
	if err != nil {
		return err
	}
	commit()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { current.Load().ServeHTTP(w, r) })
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
	current.Load().Drain()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("shutdown: %w", err)
	}
	log.Info("stopped")
	return nil
}

// shared is what every app uses, whatever the settings.
type shared struct {
	pool       *pgxpool.Pool
	log        *slog.Logger
	hub        *room.Hub
	rooms      http.Handler
	docs       *docjs.Runtime
	settings   *settings.Store
	background context.Context
}

// buildApp builds the HTTP handler and its services for cfg. start runs
// the app's background work until its context ends, which happens when
// changed settings swap in a new app.
func buildApp(cfg config.Config, sh shared) (*server.Server, func(context.Context), error) {
	pool, log := sh.pool, sh.log
	authSvc := auth.New(cfg, pool, log)
	handler := server.New(server.Deps{
		Log:          log,
		Ready:        pool.Ping,
		Frontend:     web.Handler(),
		Authenticate: authSvc.Middleware,
		Rooms:        sh.rooms,
	})
	authSvc.Register(handler)
	sh.settings.Register(handler)
	// Notifications (K-03) hear about shares and comments.
	notifier := notify.New(pool, log, cfg.BaseURL)
	if cfg.SMTP.Host != "" {
		notifier.Mailer = notify.SMTP{Config: cfg.SMTP}
	}
	notifier.Register(handler)
	workspaceSvc := workspace.New(pool, log, cfg.BaseURL)
	workspaceSvc.OnShare = notifier.Shared
	workspaceSvc.Register(handler)
	stores, err := newStores(cfg)
	if err != nil {
		return nil, nil, err
	}
	assetSvc := assets.New(pool, log, stores, assets.Limits{Image: cfg.MaxImageBytes, Font: cfg.MaxFontBytes})
	assetSvc.Register(handler)
	backups, err := newBackups(cfg, pool, log, stores)
	if err != nil {
		return nil, nil, err
	}
	// A backup that is running finishes even when settings change.
	backups.Background = sh.background
	backups.Register(handler)
	versions.New(pool, log).Register(handler)
	commentSvc := comments.New(pool, log)
	commentSvc.Notify = notifier
	commentSvc.Register(handler)
	libraries.New(pool, log).Register(handler)
	oauthSvc := oauth.New(pool, log, cfg.BaseURL, cfg.DevMode)
	oauthSvc.Enabled, oauthSvc.Write = cfg.AI.MCP, cfg.AI.MCPWrite
	oauthSvc.Clients = oauth.DefaultClients.With(cfg.AI.MCPClients)
	oauthSvc.Register(handler)
	toolEnv := tools.Env{API: tools.APICaller{Handler: handler}, Files: &tools.Files{Pool: pool, Hub: sh.hub, Docs: sh.docs}, BaseURL: cfg.BaseURL}
	mcpSrv := &mcpserver.Server{Pool: pool, OAuth: oauthSvc, Env: toolEnv, Log: log, Version: buildinfo.Version,
		Enabled: cfg.AI.MCP, Write: cfg.AI.MCPWrite}
	handler.HandlePublic("/mcp", mcpSrv.Handler())
	provider, err := assistant.NewProvider(cfg.AI.Provider, cfg.AI.Model, cfg.AI.APIKey, cfg.AI.BaseURL)
	if err != nil {
		return nil, nil, err
	}
	(&assistant.Service{Pool: pool, Log: log, Env: toolEnv, Provider: provider,
		MCP: assistant.MCP{Enabled: cfg.AI.MCP, Write: cfg.AI.MCPWrite, URL: oauthSvc.Resource()}}).Register(handler)
	start := func(ctx context.Context) {
		go notifier.Run(ctx, time.Minute)
		go housekeeping(ctx, log, authSvc.Cleanup, assetSvc.Cleanup, oauthSvc.Cleanup)
		go backups.Schedule(ctx)
	}
	return handler, start, nil
}

// roomHandler serves file rooms, with their logs in Postgres. Joining needs
// at least the viewer role on the file; editors and owners may write.
func roomHandler(cfg config.Config, log *slog.Logger, pool *pgxpool.Pool) (*room.Hub, http.Handler) {
	store := room.NewPGStore(pool)
	store.Log = log
	hub := room.NewHub(store, log)
	var origins []string
	if u, err := url.Parse(cfg.BaseURL); err == nil && u.Host != "" {
		origins = append(origins, u.Host)
	}
	if cfg.DevMode {
		origins = append(origins, "localhost:*", "127.0.0.1:*")
	}
	return hub, hub.Handler(fileRoomAccess(pool), origins)
}

// fileRoomAccess decides who may join a file's room: viewers and commenters
// read, editors and owners also write, and anyone else is told the file
// does not exist, as the API does.
func fileRoomAccess(pool *pgxpool.Pool) room.Authorize {
	return func(r *http.Request, fileID string) (room.Access, error) {
		p, ok := auth.PrincipalFrom(r.Context())
		if !ok {
			return room.Access{}, room.ErrUnauthenticated
		}
		id, err := uuid.Parse(fileID)
		if err != nil {
			return room.Access{}, room.ErrNotFound
		}
		role, err := workspace.FileRole(r.Context(), pool, p.User.ID, p.User.IsAdmin, id)
		if err != nil {
			return room.Access{}, err
		}
		if !role.Can(access.Viewer) {
			// No difference between missing and forbidden, as in the API.
			return room.Access{}, room.ErrNotFound
		}
		return room.Access{
			Peer:    room.Peer{UserID: p.User.ID.String(), Name: p.User.Name},
			CanEdit: role.Can(access.Editor),
		}, nil
	}
}

// newS3 returns the configured bucket, or nil.
func newS3(cfg config.Config) (*assets.S3, error) {
	if cfg.S3.Bucket == "" {
		return nil, nil
	}
	return assets.NewS3(assets.S3Config(cfg.S3))
}

// newStores sets up image and font storage.
func newStores(cfg config.Config) (*assets.Stores, error) {
	s3, err := newS3(cfg)
	if err != nil {
		return nil, err
	}
	return assets.NewStores(cfg.AssetStorage, s3)
}

// housekeeping runs periodic cleanup until ctx ends.
func housekeeping(ctx context.Context, log *slog.Logger, tasks ...func(context.Context) error) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		for _, task := range tasks {
			if err := task(ctx); err != nil && ctx.Err() == nil {
				log.Error("housekeeping", "error", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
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
