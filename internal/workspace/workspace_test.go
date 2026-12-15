package workspace_test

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
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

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
}

func newApp(t *testing.T) *app {
	t.Helper()
	pool := testdb.New(t)
	log := slog.New(slog.DiscardHandler)
	a := &app{t: t, pool: pool}
	var h http.Handler
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.ServeHTTP(w, r) }))
	t.Cleanup(a.srv.Close)
	svc := auth.New(config.Config{BaseURL: a.srv.URL, DevMode: true, BootstrapAdminEmail: "admin@example.com"}, pool, log)
	s := server.New(server.Deps{Log: log, Authenticate: svc.Middleware})
	svc.Register(s)
	workspace.New(pool, log, a.srv.URL).Register(s)
	h = s
	return a
}

type user struct {
	a    *app
	http *http.Client
	id   string
}

// signIn signs in through the dev sign-in, creating the user.
func (a *app) signIn(email string) *user {
	a.t.Helper()
	jar, _ := cookiejar.New(nil)
	u := &user{a: a, http: &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	res, err := u.http.Post(a.srv.URL+"/auth/dev-login", "application/json", strings.NewReader(`{"email":"`+email+`"}`))
	if err != nil {
		a.t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusFound {
		a.t.Fatalf("dev login %s: %d", email, res.StatusCode)
	}
	_, me := u.call("GET", "/api/v1/me", nil)
	u.id = me["id"].(string)
	return u
}

func (u *user) raw(method, path, contentType string, body io.Reader) *http.Response {
	u.a.t.Helper()
	req, _ := http.NewRequest(method, u.a.srv.URL+path, body)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	req.Header.Set(auth.CSRFHeader, "1")
	res, err := u.http.Do(req)
	if err != nil {
		u.a.t.Fatal(err)
	}
	return res
}

// call sends a JSON request and returns the status and decoded body.
func (u *user) call(method, path string, body any) (int, map[string]any) {
	u.a.t.Helper()
	code, raw := u.callRaw(method, path, body)
	var out map[string]any
	if len(raw) > 0 && raw[0] == '{' {
		_ = json.Unmarshal(raw, &out)
	}
	return code, out
}

func (u *user) list(path string) []map[string]any {
	u.a.t.Helper()
	code, raw := u.callRaw("GET", path, nil)
	if code != 200 {
		u.a.t.Fatalf("GET %s: %d %s", path, code, raw)
	}
	var out []map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		u.a.t.Fatal(err)
	}
	return out
}

func (u *user) callRaw(method, path string, body any) (int, []byte) {
	u.a.t.Helper()
	var rd io.Reader
	ct := ""
	if body != nil {
		b, _ := json.Marshal(body)
		rd, ct = bytes.NewReader(b), "application/json"
	}
	res := u.raw(method, path, ct, rd)
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res.StatusCode, raw
}

// must returns the body after checking the status.
func (u *user) must(want int, method, path string, body any) map[string]any {
	u.a.t.Helper()
	code, out := u.call(method, path, body)
	if code != want {
		u.a.t.Fatalf("%s %s: %d, want %d: %v", method, path, code, want, out)
	}
	return out
}

func (a *app) grant(table, column, resourceID, userID string, role int) {
	a.t.Helper()
	_, err := a.pool.Exec(context.Background(), `INSERT INTO `+table+` (`+column+`, user_id, role) VALUES ($1, $2, $3)`, resourceID, userID, role)
	if err != nil {
		a.t.Fatal(err)
	}
}

func TestTeamsProjectsFiles(t *testing.T) {
	a := newApp(t)
	ada := a.signIn("ada@example.com")
	bob := a.signIn("bob@example.com")

	if code, _ := ada.call("POST", "/api/v1/teams", map[string]string{"name": "  "}); code != 400 {
		t.Fatalf("empty team name: %d", code)
	}
	team := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "Design"})
	teamID := team["id"].(string)
	if team["role"] != "owner" {
		t.Fatalf("team = %v", team)
	}
	if got := ada.list("/api/v1/teams"); len(got) != 1 || got[0]["name"] != "Design" {
		t.Fatalf("ada's teams = %v", got)
	}
	// Bob has no role: the team does not exist for him.
	if got := bob.list("/api/v1/teams"); len(got) != 0 {
		t.Fatalf("bob's teams = %v", got)
	}
	if code, _ := bob.call("GET", "/api/v1/teams/"+teamID, nil); code != 404 {
		t.Fatalf("bob gets team: %d", code)
	}
	if code, _ := bob.call("POST", "/api/v1/teams/"+teamID+"/projects", map[string]string{"name": "X"}); code != 404 {
		t.Fatalf("bob creates project: %d", code)
	}

	project := ada.must(201, "POST", "/api/v1/teams/"+teamID+"/projects", map[string]string{"name": "Website"})
	projectID := project["id"].(string)
	file := ada.must(201, "POST", "/api/v1/projects/"+projectID+"/files", nil)
	fileID := file["id"].(string)
	if file["name"] != "Untitled" || file["role"] != "owner" || file["teamId"] != teamID || file["hasThumbnail"] != false || file["schemaVersion"] != float64(1) {
		t.Fatalf("file = %v", file)
	}
	ada.must(200, "PATCH", "/api/v1/files/"+fileID, map[string]string{"name": "Home"})
	if got := ada.list("/api/v1/projects/" + projectID + "/files"); len(got) != 1 || got[0]["name"] != "Home" {
		t.Fatalf("files = %v", got)
	}

	// Bob as a viewer on the team sees everything but cannot change it.
	a.grant("team_members", "team_id", teamID, bob.id, 1)
	if got := bob.list("/api/v1/files/recent"); len(got) != 1 || got[0]["role"] != "viewer" {
		t.Fatalf("bob's recent files = %v", got)
	}
	if code, body := bob.call("PATCH", "/api/v1/files/"+fileID, map[string]string{"name": "Mine"}); code != 403 || body["error"].(map[string]any)["code"] != "forbidden" {
		t.Fatalf("viewer renames: %d %v", code, body)
	}
	// An editor role on the file itself is the highest and wins.
	a.grant("file_members", "file_id", fileID, bob.id, 3)
	if f := bob.must(200, "GET", "/api/v1/files/"+fileID, nil); f["role"] != "editor" {
		t.Fatalf("bob's role = %v", f["role"])
	}
	bob.must(200, "PATCH", "/api/v1/files/"+fileID, map[string]string{"name": "Home page"})
	// ... but not on the project: he cannot add files there.
	if code, _ := bob.call("POST", "/api/v1/projects/"+projectID+"/files", nil); code != 403 {
		t.Fatalf("file editor creates file in project: %d", code)
	}

	// Duplicate copies the stored content.
	_, err := a.pool.Exec(context.Background(), `INSERT INTO file_updates (file_id, seq, data) VALUES ($1, 1, '\x01'), ($1, 2, '\x02')`, fileID)
	if err != nil {
		t.Fatal(err)
	}
	dup := ada.must(201, "POST", "/api/v1/files/"+fileID+"/duplicate", nil)
	if dup["name"] != "Home page (copy)" || dup["role"] != "owner" {
		t.Fatalf("duplicate = %v", dup)
	}
	var n int
	if err := a.pool.QueryRow(context.Background(), `SELECT count(*) FROM file_updates WHERE file_id = $1`, dup["id"]).Scan(&n); err != nil || n != 2 {
		t.Fatalf("copied updates = %d %v", n, err)
	}
	// Bob can view the source but not add to the project.
	if code, _ := bob.call("POST", "/api/v1/files/"+fileID+"/duplicate", nil); code != 403 {
		t.Fatalf("bob duplicates into project: %d", code)
	}

	// Move the copy to another project of another team.
	other := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "Marketing"})
	otherProject := ada.must(201, "POST", "/api/v1/teams/"+other["id"].(string)+"/projects", map[string]string{"name": "Campaign"})
	moved := ada.must(200, "PATCH", "/api/v1/files/"+dup["id"].(string), map[string]any{"projectId": otherProject["id"]})
	if moved["projectId"] != otherProject["id"] || moved["teamId"] != other["id"] {
		t.Fatalf("moved = %v", moved)
	}
	if code, _ := ada.call("PATCH", "/api/v1/files/"+fileID, map[string]any{"projectId": "00000000-0000-0000-0000-000000000000"}); code != 400 {
		t.Fatalf("move to missing project: %d", code)
	}

	// Trash, restore and delete for good.
	if code, _ := ada.call("DELETE", "/api/v1/files/"+fileID, nil); code != 409 {
		t.Fatalf("delete before trash: %d", code)
	}
	trashed := ada.must(200, "POST", "/api/v1/files/"+fileID+"/trash", nil)
	if trashed["trashedAt"] == nil {
		t.Fatalf("trashed = %v", trashed)
	}
	if code, _ := ada.call("PATCH", "/api/v1/files/"+fileID, map[string]string{"name": "x"}); code != 409 {
		t.Fatalf("rename trashed: %d", code)
	}
	if got := ada.list("/api/v1/projects/" + projectID + "/files"); len(got) != 0 {
		t.Fatalf("trashed file listed: %v", got)
	}
	_, trash := ada.call("GET", "/api/v1/trash", nil)
	if files := trash["files"].([]any); len(files) != 1 {
		t.Fatalf("trash = %v", trash)
	}
	if code, _ := bob.call("DELETE", "/api/v1/files/"+fileID, nil); code != 403 {
		t.Fatalf("editor deletes for good: %d", code)
	}
	ada.must(200, "POST", "/api/v1/files/"+fileID+"/restore", nil)
	ada.must(200, "POST", "/api/v1/files/"+fileID+"/trash", nil)
	if code, _ := ada.call("DELETE", "/api/v1/files/"+fileID, nil); code != 204 {
		t.Fatalf("delete: %d", code)
	}
	if code, _ := ada.call("GET", "/api/v1/files/"+fileID, nil); code != 404 {
		t.Fatalf("deleted file: %d", code)
	}

	// A trashed project hides its files; a team with projects cannot go.
	ada.must(200, "POST", "/api/v1/projects/"+otherProject["id"].(string)+"/trash", nil)
	if code, _ := ada.call("GET", "/api/v1/files/"+dup["id"].(string), nil); code != 404 {
		t.Fatalf("file in trashed project: %d", code)
	}
	if code, _ := ada.call("DELETE", "/api/v1/teams/"+other["id"].(string), nil); code != 409 {
		t.Fatalf("delete team with projects: %d", code)
	}
	if code, _ := ada.call("DELETE", "/api/v1/projects/"+otherProject["id"].(string), nil); code != 204 {
		t.Fatalf("delete project: %d", code)
	}
	if code, _ := ada.call("DELETE", "/api/v1/teams/"+other["id"].(string), nil); code != 204 {
		t.Fatalf("delete empty team: %d", code)
	}

	// The audit log saw it all.
	var actions int
	if err := a.pool.QueryRow(context.Background(), `SELECT count(DISTINCT action) FROM audit_log WHERE action LIKE 'file.%' OR action LIKE 'team.%' OR action LIKE 'project.%'`).Scan(&actions); err != nil || actions < 10 {
		t.Fatalf("audit actions = %d %v", actions, err)
	}
}

func TestAdminSeesEverything(t *testing.T) {
	a := newApp(t)
	ada := a.signIn("ada@example.com")
	admin := a.signIn("admin@example.com")
	team := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "Private"})
	if got := admin.must(200, "GET", "/api/v1/teams/"+team["id"].(string), nil); got["role"] != "owner" {
		t.Fatalf("admin role = %v", got["role"])
	}
}

func TestThumbnails(t *testing.T) {
	a := newApp(t)
	ada := a.signIn("ada@example.com")
	team := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "T"})
	project := ada.must(201, "POST", "/api/v1/teams/"+team["id"].(string)+"/projects", map[string]string{"name": "P"})
	file := ada.must(201, "POST", "/api/v1/projects/"+project["id"].(string)+"/files", map[string]string{"name": "F"})
	path := "/api/v1/files/" + file["id"].(string) + "/thumbnail"

	if res := ada.raw("GET", path, "", nil); res.StatusCode != 404 {
		t.Fatalf("no thumbnail yet: %d", res.StatusCode)
	}
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 100)...)
	if res := ada.raw("PUT", path, "image/png", bytes.NewReader([]byte("<svg/>"))); res.StatusCode != 415 {
		t.Fatalf("svg: %d", res.StatusCode)
	}
	if res := ada.raw("PUT", path, "image/png", bytes.NewReader(make([]byte, workspace.MaxThumbnail+1))); res.StatusCode != 413 {
		t.Fatalf("too large: %d", res.StatusCode)
	}
	if res := ada.raw("PUT", path, "image/png", bytes.NewReader(png)); res.StatusCode != 204 {
		t.Fatalf("put: %d", res.StatusCode)
	}
	res := ada.raw("GET", path, "", nil)
	got, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/png" || !bytes.Equal(got, png) {
		t.Fatalf("get: %d %s %d bytes", res.StatusCode, res.Header.Get("Content-Type"), len(got))
	}
	if f := ada.must(200, "GET", "/api/v1/files/"+file["id"].(string), nil); f["hasThumbnail"] != true {
		t.Fatalf("hasThumbnail = %v", f["hasThumbnail"])
	}
}
