package assistant

import (
	"bufio"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/ai"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/comments"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/docjs"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/server"
	"github.com/clbi/fidma/internal/testdb"
	"github.com/clbi/fidma/internal/tools"
	"github.com/clbi/fidma/internal/workspace"
)

// script is a model that answers with the next prepared message and
// records what it was asked.
type script struct {
	mu       sync.Mutex
	replies  []ai.Message
	requests []ai.Request
}

func (s *script) Name() string  { return "fake" }
func (s *script) Model() string { return "fake-1" }
func (s *script) Converse(_ context.Context, req ai.Request, onText func(string)) (ai.Response, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.requests = append(s.requests, req)
	m := s.replies[0]
	s.replies = s.replies[1:]
	stop := "end_turn"
	for _, b := range m.Content {
		if b.Text != "" && onText != nil {
			onText(b.Text)
		}
		if b.ToolUse != nil {
			stop = "tool_use"
		}
	}
	return ai.Response{Message: m, StopReason: stop, Usage: ai.Usage{InputTokens: 10, OutputTokens: 5}}, nil
}

func use(id, name string, input any) ai.Block {
	b, _ := json.Marshal(input)
	return ai.Block{ToolUse: &ai.ToolUse{ID: id, Name: name, Input: b}}
}

func reply(blocks ...ai.Block) ai.Message { return ai.Message{Role: ai.RoleAssistant, Content: blocks} }

type event struct {
	name string
	data json.RawMessage
}

type done struct {
	Messages []ai.Message `json:"messages"`
	Pending  *ai.Pending  `json:"pending"`
}

func TestChat(t *testing.T) {
	pool := testdb.New(t)
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	q := dbq.New(pool)
	editor, _ := q.CreateUser(ctx, dbq.CreateUserParams{Email: "ed@x.se", Name: "Ed"})
	viewer, _ := q.CreateUser(ctx, dbq.CreateUserParams{Email: "vi@x.se", Name: "Vi"})
	stranger, _ := q.CreateUser(ctx, dbq.CreateUserParams{Email: "st@x.se", Name: "St"})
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

	h := server.New(server.Deps{Log: log, Authenticate: func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if id, err := uuid.Parse(r.Header.Get("X-Test-User")); err == nil {
				if u, err := q.GetUser(r.Context(), id); err == nil {
					r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: u}))
				}
			}
			next.ServeHTTP(w, r)
		})
	}})
	srv := httptest.NewServer(h)
	defer srv.Close()
	workspace.New(pool, log, srv.URL).Register(h)
	comments.New(pool, log).Register(h)
	docs, err := docjs.New(1)
	if err != nil {
		t.Fatal(err)
	}
	files := &tools.Files{Pool: pool, Hub: room.NewHub(room.NewPGStore(pool), log), Docs: docs}
	model := &script{}
	svc := &Service{Pool: pool, Log: log, Provider: model, MCP: MCP{Enabled: true, URL: srv.URL + "/mcp"},
		Env: tools.Env{API: tools.APICaller{Handler: h}, Files: files, BaseURL: srv.URL}}
	svc.Register(h)
	fid := file.ID.String()

	post := func(user uuid.UUID, body any) (int, []event) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest("POST", srv.URL+"/api/v1/files/"+fid+"/assistant", strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Test-User", user.String())
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var evs []event
		sc := bufio.NewScanner(res.Body)
		sc.Buffer(nil, 1<<20)
		var name string
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				name = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				evs = append(evs, event{name, json.RawMessage(strings.TrimPrefix(line, "data: "))})
			}
		}
		return res.StatusCode, evs
	}
	last := func(evs []event) done {
		t.Helper()
		if len(evs) == 0 || evs[len(evs)-1].name != "done" {
			t.Fatalf("no done event: %v", evs)
		}
		var d done
		if err := json.Unmarshal(evs[len(evs)-1].data, &d); err != nil {
			t.Fatal(err)
		}
		return d
	}
	user := func(text string) ai.Message {
		return ai.Message{Role: ai.RoleUser, Content: []ai.Block{{Text: text}}}
	}

	// Info.
	req, _ := http.NewRequest("GET", srv.URL+"/api/v1/assistant", nil)
	req.Header.Set("X-Test-User", viewer.ID.String())
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var info struct {
		Enabled bool
		Model   string
		MCP     struct{ URL string }
		Tools   []struct{ Name string }
	}
	_ = json.NewDecoder(res.Body).Decode(&info)
	res.Body.Close()
	if !info.Enabled || info.Model != "fake-1" || info.MCP.URL != srv.URL+"/mcp" || len(info.Tools) != len(tools.All()) {
		t.Fatalf("info = %+v", info)
	}

	// The editor asks for a frame: the model reads the file, then proposes a change.
	model.replies = []ai.Message{
		reply(ai.Block{Text: "Let me look."}, use("t1", "get_file", map[string]any{"fileId": fid})),
		reply(ai.Block{Text: "I'll add it."}, use("t2", "change_nodes", map[string]any{"fileId": fid, "operations": []any{
			map[string]any{"op": "createPage", "name": "Home", "ref": "p"},
			map[string]any{"op": "create", "type": "frame", "parentId": "$p", "fields": map[string]any{"name": "Hero", "width": 400, "height": 200}},
		}})),
	}
	status, evs := post(editor.ID, map[string]any{"messages": []ai.Message{user("Add a hero frame")}, "selection": []string{"n1"}, "pageId": "p0"})
	if status != 200 {
		t.Fatalf("status %d", status)
	}
	d := last(evs)
	if d.Pending == nil || len(d.Pending.Proposals) != 1 || len(d.Pending.Results) != 0 {
		t.Fatalf("pending = %+v", d.Pending)
	}
	if got := d.Pending.Proposals[0].Summary; got != `Change nodes: create page "Home", create frame "Hero"` {
		t.Fatalf("summary = %q", got)
	}
	if r := model.requests[0]; !strings.Contains(r.System, fid) || !strings.Contains(r.System, "n1") || !strings.Contains(r.System, "p0") || !hasTool(r, "change_nodes") {
		t.Fatalf("first request: %q %v", r.System, r.Tools)
	}
	var sawRead bool
	for _, e := range evs {
		if e.name == "tool" && strings.Contains(string(e.data), `"get_file"`) && strings.Contains(string(e.data), `"done"`) {
			sawRead = true
		}
	}
	if !sawRead {
		t.Fatalf("no done event for get_file: %v", evs)
	}

	// Nothing changed yet; approving runs the change.
	if tree, err := files.Read(auth.WithPrincipal(ctx, auth.Principal{User: editor}), fid, docjs.Read{Kind: "pages"}); err == nil && strings.Contains(string(tree), "Home") {
		t.Fatalf("changed before approval: %s", tree)
	}
	model.replies = []ai.Message{reply(ai.Block{Text: "Done."})}
	_, evs = post(editor.ID, map[string]any{"messages": d.Messages, "pending": d.Pending, "decisions": map[string]bool{"t2": true}})
	d = last(evs)
	if d.Pending != nil || d.Messages[len(d.Messages)-1].Content[0].Text != "Done." {
		t.Fatalf("after approval: %+v", d)
	}
	tree, err := files.Read(auth.WithPrincipal(ctx, auth.Principal{User: editor}), fid, docjs.Read{Kind: "pages"})
	if err != nil || !strings.Contains(string(tree), "Home") {
		t.Fatalf("pages = %s, %v", tree, err)
	}

	// A declined proposal tells the model and changes nothing.
	model.replies = []ai.Message{
		reply(use("t3", "add_comment", map[string]any{"fileId": fid, "text": "Too small"})),
		reply(ai.Block{Text: "OK, I won't."}),
	}
	_, evs = post(editor.ID, map[string]any{"messages": append(d.Messages, user("Comment on it"))})
	d = last(evs)
	if d.Pending == nil || d.Pending.Proposals[0].Summary != `Add comment: "Too small"` {
		t.Fatalf("comment proposal: %+v", d.Pending)
	}
	_, evs = post(editor.ID, map[string]any{"messages": d.Messages, "pending": d.Pending, "decisions": map[string]bool{"t3": false}})
	d = last(evs)
	results := d.Messages[len(d.Messages)-2].Content
	if len(results) != 1 || results[0].ToolResult == nil || results[0].ToolResult.Content != ai.Declined {
		t.Fatalf("declined: %+v", results)
	}

	// Viewers get only read tools.
	model.replies = []ai.Message{reply(ai.Block{Text: "Hi."})}
	if status, evs = post(viewer.ID, map[string]any{"messages": []ai.Message{user("Hi")}}); status != 200 {
		t.Fatalf("viewer status %d", status)
	}
	last(evs)
	if r := model.requests[len(model.requests)-1]; hasTool(r, "change_nodes") || hasTool(r, "add_comment") || !hasTool(r, "get_node_tree") || !strings.Contains(r.System, "only view") {
		t.Fatalf("viewer request: %v", r.Tools)
	}

	// No access is a 404, a bad request a 400, and no model a 403.
	if status, _ := post(stranger.ID, map[string]any{"messages": []ai.Message{user("Hi")}}); status != 404 {
		t.Fatalf("stranger: %d", status)
	}
	if status, _ := post(editor.ID, map[string]any{"messages": []ai.Message{}}); status != 400 {
		t.Fatalf("empty: %d", status)
	}
	svc.Provider = nil
	if status, _ := post(editor.ID, map[string]any{"messages": []ai.Message{user("Hi")}}); status != 403 {
		t.Fatalf("disabled: %d", status)
	}
}

func hasTool(r ai.Request, name string) bool {
	for _, t := range r.Tools {
		if t.Name == name {
			return true
		}
	}
	return false
}

func TestSummarize(t *testing.T) {
	in := `{"fileId":"f","operations":[{"op":"update","id":"a"},{"op":"update","id":"b"},{"op":"delete","id":"c"},{"op":"create","type":"rectangle"}]}`
	if got := Summarize("Change nodes", "change_nodes", json.RawMessage(in)); got != "Change nodes: create rectangle, update 2 nodes, delete 1 node" {
		t.Fatalf("got %q", got)
	}
	if got := Summarize("Reply to comment", "reply_comment", json.RawMessage(`{"text":"Yes"}`)); got != `Reply to comment: "Yes"` {
		t.Fatalf("got %q", got)
	}
}
