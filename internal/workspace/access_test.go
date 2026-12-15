package workspace_test

import (
	"bytes"
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// TestPermissionMatrix checks every role, given at each level, against the
// actions it allows and refuses. Roles on a team or project reach the
// files below them.
func TestPermissionMatrix(t *testing.T) {
	a := newApp(t)
	owner := a.signIn("owner@example.com")
	target := a.signIn("target@example.com")

	type action struct {
		name string
		need int // lowest role rank that may do it; 0 means everyone signed in
		do   func(u *user, file string) int
	}
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 16)...)
	actions := []action{
		{"get file", 1, func(u *user, f string) int { c, _ := u.call("GET", "/api/v1/files/"+f, nil); return c }},
		{"list members", 1, func(u *user, f string) int { c, _ := u.call("GET", "/api/v1/files/"+f+"/members", nil); return c }},
		{"rename", 3, func(u *user, f string) int {
			c, _ := u.call("PATCH", "/api/v1/files/"+f, map[string]string{"name": "Renamed"})
			return c
		}},
		{"put thumbnail", 3, func(u *user, f string) int {
			res := u.raw("PUT", "/api/v1/files/"+f+"/thumbnail", "image/png", bytes.NewReader(png))
			res.Body.Close()
			return res.StatusCode
		}},
		{"create share link", 3, func(u *user, f string) int {
			c, _ := u.call("POST", "/api/v1/files/"+f+"/share-links", map[string]string{"role": "viewer"})
			return c
		}},
		{"add a viewer", 3, func(u *user, f string) int {
			c, _ := u.call("PUT", "/api/v1/files/"+f+"/members/"+target.id, map[string]string{"role": "viewer"})
			return c
		}},
		{"add an editor", 4, func(u *user, f string) int {
			c, _ := u.call("PUT", "/api/v1/files/"+f+"/members/"+target.id, map[string]string{"role": "editor"})
			return c
		}},
		{"trash", 3, func(u *user, f string) int { c, _ := u.call("POST", "/api/v1/files/"+f+"/trash", nil); return c }},
	}
	levels := []struct{ table, column, kind string }{
		{"team_members", "team_id", "team"},
		{"project_members", "project_id", "project"},
		{"file_members", "file_id", "file"},
	}
	roles := []string{"", "viewer", "commenter", "editor", "owner"}

	for _, level := range levels {
		for rank := 0; rank <= 4; rank++ {
			name := fmt.Sprintf("%s %s", level.kind, roles[rank])
			if rank == 0 {
				name = "no role"
			}
			t.Run(name, func(t *testing.T) {
				// A fresh team, project and file per case, owned by owner.
				team := owner.must(201, "POST", "/api/v1/teams", map[string]string{"name": "T"})
				project := owner.must(201, "POST", "/api/v1/teams/"+team["id"].(string)+"/projects", map[string]string{"name": "P"})
				file := owner.must(201, "POST", "/api/v1/projects/"+project["id"].(string)+"/files", map[string]string{"name": "F"})
				ids := map[string]string{"team": team["id"].(string), "project": project["id"].(string), "file": file["id"].(string)}
				u := a.signIn(fmt.Sprintf("u-%s-%d-%d@example.com", level.kind, rank, len(ids)))
				if rank > 0 {
					a.grant(level.table, level.column, ids[level.kind], u.id, rank)
				}
				for _, act := range actions {
					got := act.do(u, ids["file"])
					want := 403
					switch {
					case rank == 0:
						want = 404
					case rank >= act.need:
						want = 200
					}
					ok := got == want || (want == 200 && (got == 201 || got == 204))
					if !ok {
						t.Errorf("%s: %d, want %d", act.name, got, want)
					}
				}
			})
		}
	}
}

func TestMembers(t *testing.T) {
	a := newApp(t)
	ada := a.signIn("ada@example.com")
	bob := a.signIn("bob@example.com")
	cy := a.signIn("cy@example.com")
	team := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "T"})
	teamID := team["id"].(string)
	project := ada.must(201, "POST", "/api/v1/teams/"+teamID+"/projects", map[string]string{"name": "P"})
	file := ada.must(201, "POST", "/api/v1/projects/"+project["id"].(string)+"/files", nil)
	fileID := file["id"].(string)

	ada.must(200, "PUT", "/api/v1/teams/"+teamID+"/members/"+bob.id, map[string]string{"role": "editor"})
	ada.must(200, "PUT", "/api/v1/files/"+fileID+"/members/"+bob.id, map[string]string{"role": "viewer"})
	members := ada.list("/api/v1/files/" + fileID + "/members")
	roles := map[string]string{}
	for _, m := range members {
		u := m["user"].(map[string]any)
		roles[u["email"].(string)] = fmt.Sprintf("%v/%v/%v", m["role"], m["inherited"], m["inheritedFrom"])
	}
	// Ada owns the team (inherited) and the project (inherited) and the
	// file (direct, as its creator); Bob's team editor role beats his
	// direct file viewer role.
	if roles["ada@example.com"] != "owner/false/<nil>" || roles["bob@example.com"] != "editor/true/teams" {
		t.Fatalf("members = %v", roles)
	}

	// Bob, an editor, may add viewers but not editors, and not change an
	// owner.
	bob.must(200, "PUT", "/api/v1/teams/"+teamID+"/members/"+cy.id, map[string]string{"role": "commenter"})
	if code, _ := bob.call("PUT", "/api/v1/teams/"+teamID+"/members/"+cy.id, map[string]string{"role": "editor"}); code != 403 {
		t.Fatalf("editor makes editor: %d", code)
	}
	if code, _ := bob.call("DELETE", "/api/v1/teams/"+teamID+"/members/"+ada.id, nil); code != 403 {
		t.Fatalf("editor removes owner: %d", code)
	}
	if code, _ := ada.call("PUT", "/api/v1/teams/"+teamID+"/members/"+cy.id, map[string]string{"role": "admin"}); code != 400 {
		t.Fatalf("unknown role: %d", code)
	}
	if code, _ := ada.call("PUT", "/api/v1/teams/"+teamID+"/members/00000000-0000-0000-0000-000000000000", map[string]string{"role": "viewer"}); code != 404 {
		t.Fatalf("unknown user: %d", code)
	}

	// The last owner cannot leave or be demoted; with a second owner they can.
	if code, _ := ada.call("DELETE", "/api/v1/teams/"+teamID+"/members/"+ada.id, nil); code != 409 {
		t.Fatalf("last owner leaves: %d", code)
	}
	if code, _ := ada.call("PUT", "/api/v1/teams/"+teamID+"/members/"+ada.id, map[string]string{"role": "editor"}); code != 409 {
		t.Fatalf("last owner demoted: %d", code)
	}
	ada.must(200, "PUT", "/api/v1/teams/"+teamID+"/members/"+bob.id, map[string]string{"role": "owner"})
	if code, _ := ada.call("DELETE", "/api/v1/teams/"+teamID+"/members/"+ada.id, nil); code != 204 {
		t.Fatalf("owner leaves: %d", code)
	}
	// Cy, a commenter, may leave on his own.
	if code, _ := cy.call("DELETE", "/api/v1/teams/"+teamID+"/members/"+cy.id, nil); code != 204 {
		t.Fatalf("commenter leaves: %d", code)
	}
	if code, _ := cy.call("GET", "/api/v1/teams/"+teamID, nil); code != 404 {
		t.Fatalf("after leaving: %d", code)
	}
}

func TestShareLinks(t *testing.T) {
	a := newApp(t)
	ada := a.signIn("ada@example.com")
	guest := a.signIn("guest@example.com")
	team := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "T"})
	project := ada.must(201, "POST", "/api/v1/teams/"+team["id"].(string)+"/projects", map[string]string{"name": "P"})
	file := ada.must(201, "POST", "/api/v1/projects/"+project["id"].(string)+"/files", nil)
	fileID := file["id"].(string)

	if code, _ := ada.call("POST", "/api/v1/files/"+fileID+"/share-links", map[string]string{"role": "editor"}); code != 400 {
		t.Fatalf("editor link: %d", code)
	}
	link := ada.must(201, "POST", "/api/v1/files/"+fileID+"/share-links", map[string]string{"role": "commenter"})
	url := link["url"].(string)
	if !strings.HasPrefix(url, a.srv.URL+"/share/") {
		t.Fatalf("url = %q", url)
	}
	token := strings.TrimPrefix(url, a.srv.URL+"/share/")
	if got := ada.list("/api/v1/files/" + fileID + "/share-links"); len(got) != 1 || got[0]["url"] != nil {
		t.Fatalf("links = %v (the token must not be listed)", got)
	}

	if code, _ := guest.call("GET", "/api/v1/files/"+fileID, nil); code != 404 {
		t.Fatalf("before redeeming: %d", code)
	}
	if f := guest.must(200, "POST", "/api/v1/share/"+token, nil); f["role"] != "commenter" {
		t.Fatalf("redeemed = %v", f)
	}
	// Redeeming never lowers a role: Ada stays owner.
	if f := ada.must(200, "POST", "/api/v1/share/"+token, nil); f["role"] != "owner" {
		t.Fatalf("owner redeems = %v", f)
	}
	if code, _ := guest.call("POST", "/api/v1/share/nope", nil); code != 404 {
		t.Fatalf("bad token: %d", code)
	}

	// Revoking stops new redemptions; roles already given stay until removed.
	if code, _ := guest.call("DELETE", "/api/v1/share-links/"+link["id"].(string), nil); code != 403 {
		t.Fatalf("commenter revokes: %d", code)
	}
	if code, _ := ada.call("DELETE", "/api/v1/share-links/"+link["id"].(string), nil); code != 204 {
		t.Fatalf("revoke: %d", code)
	}
	late := a.signIn("late@example.com")
	if code, _ := late.call("POST", "/api/v1/share/"+token, nil); code != 404 {
		t.Fatalf("revoked link: %d", code)
	}
}

func TestShareLinkExpiry(t *testing.T) {
	a := newApp(t)
	ada := a.signIn("ada@example.com")
	team := ada.must(201, "POST", "/api/v1/teams", map[string]string{"name": "T"})
	project := ada.must(201, "POST", "/api/v1/teams/"+team["id"].(string)+"/projects", map[string]string{"name": "P"})
	fileID := ada.must(201, "POST", "/api/v1/projects/"+project["id"].(string)+"/files", nil)["id"].(string)
	links := "/api/v1/files/" + fileID + "/share-links"

	expiresIn := func(link map[string]any) time.Duration {
		t.Helper()
		at, err := time.Parse(time.RFC3339Nano, link["expiresAt"].(string))
		if err != nil {
			t.Fatal(err)
		}
		return time.Until(at)
	}
	// A day by default, or what the creator asks for.
	if d := expiresIn(ada.must(201, "POST", links, map[string]any{"role": "viewer"})); d < 23*time.Hour || d > 24*time.Hour {
		t.Fatalf("default expiry in %v", d)
	}
	if d := expiresIn(ada.must(201, "POST", links, map[string]any{"role": "viewer", "expiresInHours": 168})); d < 167*time.Hour || d > 168*time.Hour {
		t.Fatalf("week expiry in %v", d)
	}
	if never := ada.must(201, "POST", links, map[string]any{"role": "viewer", "expiresInHours": 0}); never["expiresAt"] != nil {
		t.Fatalf("never expires = %v", never)
	}
	for _, h := range []int{-1, 8761} {
		if code, _ := ada.call("POST", links, map[string]any{"role": "viewer", "expiresInHours": h}); code != 400 {
			t.Fatalf("%d hours: %d", h, code)
		}
	}

	// An expired link is not listed and gives no access.
	link := ada.must(201, "POST", links, map[string]any{"role": "commenter", "expiresInHours": 1})
	token := strings.TrimPrefix(link["url"].(string), a.srv.URL+"/share/")
	if _, err := a.pool.Exec(context.Background(), "UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE id = $1", link["id"]); err != nil {
		t.Fatal(err)
	}
	for _, l := range ada.list(links) {
		if l["id"] == link["id"] {
			t.Fatal("expired link is listed")
		}
	}
	guest := a.signIn("guest@example.com")
	if code, _ := guest.call("POST", "/api/v1/share/"+token, nil); code != 404 {
		t.Fatalf("expired link: %d", code)
	}
}
