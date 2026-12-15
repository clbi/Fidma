package main

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/testdb"
)

func TestFileRoomAccess(t *testing.T) {
	pool := testdb.New(t)
	ctx := context.Background()
	q := dbq.New(pool)
	user := func(email string) dbq.User {
		u, err := q.CreateUser(ctx, dbq.CreateUserParams{Email: email, Name: email})
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	team, err := q.CreateTeam(ctx, dbq.CreateTeamParams{Name: "Team"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := q.CreateProject(ctx, dbq.CreateProjectParams{TeamID: team.ID, Name: "Project"})
	if err != nil {
		t.Fatal(err)
	}
	file, err := q.CreateFile(ctx, dbq.CreateFileParams{ProjectID: project.ID, Name: "File", SchemaVersion: 1})
	if err != nil {
		t.Fatal(err)
	}
	grant := func(u dbq.User, role access.Role) dbq.User {
		if err := q.GrantFileRole(ctx, dbq.GrantFileRoleParams{FileID: file.ID, UserID: u.ID, Role: int16(role)}); err != nil {
			t.Fatal(err)
		}
		return u
	}
	editor := grant(user("editor@example.com"), access.Editor)
	viewer := grant(user("viewer@example.com"), access.Viewer)
	stranger := user("stranger@example.com")

	authorize := fileRoomAccess(pool)
	try := func(u *dbq.User, fileID string) (room.Access, error) {
		r := httptest.NewRequest("GET", "/rooms/"+fileID, nil)
		if u != nil {
			r = r.WithContext(auth.WithPrincipal(r.Context(), auth.Principal{User: *u}))
		}
		return authorize(r, fileID)
	}

	if acc, err := try(&editor, file.ID.String()); err != nil || !acc.CanEdit || acc.Peer.UserID != editor.ID.String() {
		t.Errorf("editor: %+v %v", acc, err)
	}
	if acc, err := try(&viewer, file.ID.String()); err != nil || acc.CanEdit {
		t.Errorf("viewer: %+v %v", acc, err)
	}
	if _, err := try(&stranger, file.ID.String()); !errors.Is(err, room.ErrNotFound) {
		t.Errorf("stranger: %v", err)
	}
	if _, err := try(nil, file.ID.String()); !errors.Is(err, room.ErrUnauthenticated) {
		t.Errorf("signed out: %v", err)
	}
	if _, err := try(&editor, "00000000-0000-0000-0000-000000000001"); !errors.Is(err, room.ErrNotFound) {
		t.Errorf("missing file: %v", err)
	}
}
