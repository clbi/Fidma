package versions

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/testdb"
)

type mux struct{ *http.ServeMux }

func (m mux) HandleAPI(pattern string, h http.HandlerFunc) { m.Handle(pattern, h) }

type fixture struct {
	pool                     *pgxpool.Pool
	handler                  http.Handler
	file                     uuid.UUID
	editor, viewer, stranger dbq.User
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
	f := &fixture{pool: pool, file: file.ID, editor: user("ed@x.se"), viewer: user("vi@x.se"), stranger: user("st@x.se")}
	for u, role := range map[uuid.UUID]access.Role{f.editor.ID: access.Editor, f.viewer.ID: access.Viewer} {
		if err := q.GrantFileRole(ctx, dbq.GrantFileRoleParams{FileID: file.ID, UserID: u, Role: int16(role)}); err != nil {
			t.Fatal(err)
		}
	}
	m := mux{http.NewServeMux()}
	New(pool, nil).Register(m)
	f.handler = m
	// The file's log: two updates.
	store := room.NewPGStore(pool)
	for i, d := range []string{"one", "two"} {
		if err := store.Append(ctx, file.ID.String(), room.Update{Seq: int64(i + 1), Data: []byte(d)}, ""); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func (f *fixture) do(t *testing.T, u *dbq.User, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, "/api/v1/files/"+f.file.String()+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if u != nil {
		r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: *u}))
	}
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

func TestNamedVersions(t *testing.T) {
	f := setup(t)
	w := f.do(t, &f.editor, "POST", "/versions", `{"name":" Before redesign "}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	var v Version
	_ = json.Unmarshal(w.Body.Bytes(), &v)
	if v.Kind != "named" || v.Name != "Before redesign" || v.UpToSeq != 2 || v.CreatedByName != "ed" {
		t.Fatalf("version %+v", v)
	}

	w = f.do(t, &f.viewer, "GET", "/versions", "")
	var list []Version
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	if w.Code != 200 || len(list) != 1 || list[0].ID != v.ID {
		t.Fatalf("list: %d %s", w.Code, w.Body)
	}

	w = f.do(t, &f.viewer, "GET", "/versions/"+itoa(v.ID)+"/content", "")
	parts, err := room.DecodeBundle(w.Body.Bytes())
	if w.Code != 200 || err != nil || len(parts) != 2 || !bytes.Equal(parts[1], []byte("two")) {
		t.Fatalf("content: %d %v %q", w.Code, err, parts)
	}

	w = f.do(t, &f.editor, "PATCH", "/versions/"+itoa(v.ID), `{"name":"Renamed"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"Renamed"`) {
		t.Fatalf("rename: %d %s", w.Code, w.Body)
	}
	if w := f.do(t, &f.editor, "DELETE", "/versions/"+itoa(v.ID), ""); w.Code != http.StatusNoContent {
		t.Fatalf("delete: %d", w.Code)
	}
	if w := f.do(t, &f.editor, "DELETE", "/versions/"+itoa(v.ID), ""); w.Code != http.StatusNotFound {
		t.Fatalf("delete again: %d", w.Code)
	}
}

func TestVersionAccess(t *testing.T) {
	f := setup(t)
	if w := f.do(t, &f.viewer, "POST", "/versions", `{"name":"x"}`); w.Code != http.StatusForbidden {
		t.Errorf("viewer create: %d", w.Code)
	}
	if w := f.do(t, &f.stranger, "GET", "/versions", ""); w.Code != http.StatusNotFound {
		t.Errorf("stranger list: %d", w.Code)
	}
	if w := f.do(t, nil, "GET", "/versions", ""); w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", w.Code)
	}
	if w := f.do(t, &f.editor, "POST", "/versions", `{"name":""}`); w.Code != http.StatusBadRequest {
		t.Errorf("empty name: %d", w.Code)
	}
	if w := f.do(t, &f.viewer, "GET", "/versions/999/content", ""); w.Code != http.StatusNotFound {
		t.Errorf("missing version: %d", w.Code)
	}
}

func TestCheckpointsCannotBeDeletedButCanBeNamed(t *testing.T) {
	f := setup(t)
	v, err := room.SaveVersion(context.Background(), f.pool, f.file, "checkpoint", "", uuid.NullUUID{})
	if err != nil {
		t.Fatal(err)
	}
	if w := f.do(t, &f.editor, "DELETE", "/versions/"+itoa(v.ID), ""); w.Code != http.StatusConflict {
		t.Fatalf("delete checkpoint: %d", w.Code)
	}
	w := f.do(t, &f.editor, "PATCH", "/versions/"+itoa(v.ID), `{"name":"Keep"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"kind":"named"`) {
		t.Fatalf("name checkpoint: %d %s", w.Code, w.Body)
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }
