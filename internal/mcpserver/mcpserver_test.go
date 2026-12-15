package mcpserver

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/comments"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/docjs"
	"github.com/clbi/fidma/internal/oauth"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/server"
	"github.com/clbi/fidma/internal/testdb"
	"github.com/clbi/fidma/internal/tools"
	"github.com/clbi/fidma/internal/workspace"
)

// asUser stands in for the session middleware: the X-Test-User header
// signs a request in.
func asUser(pool interface {
	dbq.DBTX
}) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if id, err := uuid.Parse(r.Header.Get("X-Test-User")); err == nil {
				u, err := dbq.New(pool).GetUser(r.Context(), id)
				if err == nil {
					r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: u}))
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

type bearer struct{ token string }

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func TestOAuthAndTools(t *testing.T) {
	pool := testdb.New(t)
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	q := dbq.New(pool)
	editor, _ := q.CreateUser(ctx, dbq.CreateUserParams{Email: "ed@x.se", Name: "Ed"})
	viewer, _ := q.CreateUser(ctx, dbq.CreateUserParams{Email: "vi@x.se", Name: "Vi"})
	team, _ := q.CreateTeam(ctx, dbq.CreateTeamParams{Name: "T"})
	project, _ := q.CreateProject(ctx, dbq.CreateProjectParams{TeamID: team.ID, Name: "P"})
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "Landing", SchemaVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	for u, role := range map[uuid.UUID]access.Role{editor.ID: access.Editor, viewer.ID: access.Viewer} {
		if err := q.SetTeamMember(ctx, dbq.SetTeamMemberParams{TeamID: team.ID, UserID: u, Role: int16(role)}); err != nil {
			t.Fatal(err)
		}
	}

	h := server.New(server.Deps{Log: log, Authenticate: asUser(pool)})
	srv := httptest.NewServer(h)
	defer srv.Close()
	workspace.New(pool, log, srv.URL).Register(h)
	comments.New(pool, log).Register(h)
	o := oauth.New(pool, log, srv.URL, true)
	o.Register(h)
	docs, err := docjs.New(1)
	if err != nil {
		t.Fatal(err)
	}
	store := room.NewPGStore(pool)
	hub := room.NewHub(store, log)
	m := &Server{Pool: pool, OAuth: o, Log: log, Enabled: true, Write: true,
		Env: tools.Env{API: tools.APICaller{Handler: h}, Files: &tools.Files{Pool: pool, Hub: hub, Docs: docs}, BaseURL: srv.URL}}
	h.HandlePublic("/mcp", m.Handler())

	// Without a token, /mcp points at the OAuth metadata.
	res, err := http.Post(srv.URL+"/mcp", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 401 || !strings.Contains(res.Header.Get("WWW-Authenticate"), "/.well-known/oauth-protected-resource/mcp") {
		t.Fatalf("no token: %d %q", res.StatusCode, res.Header.Get("WWW-Authenticate"))
	}

	connect := func(user dbq.User, scope string) *mcp.ClientSession {
		t.Helper()
		redirect := "http://127.0.0.1:7777/callback"
		res, err := http.Post(srv.URL+"/oauth/register", "application/json",
			strings.NewReader(`{"client_name":"Test app","redirect_uris":["`+redirect+`"]}`))
		if err != nil {
			t.Fatal(err)
		}
		var reg struct {
			ClientID string `json:"client_id"`
		}
		_ = json.NewDecoder(res.Body).Decode(&reg)
		res.Body.Close()
		if res.StatusCode != 201 {
			t.Fatalf("register: %d", res.StatusCode)
		}
		verifier := strings.Repeat("v", 50)
		body, _ := json.Marshal(map[string]any{"approve": true, "client_id": reg.ClientID, "redirect_uri": redirect, "response_type": "code",
			"code_challenge": oauth.PKCEChallenge(verifier), "code_challenge_method": "S256", "scope": scope, "state": "s1"})
		req, _ := http.NewRequest("POST", srv.URL+"/api/v1/oauth/authorize", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Test-User", user.ID.String())
		res, err = http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var dec struct{ Redirect string }
		_ = json.NewDecoder(res.Body).Decode(&dec)
		res.Body.Close()
		u, _ := url.Parse(dec.Redirect)
		code := u.Query().Get("code")
		if code == "" || u.Query().Get("state") != "s1" {
			t.Fatalf("authorize: %d %q", res.StatusCode, dec.Redirect)
		}
		res, err = http.PostForm(srv.URL+"/oauth/token", url.Values{"grant_type": {"authorization_code"}, "code": {code},
			"client_id": {reg.ClientID}, "redirect_uri": {redirect}, "code_verifier": {verifier}, "resource": {srv.URL + "/mcp"}})
		if err != nil {
			t.Fatal(err)
		}
		var ts oauth.TokenSet
		_ = json.NewDecoder(res.Body).Decode(&ts)
		res.Body.Close()
		if ts.AccessToken == "" {
			t.Fatalf("token: %d", res.StatusCode)
		}
		c := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
		s, err := c.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: srv.URL + "/mcp", HTTPClient: &http.Client{Transport: bearer{ts.AccessToken}}}, nil)
		if err != nil {
			t.Fatalf("connect: %v", err)
		}
		t.Cleanup(func() { _ = s.Close() })
		return s
	}
	call := func(s *mcp.ClientSession, name string, args map[string]any, out any) (string, bool) {
		t.Helper()
		res, err := s.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		text := res.Content[0].(*mcp.TextContent).Text
		if !res.IsError && out != nil {
			if err := json.Unmarshal([]byte(text), out); err != nil {
				t.Fatalf("%s: %v: %s", name, err, text)
			}
		}
		return text, res.IsError
	}

	ed := connect(editor, "mcp:read mcp:write")
	list, err := ed.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(list.Tools, func(tl *mcp.Tool) bool { return tl.Name == "change_nodes" }) {
		t.Fatal("editor lacks change_nodes")
	}
	var files struct {
		Teams []struct {
			Projects []struct {
				Files []struct{ ID, Name string }
			}
		}
	}
	call(ed, "list_files", map[string]any{"query": "land"}, &files)
	if files.Teams[0].Projects[0].Files[0].ID != file.ID.String() {
		t.Fatalf("files = %+v", files)
	}
	fid := file.ID.String()

	// The file was never opened: the first edit creates its first page.
	var changed struct {
		Created map[string]string
	}
	if text, isErr := call(ed, "change_nodes", map[string]any{"fileId": fid, "operations": []any{
		map[string]any{"op": "createPage", "name": "Second", "ref": "p"},
		map[string]any{"op": "create", "type": "frame", "parentId": "$p", "ref": "hero", "fields": map[string]any{"name": "Hero", "x": 40, "y": 30, "width": 800, "height": 400}},
		map[string]any{"op": "create", "type": "text", "parentId": "$hero", "ref": "title", "fields": map[string]any{"characters": "Welcome", "x": 10}},
	}}, &changed); isErr {
		t.Fatalf("change_nodes: %s", text)
	}
	var tree struct {
		Nodes []struct {
			Name     string
			Children []struct {
				Name     string
				Children []struct{ Characters string }
			}
		}
	}
	call(ed, "get_node_tree", map[string]any{"fileId": fid, "nodeId": changed.Created["p"]}, &tree)
	if tree.Nodes[0].Children[0].Name != "Hero" || tree.Nodes[0].Children[0].Children[0].Characters != "Welcome" {
		t.Fatalf("tree = %+v", tree)
	}
	// Stored as an ordinary update by the editor.
	stored, _ := store.Load(ctx, fid)
	if stored.Head() != 1 {
		t.Fatalf("head = %d", stored.Head())
	}
	if text, isErr := call(ed, "change_nodes", map[string]any{"fileId": fid, "operations": []any{
		map[string]any{"op": "update", "id": "nope", "fields": map[string]any{"name": "x"}},
	}}, nil); !isErr || !strings.Contains(text, "no node nope") {
		t.Fatalf("bad edit: %s", text)
	}
	if text, isErr := call(ed, "add_comment", map[string]any{"fileId": fid, "text": "Looks good", "nodeId": changed.Created["title"]}, nil); isErr {
		t.Fatalf("add_comment: %s", text)
	}
	var threads []struct {
		Anchor struct {
			X, Y float64
		}
	}
	call(ed, "list_comments", map[string]any{"fileId": fid}, &threads)
	if len(threads) != 1 || threads[0].Anchor.X != 50 || threads[0].Anchor.Y != 30 {
		t.Fatalf("threads = %+v", threads)
	}

	// create_file makes a file with its first page, ready to draw in.
	var created struct{ ID, Name, PageID string }
	if text, isErr := call(ed, "create_file", map[string]any{"projectId": project.ID.String(), "name": "Flow", "pageName": "Process"}, &created); isErr {
		t.Fatalf("create_file: %s", text)
	}
	var newFile struct {
		Name  string
		Pages []struct{ ID, Name string }
	}
	call(ed, "get_file", map[string]any{"fileId": created.ID}, &newFile)
	if newFile.Name != "Flow" || len(newFile.Pages) != 1 || newFile.Pages[0].Name != "Process" || newFile.Pages[0].ID != created.PageID {
		t.Fatalf("created file = %+v, %+v", created, newFile)
	}

	// A viewer reads but cannot change, even with the write scope.
	vi := connect(viewer, "mcp:write")
	if text, isErr := call(vi, "find_nodes", map[string]any{"fileId": fid, "query": "welcome"}, nil); isErr || !strings.Contains(text, "Welcome") {
		t.Fatalf("find: %s", text)
	}
	if text, isErr := call(vi, "change_nodes", map[string]any{"fileId": fid, "operations": []any{map[string]any{"op": "createPage"}}}, nil); !isErr || !strings.Contains(text, "editor") {
		t.Fatalf("viewer edit: %s", text)
	}
	if _, isErr := call(vi, "create_file", map[string]any{"projectId": project.ID.String()}, nil); !isErr {
		t.Fatal("viewer created a file")
	}
	// A read-only grant does not see the write tools.
	ro := connect(editor, "mcp:read")
	list, _ = ro.ListTools(ctx, nil)
	if slices.ContainsFunc(list.Tools, func(tl *mcp.Tool) bool { return tl.Annotations != nil && !tl.Annotations.ReadOnlyHint }) {
		t.Fatal("read-only grant has write tools")
	}
}
