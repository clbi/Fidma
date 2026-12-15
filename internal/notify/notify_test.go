package notify

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/comments"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/testdb"
	"github.com/clbi/fidma/internal/workspace"
)

type mux struct{ *http.ServeMux }

func (m mux) HandleAPI(pattern string, h http.HandlerFunc) { m.Handle(pattern, h) }

type sent struct{ to, subject, body string }

type fakeMailer struct {
	mu   sync.Mutex
	sent []sent
	fail bool
}

func (m *fakeMailer) Send(_ context.Context, to, subject, body string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail {
		return fmt.Errorf("smtp down")
	}
	m.sent = append(m.sent, sent{to, subject, body})
	return nil
}

type fixture struct {
	pool             *pgxpool.Pool
	handler          http.Handler
	svc              *Service
	mail             *fakeMailer
	file             uuid.UUID
	ada, bo, cy, out dbq.User
}

func setup(t *testing.T) *fixture {
	t.Helper()
	pool := testdb.New(t)
	ctx := context.Background()
	q := dbq.New(pool)
	user := func(name string) dbq.User {
		u, err := q.CreateUser(ctx, dbq.CreateUserParams{Email: strings.ToLower(name) + "@x.se", Name: name})
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	team, _ := q.CreateTeam(ctx, dbq.CreateTeamParams{Name: "T"})
	project, _ := q.CreateProject(ctx, dbq.CreateProjectParams{TeamID: team.ID, Name: "P"})
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "Landing page", SchemaVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{pool: pool, file: file.ID, ada: user("Ada"), bo: user("Bo"), cy: user("Cy"), out: user("Out"), mail: &fakeMailer{}}
	for _, u := range []dbq.User{f.ada, f.bo, f.cy} {
		if err := q.GrantFileRole(ctx, dbq.GrantFileRoleParams{FileID: file.ID, UserID: u.ID, Role: int16(access.Commenter)}); err != nil {
			t.Fatal(err)
		}
	}
	f.svc = New(pool, nil, "https://fidma.example.com/")
	f.svc.Mailer = f.mail
	cs := comments.New(pool, nil)
	cs.Notify = f.svc
	m := mux{http.NewServeMux()}
	cs.Register(m)
	f.svc.Register(m)
	f.handler = m
	return f
}

func (f *fixture) do(t *testing.T, u dbq.User, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: u}))
	w := httptest.NewRecorder()
	f.handler.ServeHTTP(w, r)
	if w.Code >= 400 {
		t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
	}
	return w
}

type list struct {
	Unread int64          `json:"unread"`
	Items  []Notification `json:"items"`
}

func (f *fixture) list(t *testing.T, u dbq.User) list {
	t.Helper()
	var l list
	if err := json.Unmarshal(f.do(t, u, "GET", "/api/v1/notifications", "").Body.Bytes(), &l); err != nil {
		t.Fatal(err)
	}
	return l
}

func TestMentionsAndReplies(t *testing.T) {
	f := setup(t)
	files := "/api/v1/files/" + f.file.String() + "/comments"
	// Ada starts a thread mentioning Bo (and Out, who has no access).
	w := f.do(t, f.ada, "POST", files, fmt.Sprintf(`{"body":"@Bo look","mentions":[%q,%q],"anchor":{"pageId":"p","x":0,"y":0}}`, f.bo.ID, f.out.ID))
	var th comments.Thread
	_ = json.Unmarshal(w.Body.Bytes(), &th)

	bo := f.list(t, f.bo)
	if bo.Unread != 1 || len(bo.Items) != 1 {
		t.Fatalf("bo: %+v", bo)
	}
	n := bo.Items[0]
	if n.Kind != KindMention || n.ActorName != "Ada" || n.ResourceName != "Landing page" || n.Excerpt != "@Bo look" ||
		n.Link != "/file/"+f.file.String()+"?comment="+th.ID.String() {
		t.Fatalf("mention %+v", n)
	}
	if l := f.list(t, f.out); len(l.Items) != 0 || l.Unread != 0 {
		t.Fatalf("out was told: %+v", l)
	}

	// Cy replies and mentions Bo: Bo gets one mention (not also a reply), Ada a reply.
	f.do(t, f.cy, "POST", files+"/"+th.ID.String()+"/replies", fmt.Sprintf(`{"body":"Agree @Bo","mentions":[%q]}`, f.bo.ID))
	bo = f.list(t, f.bo)
	if bo.Unread != 2 || bo.Items[0].Kind != KindMention || bo.Items[0].ActorName != "Cy" {
		t.Fatalf("bo after reply: %+v", bo)
	}
	ada := f.list(t, f.ada)
	if ada.Unread != 1 || ada.Items[0].Kind != KindReply || ada.Items[0].Excerpt != "Agree @Bo" {
		t.Fatalf("ada: %+v", ada)
	}
	if l := f.list(t, f.cy); l.Unread != 0 {
		t.Fatalf("cy notified of own reply: %+v", l)
	}

	// Marking read.
	f.do(t, f.bo, "POST", "/api/v1/notifications/read", fmt.Sprintf(`{"ids":[%q]}`, bo.Items[1].ID))
	if l := f.list(t, f.bo); l.Unread != 1 || l.Items[1].ReadAt == nil {
		t.Fatalf("after read: %+v", l)
	}
	f.do(t, f.bo, "POST", "/api/v1/notifications/read", `{"all":true}`)
	if l := f.list(t, f.bo); l.Unread != 0 {
		t.Fatalf("after read all: %+v", l)
	}
	// Someone else's ids are not touched.
	f.do(t, f.bo, "POST", "/api/v1/notifications/read", fmt.Sprintf(`{"ids":[%q]}`, ada.Items[0].ID))
	if l := f.list(t, f.ada); l.Unread != 1 {
		t.Fatalf("ada's marked by bo: %+v", l)
	}
}

func TestShare(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	err := pgx.BeginFunc(ctx, f.pool, func(tx pgx.Tx) error {
		return f.svc.Shared(ctx, tx, workspace.ShareEvent{Resource: "files", ID: f.file, UserID: f.bo.ID, Role: access.Editor, ActorID: f.ada.ID})
	})
	if err != nil {
		t.Fatal(err)
	}
	l := f.list(t, f.bo)
	if len(l.Items) != 1 || l.Items[0].Kind != KindShare || *l.Items[0].Role != "editor" || l.Items[0].Link != "/file/"+f.file.String() {
		t.Fatalf("share: %+v", l)
	}
	if got := Describe(l.Items[0]); got != "Ada made you an editor of the file Landing page" {
		t.Fatalf("describe: %q", got)
	}
}

// backdate makes every notification old enough to email.
func (f *fixture) backdate(t *testing.T) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(), `UPDATE notifications SET created_at = now() - interval '1 hour'`); err != nil {
		t.Fatal(err)
	}
}

func TestEmail(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	files := "/api/v1/files/" + f.file.String() + "/comments"
	f.do(t, f.ada, "POST", files, fmt.Sprintf(`{"body":"@Bo and @Cy","mentions":[%q,%q],"anchor":{"pageId":"p","x":0,"y":0}}`, f.bo.ID, f.cy.ID))

	// Not due yet.
	if err := f.svc.SendEmails(ctx); err != nil || len(f.mail.sent) != 0 {
		t.Fatalf("early: %v %+v", err, f.mail.sent)
	}
	// Cy turns email off; Bo is sent one.
	f.do(t, f.cy, "PUT", "/api/v1/notifications/settings", `{"email":false}`)
	f.backdate(t)
	if err := f.svc.SendEmails(ctx); err != nil {
		t.Fatal(err)
	}
	if len(f.mail.sent) != 1 || f.mail.sent[0].to != "bo@x.se" || f.mail.sent[0].subject != "[Fidma] Ada mentioned you in Landing page" ||
		!strings.Contains(f.mail.sent[0].body, "https://fidma.example.com/file/"+f.file.String()+"?comment=") {
		t.Fatalf("sent %+v", f.mail.sent)
	}
	// Each is handled once.
	if err := f.svc.SendEmails(ctx); err != nil || len(f.mail.sent) != 1 {
		t.Fatalf("again: %v %d", err, len(f.mail.sent))
	}
	var s settings
	_ = json.Unmarshal(f.do(t, f.cy, "GET", "/api/v1/notifications/settings", "").Body.Bytes(), &s)
	if s.Email || !s.EmailAvailable {
		t.Fatalf("settings %+v", s)
	}
}

func TestEmailRetriesAndReadOnesAreSkipped(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	files := "/api/v1/files/" + f.file.String() + "/comments"
	f.do(t, f.ada, "POST", files, fmt.Sprintf(`{"body":"@Bo @Cy","mentions":[%q,%q],"anchor":{"pageId":"p","x":0,"y":0}}`, f.bo.ID, f.cy.ID))
	f.do(t, f.cy, "POST", "/api/v1/notifications/read", `{"all":true}`)
	f.backdate(t)
	f.mail.fail = true
	if err := f.svc.SendEmails(ctx); err == nil {
		t.Fatal("no error from a failing mailer")
	}
	f.mail.fail = false
	if err := f.svc.SendEmails(ctx); err != nil {
		t.Fatal(err)
	}
	if len(f.mail.sent) != 1 || f.mail.sent[0].to != "bo@x.se" {
		t.Fatalf("sent %+v", f.mail.sent)
	}
}

func TestMessage(t *testing.T) {
	m := string(message("Fidma <f@x.se>", "bo@x.se", "Hej\nthere åäö", "line\n.dot", time.Unix(0, 0).UTC()))
	for _, want := range []string{"From: Fidma <f@x.se>\r\n", "Subject: =?utf-8?q?Hej_there_=C3=A5=C3=A4=C3=B6?=\r\n", "\r\n\r\nline\r\n..dot\r\n"} {
		if !strings.Contains(m, want) {
			t.Errorf("missing %q in %q", want, m)
		}
	}
}
