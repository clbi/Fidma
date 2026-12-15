package assets_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/assets"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/config"
	"github.com/clbi/fidma/internal/server"
	"github.com/clbi/fidma/internal/testdb"
	"github.com/clbi/fidma/internal/workspace"
)

type app struct {
	t    *testing.T
	srv  *httptest.Server
	pool *pgxpool.Pool
	svc  *assets.Service
}

func newApp(t *testing.T, stores *assets.Stores) *app {
	t.Helper()
	pool := testdb.New(t)
	log := slog.New(slog.DiscardHandler)
	a := &app{t: t, pool: pool}
	var h http.Handler
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.ServeHTTP(w, r) }))
	t.Cleanup(a.srv.Close)
	authSvc := auth.New(config.Config{BaseURL: a.srv.URL, DevMode: true}, pool, log)
	s := server.New(server.Deps{Log: log, Authenticate: authSvc.Middleware})
	authSvc.Register(s)
	workspace.New(pool, log, a.srv.URL).Register(s)
	a.svc = assets.New(pool, log, stores, assets.Limits{Image: 1 << 20, Font: 1 << 20})
	a.svc.Register(s)
	h = s
	return a
}

type user struct {
	a    *app
	http *http.Client
}

func (a *app) signIn(email string) *user {
	jar, _ := cookiejar.New(nil)
	u := &user{a: a, http: &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	res, err := u.http.Post(a.srv.URL+"/auth/dev-login", "application/json", strings.NewReader(`{"email":"`+email+`"}`))
	if err != nil {
		a.t.Fatal(err)
	}
	res.Body.Close()
	return u
}

func (u *user) do(method, path, ct string, body []byte) (int, []byte, http.Header) {
	u.a.t.Helper()
	req, _ := http.NewRequest(method, u.a.srv.URL+path, bytes.NewReader(body))
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	req.Header.Set(auth.CSRFHeader, "1")
	res, err := u.http.Do(req)
	if err != nil {
		u.a.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b, res.Header
}

func (u *user) json(want int, method, path string, body any) map[string]any {
	u.a.t.Helper()
	var b []byte
	if body != nil {
		b, _ = json.Marshal(body)
	}
	code, raw, _ := u.do(method, path, "application/json", b)
	if code != want {
		u.a.t.Fatalf("%s %s: %d, want %d: %s", method, path, code, want, raw)
	}
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return out
}

var png = append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{7}, 100)...)
var woff2 = append([]byte("wOF2"), bytes.Repeat([]byte{1}, 100)...)

func exercise(t *testing.T, a *app) {
	ctx := context.Background()
	ada := a.signIn("ada@example.com")
	eve := a.signIn("eve@example.com")
	team := ada.json(201, "POST", "/api/v1/teams", map[string]string{"name": "T"})
	teamID := team["id"].(string)
	project := ada.json(201, "POST", "/api/v1/teams/"+teamID+"/projects", map[string]string{"name": "P"})
	file := ada.json(201, "POST", "/api/v1/projects/"+project["id"].(string)+"/files", nil)
	fileID := file["id"].(string)

	if code, _, _ := ada.do("POST", "/api/v1/files/"+fileID+"/assets", "image/svg+xml", []byte("<svg/>")); code != 415 {
		t.Fatalf("svg: %d", code)
	}
	if code, _, _ := ada.do("POST", "/api/v1/files/"+fileID+"/assets", "image/png", append(png, make([]byte, 1<<20)...)); code != 413 {
		t.Fatalf("too large: %d", code)
	}
	if code, _, _ := eve.do("POST", "/api/v1/files/"+fileID+"/assets", "image/png", png); code != 404 {
		t.Fatalf("stranger uploads: %d", code)
	}
	code, raw, _ := ada.do("POST", "/api/v1/files/"+fileID+"/assets", "image/png", png)
	if code != 201 {
		t.Fatalf("upload: %d %s", code, raw)
	}
	var asset map[string]any
	_ = json.Unmarshal(raw, &asset)
	url := asset["url"].(string)
	if asset["contentType"] != "image/png" || len(asset["hash"].(string)) != 64 {
		t.Fatalf("asset = %v", asset)
	}
	// The same bytes again are stored once.
	if code, _, _ := ada.do("POST", "/api/v1/files/"+fileID+"/assets", "image/png", png); code != 201 {
		t.Fatalf("upload again: %d", code)
	}
	var n int
	if err := a.pool.QueryRow(ctx, `SELECT count(*) FROM assets`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("assets = %d %v", n, err)
	}

	code, got, h := ada.do("GET", url, "", nil)
	if code != 200 || !bytes.Equal(got, png) || h.Get("Content-Type") != "image/png" || !strings.Contains(h.Get("Cache-Control"), "immutable") {
		t.Fatalf("get: %d %v", code, h)
	}
	if code, _, _ := eve.do("GET", url, "", nil); code != 404 {
		t.Fatalf("stranger reads: %d", code)
	}
	// A duplicate of the file can read the image too.
	dup := ada.json(201, "POST", "/api/v1/files/"+fileID+"/duplicate", nil)
	if code, _, _ := ada.do("GET", strings.Replace(url, fileID, dup["id"].(string), 1), "", nil); code != 200 {
		t.Fatalf("image in duplicate: %d", code)
	}

	// Fonts belong to the team and load through any of its files.
	if code, _, _ := ada.do("POST", "/api/v1/teams/"+teamID+"/fonts?family=Inter", "font/woff2", png); code != 415 {
		t.Fatalf("png as font: %d", code)
	}
	if code, _, _ := ada.do("POST", "/api/v1/teams/"+teamID+"/fonts", "font/woff2", woff2); code != 400 {
		t.Fatalf("font without family: %d", code)
	}
	var font map[string]any
	code, raw, _ = ada.do("POST", "/api/v1/teams/"+teamID+"/fonts?family=Inter&weight=700&style=italic", "font/woff2", woff2)
	if code != 201 {
		t.Fatalf("font upload: %d %s", code, raw)
	}
	_ = json.Unmarshal(raw, &font)
	code, raw, _ = ada.do("GET", "/api/v1/files/"+fileID+"/fonts", "", nil)
	var fonts []map[string]any
	_ = json.Unmarshal(raw, &fonts)
	if code != 200 || len(fonts) != 1 || fonts[0]["family"] != "Inter" || fonts[0]["weight"] != float64(700) {
		t.Fatalf("file fonts: %d %s", code, raw)
	}
	if code, got, _ := ada.do("GET", fonts[0]["url"].(string), "", nil); code != 200 || !bytes.Equal(got, woff2) {
		t.Fatalf("font content: %d", code)
	}
	if code, _, _ := ada.do("DELETE", "/api/v1/teams/"+teamID+"/fonts/"+font["hash"].(string), "", nil); code != 204 {
		t.Fatalf("delete font: %d", code)
	}

	// Cleanup removes what nothing uses once the grace period is over.
	if _, err := a.pool.Exec(ctx, `UPDATE assets SET created_at = now() - interval '2 days'`); err != nil {
		t.Fatal(err)
	}
	if err := a.svc.Cleanup(ctx); err != nil {
		t.Fatal(err)
	}
	var hashes []string
	rows, _ := a.pool.Query(ctx, `SELECT hash FROM assets`)
	for rows.Next() {
		var h string
		_ = rows.Scan(&h)
		hashes = append(hashes, h)
	}
	if len(hashes) != 1 || hashes[0] != asset["hash"] {
		t.Fatalf("after cleanup: %v (the image is still used, the font not)", hashes)
	}
}

func TestAssetsInPostgres(t *testing.T) {
	stores, err := assets.NewStores("db", nil)
	if err != nil {
		t.Fatal(err)
	}
	exercise(t, newApp(t, stores))
}

func TestAssetsInS3(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}
	s3srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodPut:
			objects[r.URL.Path], _ = io.ReadAll(r.Body)
		case http.MethodGet:
			b, ok := objects[r.URL.Path]
			if !ok {
				w.WriteHeader(404)
				return
			}
			_, _ = w.Write(b)
		case http.MethodDelete:
			delete(objects, r.URL.Path)
			w.WriteHeader(204)
		}
	}))
	defer s3srv.Close()
	s3, err := assets.NewS3(assets.S3Config{Endpoint: s3srv.URL, Bucket: "b", AccessKeyID: "k", SecretAccessKey: "s", PathStyle: true})
	if err != nil {
		t.Fatal(err)
	}
	stores, err := assets.NewStores("s3", s3)
	if err != nil {
		t.Fatal(err)
	}
	a := newApp(t, stores)
	exercise(t, a)
	var blobs int
	if err := a.pool.QueryRow(context.Background(), `SELECT count(*) FROM asset_blobs`).Scan(&blobs); err != nil || blobs != 0 {
		t.Fatalf("blobs in Postgres with S3: %d %v", blobs, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(objects) != 1 {
		t.Fatalf("objects in the bucket after cleanup: %d", len(objects))
	}
}

func TestStoresConfig(t *testing.T) {
	if _, err := assets.NewStores("s3", nil); err == nil {
		t.Fatal("s3 without a client accepted")
	}
}
