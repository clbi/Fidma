package comments

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/testdb"
)

type mux struct{ *http.ServeMux }

func (m mux) HandleAPI(pattern string, h http.HandlerFunc) { m.Handle(pattern, h) }

type events struct{ got []Event }

func (e *events) CommentAdded(_ context.Context, _ pgx.Tx, ev Event) error {
	e.got = append(e.got, ev)
	return nil
}

type fixture struct {
	pool                                            *pgxpool.Pool
	handler                                         http.Handler
	file                                            uuid.UUID
	editor, commenter, commenter2, viewer, stranger dbq.User
	events                                          *events
}

func setup(t *testing.T) *fixture {
	t.Helper()
	pool := testdb.New(t)
	ctx := context.Background()
	q := dbq.New(pool)
	user := func(email string) dbq.User {
		u, err := q.CreateUser(ctx, dbq.CreateUserParams{Email: email, Name: strings.Split(email, "@")[0]})
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	team, _ := q.CreateTeam(ctx, dbq.CreateTeamParams{Name: "T"})
	project, _ := q.CreateProject(ctx, dbq.CreateProjectParams{TeamID: team.ID, Name: "P"})
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "F", SchemaVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{
		pool: pool, file: file.ID, events: &events{},
		editor: user("ed@x.se"), commenter: user("co@x.se"), commenter2: user("co2@x.se"),
		viewer: user("vi@x.se"), stranger: user("st@x.se"),
	}
	for u, role := range map[uuid.UUID]access.Role{
		f.editor.ID: access.Editor, f.commenter.ID: access.Commenter, f.commenter2.ID: access.Commenter, f.viewer.ID: access.Viewer,
	} {
		if err := q.GrantFileRole(ctx, dbq.GrantFileRoleParams{FileID: file.ID, UserID: u, Role: int16(role)}); err != nil {
			t.Fatal(err)
		}
	}
	m := mux{http.NewServeMux()}
	s := New(pool, nil)
	s.Notify = f.events
	s.Register(m)
	f.handler = m
	return f
}

func (f *fixture) do(t *testing.T, u *dbq.User, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, "/api/v1/files/"+f.file.String()+"/comments"+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if u != nil {
		r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: *u}))
	}
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

func decode[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %s: %v", w.Body, err)
	}
	return v
}

func (f *fixture) start(t *testing.T, u *dbq.User, body string) Thread {
	t.Helper()
	w := f.do(t, u, "POST", "", body)
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	return decode[Thread](t, w)
}

func TestThreadLifecycle(t *testing.T) {
	f := setup(t)
	body := fmt.Sprintf(`{"body":" Hi @vi and @st ","mentions":[%q,%q],"anchor":{"pageId":"p1","x":10,"y":20,"nodeId":"n1","offsetX":3,"offsetY":4}}`, f.viewer.ID, f.stranger.ID)
	th := f.start(t, &f.commenter, body)
	if th.Number != 1 || th.Anchor.PageID != "p1" || th.Anchor.NodeID == nil || *th.Anchor.NodeID != "n1" || *th.Anchor.OffsetX != 3 {
		t.Fatalf("thread %+v", th)
	}
	if len(th.Comments) != 1 || th.Comments[0].Body != "Hi @vi and @st" || th.Comments[0].AuthorName != "co" {
		t.Fatalf("comments %+v", th.Comments)
	}
	// The stranger has no access to the file, so is not mentioned.
	if m := th.Comments[0].Mentions; len(m) != 1 || m[0].UserID != f.viewer.ID || m[0].Name != "vi" {
		t.Fatalf("mentions %+v", m)
	}
	if len(f.events.got) != 1 || f.events.got[0].Reply || len(f.events.got[0].Mentioned) != 1 {
		t.Fatalf("events %+v", f.events.got)
	}

	second := f.start(t, &f.editor, `{"body":"Page pin","anchor":{"pageId":"p1","x":1,"y":2}}`)
	if second.Number != 2 || second.Anchor.NodeID != nil {
		t.Fatalf("second %+v", second)
	}

	// Resolve, then a reply reopens it.
	w := f.do(t, &f.commenter2, "PATCH", "/"+th.ID.String(), `{"resolved":true}`)
	if got := decode[Thread](t, w); w.Code != 200 || got.ResolvedAt == nil || *got.ResolvedBy != f.commenter2.ID {
		t.Fatalf("resolve: %d %s", w.Code, w.Body)
	}
	list := decode[[]Thread](t, f.do(t, &f.viewer, "GET", "", ""))
	if len(list) != 1 || list[0].ID != second.ID {
		t.Fatalf("open threads %+v", list)
	}
	list = decode[[]Thread](t, f.do(t, &f.viewer, "GET", "?resolved=resolved", ""))
	if len(list) != 1 || list[0].ID != th.ID {
		t.Fatalf("resolved threads %+v", list)
	}
	w = f.do(t, &f.commenter2, "POST", "/"+th.ID.String()+"/replies", `{"body":"Not done"}`)
	got := decode[Thread](t, w)
	if w.Code != http.StatusCreated || got.ResolvedAt != nil || len(got.Comments) != 2 {
		t.Fatalf("reply: %d %s", w.Code, w.Body)
	}
	if ev := f.events.got[len(f.events.got)-1]; !ev.Reply || ev.Author.ID != f.commenter2.ID {
		t.Fatalf("reply event %+v", ev)
	}
	reply := got.Comments[1]

	// Only the author edits; the author or an editor deletes a reply.
	if w := f.do(t, &f.commenter, "PATCH", "/"+th.ID.String()+"/replies/"+reply.ID.String(), `{"body":"x"}`); w.Code != http.StatusForbidden {
		t.Fatalf("edit by other: %d", w.Code)
	}
	w = f.do(t, &f.commenter2, "PATCH", "/"+th.ID.String()+"/replies/"+reply.ID.String(), `{"body":"Done now"}`)
	if got := decode[Thread](t, w); w.Code != 200 || got.Comments[1].Body != "Done now" || got.Comments[1].EditedAt == nil {
		t.Fatalf("edit: %d %s", w.Code, w.Body)
	}
	if w := f.do(t, &f.commenter, "DELETE", "/"+th.ID.String()+"/replies/"+reply.ID.String(), ""); w.Code != http.StatusForbidden {
		t.Fatalf("delete by other commenter: %d", w.Code)
	}
	if w := f.do(t, &f.editor, "DELETE", "/"+th.ID.String()+"/replies/"+th.Comments[0].ID.String(), ""); w.Code != http.StatusConflict {
		t.Fatalf("delete first comment: %d", w.Code)
	}
	if w := f.do(t, &f.editor, "DELETE", "/"+th.ID.String()+"/replies/"+reply.ID.String(), ""); w.Code != http.StatusNoContent {
		t.Fatalf("delete by editor: %d", w.Code)
	}

	// Moving: only the starter or an editor.
	move := `{"anchor":{"pageId":"p2","x":5,"y":6}}`
	if w := f.do(t, &f.commenter2, "PATCH", "/"+th.ID.String(), move); w.Code != http.StatusForbidden {
		t.Fatalf("move by other: %d", w.Code)
	}
	w = f.do(t, &f.commenter, "PATCH", "/"+th.ID.String(), move)
	if got := decode[Thread](t, w); w.Code != 200 || got.Anchor.PageID != "p2" || got.Anchor.NodeID != nil {
		t.Fatalf("move: %d %s", w.Code, w.Body)
	}

	if w := f.do(t, &f.commenter2, "DELETE", "/"+th.ID.String(), ""); w.Code != http.StatusForbidden {
		t.Fatalf("delete thread by other: %d", w.Code)
	}
	if w := f.do(t, &f.commenter, "DELETE", "/"+th.ID.String(), ""); w.Code != http.StatusNoContent {
		t.Fatalf("delete thread: %d", w.Code)
	}
	if list := decode[[]Thread](t, f.do(t, &f.viewer, "GET", "?resolved=all", "")); len(list) != 1 {
		t.Fatalf("after delete %+v", list)
	}
}

func TestCommentAccessAndValidation(t *testing.T) {
	f := setup(t)
	ok := `{"body":"x","anchor":{"pageId":"p","x":0,"y":0}}`
	if w := f.do(t, &f.viewer, "POST", "", ok); w.Code != http.StatusForbidden {
		t.Errorf("viewer comments: %d", w.Code)
	}
	if w := f.do(t, &f.stranger, "GET", "", ""); w.Code != http.StatusNotFound {
		t.Errorf("stranger lists: %d", w.Code)
	}
	if w := f.do(t, nil, "GET", "", ""); w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", w.Code)
	}
	for _, bad := range []string{
		`{"body":"  ","anchor":{"pageId":"p","x":0,"y":0}}`,
		`{"body":"x"}`,
		`{"body":"x","anchor":{"pageId":"","x":0,"y":0}}`,
		`{"body":"x","anchor":{"pageId":"p","x":1e300,"y":0}}`,
		`{"body":"` + strings.Repeat("a", 5001) + `","anchor":{"pageId":"p","x":0,"y":0}}`,
	} {
		if w := f.do(t, &f.commenter, "POST", "", bad); w.Code != http.StatusBadRequest {
			t.Errorf("%.60s: %d", bad, w.Code)
		}
	}
	if w := f.do(t, &f.viewer, "GET", "?resolved=maybe", ""); w.Code != http.StatusBadRequest {
		t.Errorf("bad filter: %d", w.Code)
	}
	if w := f.do(t, &f.commenter, "PATCH", "/"+uuid.NewString(), `{"resolved":true}`); w.Code != http.StatusNotFound {
		t.Errorf("missing thread: %d", w.Code)
	}
}
