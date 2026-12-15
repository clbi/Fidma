package main

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/db"
	"github.com/clbi/fidma/internal/testdb"
)

// syncBuffer is a bytes.Buffer safe for the server goroutine to write.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func envOf(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestRunVersion(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"version"}, envOf(nil), &out, &errOut, nil); code != 0 {
		t.Fatalf("exit code = %d, stderr %q", code, errOut.String())
	}
	if !strings.HasPrefix(out.String(), "fidma ") {
		t.Errorf("output = %q, want it to start with \"fidma \"", out.String())
	}
}

func TestRunUnknownCommand(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"nope"}, envOf(nil), &out, &errOut, nil); code != 2 {
		t.Fatalf("exit code = %d, want 2", code)
	}
	if !strings.Contains(errOut.String(), "usage") {
		t.Errorf("stderr = %q, want usage", errOut.String())
	}
}

func TestRunBadConfig(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run(context.Background(), []string{"serve"}, envOf(nil), &out, &errOut, nil); code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(errOut.String(), "FIDMA_DATABASE_URL") {
		t.Errorf("stderr = %q", errOut.String())
	}
}

// TestServeAndShutdown starts the real server against the test database,
// checks the health endpoints and stops it the way SIGTERM does.
func TestServeAndShutdown(t *testing.T) {
	url := testdb.URL(t)
	schema := testdb.Schema(t)
	env := envOf(map[string]string{
		"FIDMA_DATABASE_URL":    url,
		"FIDMA_DATABASE_SCHEMA": schema,
		"FIDMA_HTTP_ADDR":       "127.0.0.1:0",
		"FIDMA_LOG_FORMAT":      "text",
	})
	t.Cleanup(func() { dropSchema(t, url, schema) })

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ready := make(chan string, 1)
	done := make(chan int, 1)
	var out syncBuffer
	go func() { done <- run(ctx, nil, env, &out, &out, ready) }()

	var addr string
	select {
	case addr = <-ready:
	case code := <-done:
		t.Fatalf("server exited with %d: %s", code, out.String())
	case <-time.After(30 * time.Second):
		t.Fatal("server did not start")
	}

	for _, path := range []string{"/healthz", "/readyz"} {
		res, err := http.Get("http://" + addr + path)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Errorf("%s: %d %s", path, res.StatusCode, body)
		}
	}

	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit code %d: %s", code, out.String())
		}
	case <-time.After(20 * time.Second):
		t.Fatal("server did not shut down")
	}
	if !strings.Contains(out.String(), "stopped") {
		t.Errorf("log = %s", out.String())
	}

	// With migrations already applied, `fidma migrate` is a no-op.
	var migOut bytes.Buffer
	if code := run(context.Background(), []string{"migrate"}, env, &migOut, &migOut, nil); code != 0 {
		t.Fatalf("migrate exit code %d: %s", code, migOut.String())
	}
}

func dropSchema(t *testing.T, url, schema string) {
	t.Helper()
	pool, err := db.Open(context.Background(), url, "public")
	if err != nil {
		t.Log(err)
		return
	}
	defer pool.Close()
	_, _ = pool.Exec(context.Background(), "DROP SCHEMA IF EXISTS "+pgx.Identifier{schema}.Sanitize()+" CASCADE")
}
