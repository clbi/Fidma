package libraries

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/testdb"
)

type mux struct{ *http.ServeMux }

func (m mux) HandleAPI(pattern string, h http.HandlerFunc) { m.Handle(pattern, h) }

type fixture struct {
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
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "Kit", SchemaVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{file: file.ID, editor: user("ed@x.se"), viewer: user("vi@x.se"), stranger: user("st@x.se")}
	for u, role := range map[uuid.UUID]access.Role{f.editor.ID: access.Editor, f.viewer.ID: access.Viewer} {
		if err := q.GrantFileRole(ctx, dbq.GrantFileRoleParams{FileID: file.ID, UserID: u, Role: int16(role)}); err != nil {
			t.Fatal(err)
		}
	}
	m := mux{http.NewServeMux()}
	New(pool, nil).Register(m)
	f.handler = m
	return f
}

func (f *fixture) do(t *testing.T, u *dbq.User, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if u != nil {
		r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: *u}))
	}
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	return w
}

const kit = `{"description":"Buttons","content":{
	"nodes":[{"id":"c1","type":"component"},{"id":"r1","type":"rectangle"},{"id":"s1","type":"component-set"}],
	"styles":[{"id":"st1","type":"fill"}],
	"variables":[{"id":"v1"},{"id":"v2"}],
	"variableCollections":[{"id":"vc1"}]}}`

func TestPublishListGetUnpublish(t *testing.T) {
	f := setup(t)
	own := "/api/v1/files/" + f.file.String() + "/library"

	if w := f.do(t, &f.editor, "GET", own, ""); w.Code != http.StatusNotFound {
		t.Fatalf("unpublished: %d", w.Code)
	}
	if w := f.do(t, &f.viewer, "PUT", own, kit); w.Code != http.StatusForbidden {
		t.Fatalf("viewer publish: %d", w.Code)
	}
	for v := int64(1); v <= 2; v++ {
		w := f.do(t, &f.editor, "PUT", own, kit)
		if w.Code != http.StatusOK {
			t.Fatalf("publish: %d %s", w.Code, w.Body)
		}
		var s Summary
		_ = json.Unmarshal(w.Body.Bytes(), &s)
		if s.Version != v || s.Name != "Kit" || s.Components != 2 || s.Styles != 1 || s.Variables != 2 || s.PublishedByName != "ed" {
			t.Fatalf("summary %d: %+v", v, s)
		}
	}

	w := f.do(t, &f.viewer, "GET", "/api/v1/libraries", "")
	var list []Summary
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	if w.Code != http.StatusOK || len(list) != 1 || list[0].FileID != f.file {
		t.Fatalf("viewer list: %d %s", w.Code, w.Body)
	}
	w = f.do(t, &f.stranger, "GET", "/api/v1/libraries", "")
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatalf("stranger list: %d %s", w.Code, w.Body)
	}
	if w := f.do(t, &f.stranger, "GET", "/api/v1/libraries/"+f.file.String(), ""); w.Code != http.StatusNotFound {
		t.Fatalf("stranger get: %d", w.Code)
	}

	w = f.do(t, &f.viewer, "GET", "/api/v1/libraries/"+f.file.String(), "")
	var lib Library
	_ = json.Unmarshal(w.Body.Bytes(), &lib)
	var content Content
	_ = json.Unmarshal(lib.Content, &content)
	if w.Code != http.StatusOK || lib.Version != 2 || len(content.Nodes) != 3 || len(content.VariableCollections) != 1 {
		t.Fatalf("get: %d %s", w.Code, w.Body)
	}

	if w := f.do(t, &f.editor, "DELETE", own, ""); w.Code != http.StatusNoContent {
		t.Fatalf("unpublish: %d", w.Code)
	}
	if w := f.do(t, &f.editor, "DELETE", own, ""); w.Code != http.StatusNotFound {
		t.Fatalf("unpublish twice: %d", w.Code)
	}
	if w := f.do(t, &f.viewer, "GET", "/api/v1/libraries/"+f.file.String(), ""); w.Code != http.StatusNotFound {
		t.Fatalf("get after unpublish: %d", w.Code)
	}
}

func TestPublishValidates(t *testing.T) {
	f := setup(t)
	own := "/api/v1/files/" + f.file.String() + "/library"
	for name, body := range map[string]string{
		"empty":     `{"content":{"nodes":[],"styles":[],"variables":[],"variableCollections":[]}}`,
		"missing":   `{"content":{"nodes":[{"id":"c","type":"component"}]}}`,
		"bad node":  `{"content":{"nodes":[{"type":"component"}],"styles":[],"variables":[],"variableCollections":[]}}`,
		"unknown":   `{"extra":1,"content":{"nodes":[],"styles":[{}],"variables":[],"variableCollections":[]}}`,
		"not json":  `{`,
		"long desc": `{"description":"` + strings.Repeat("x", 2001) + `","content":{"nodes":[],"styles":[{}],"variables":[],"variableCollections":[]}}`,
	} {
		w := f.do(t, &f.editor, "PUT", own, body)
		if w.Code != http.StatusBadRequest && w.Code != http.StatusUnprocessableEntity {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	if w := f.do(t, nil, "GET", "/api/v1/libraries", ""); w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", w.Code)
	}
}
