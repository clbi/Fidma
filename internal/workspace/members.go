package workspace

import (
	"errors"
	"net/http"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

// resource is a team, project or file whose members are managed.
type resource struct {
	kind   string // teams, projects or files
	id     uuid.UUID
	teamID uuid.UUID
	projID uuid.UUID
	role   access.Role // the caller's role on it
}

// singular is the resource kind as the audit log names it.
func (r resource) singular() string { return strings.TrimSuffix(r.kind, "s") }

// loadResource reads the resource in the path and the caller's role on it.
func (s *Service) loadResource(c *call) (resource, bool) {
	res := resource{kind: c.r.PathValue("resource")}
	id, ok := c.pathID("resourceId")
	if !ok {
		return res, false
	}
	res.id = id
	q := dbq.New(s.pool)
	var err error
	switch res.kind {
	case "teams":
		var t dbq.GetTeamRow
		t, err = q.GetTeam(c.ctx(), dbq.GetTeamParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
		res.teamID, res.role = t.ID, access.Role(t.Role)
	case "projects":
		var p dbq.GetProjectRow
		p, err = q.GetProject(c.ctx(), dbq.GetProjectParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
		res.teamID, res.projID, res.role = p.TeamID, p.ID, access.Role(p.Role)
		if err == nil && p.TrashedAt != nil {
			res.role = access.None
		}
	case "files":
		var f dbq.GetFileWithRoleRow
		f, err = q.GetFileWithRole(c.ctx(), dbq.GetFileWithRoleParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
		res.teamID, res.projID, res.role = f.TeamID, f.ProjectID, access.Role(f.Role)
		if err == nil && (f.TrashedAt != nil || f.ProjectTrashed) {
			res.role = access.None
		}
	default:
		c.notFound()
		return res, false
	}
	if err != nil {
		s.fail(c, "load "+res.kind, err)
		return res, false
	}
	if res.role == access.None {
		c.notFound()
		return res, false
	}
	return res, true
}

type memberJSON struct {
	User          any         `json:"user"`
	Role          access.Role `json:"role"`
	Inherited     bool        `json:"inherited"`
	InheritedFrom string      `json:"inheritedFrom,omitempty"`
}

type memberRow struct {
	role                   int16
	id                     uuid.UUID
	email, name, avatarURL string
}

func (s *Service) listMembers(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	res, ok := s.loadResource(c)
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	// Collect roles from the top down; a direct role wins only when it is
	// at least as high as an inherited one.
	type entry struct {
		row  memberRow
		role access.Role
		from string // "" for a direct role
	}
	byUser := map[uuid.UUID]*entry{}
	add := func(rows []memberRow, from string) {
		for _, m := range rows {
			e, seen := byUser[m.id]
			if !seen {
				byUser[m.id] = &entry{row: m, role: access.Role(m.role), from: from}
				continue
			}
			if access.Role(m.role) > e.role || (from == "" && access.Role(m.role) == e.role) {
				e.role, e.from = access.Role(m.role), from
			}
		}
	}
	levels := []struct {
		kind string
		load func() ([]memberRow, error)
	}{
		{"teams", func() ([]memberRow, error) { return rowsOf(q.ListTeamMembers(c.ctx(), res.teamID)) }},
		{"projects", func() ([]memberRow, error) { return rowsOf(q.ListProjectMembers(c.ctx(), res.projID)) }},
		{"files", func() ([]memberRow, error) { return rowsOf(q.ListFileMembers(c.ctx(), res.id)) }},
	}
	for _, l := range levels {
		if l.kind == "projects" && res.kind == "teams" || l.kind == "files" && res.kind != "files" {
			break
		}
		rows, err := l.load()
		if err != nil {
			s.fail(c, "list members", err)
			return
		}
		from := l.kind
		if l.kind == res.kind {
			from = ""
		}
		add(rows, from)
	}
	out := make([]memberJSON, 0, len(byUser))
	for _, e := range byUser {
		out = append(out, memberJSON{
			User:          userJSON{ID: e.row.id, Email: e.row.email, Name: e.row.name, AvatarURL: e.row.avatarURL},
			Role:          e.role,
			Inherited:     e.from != "",
			InheritedFrom: e.from,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Role != out[j].Role {
			return out[i].Role > out[j].Role
		}
		return strings.ToLower(out[i].User.(userJSON).Name) < strings.ToLower(out[j].User.(userJSON).Name)
	})
	httpx.WriteJSON(w, http.StatusOK, out)
}

type userJSON struct {
	ID        uuid.UUID `json:"id"`
	Email     string    `json:"email"`
	Name      string    `json:"name"`
	AvatarURL string    `json:"avatarUrl"`
}

// rowsOf converts any of sqlc's identical member rows.
func rowsOf[T dbq.ListTeamMembersRow | dbq.ListProjectMembersRow | dbq.ListFileMembersRow](rows []T, err error) ([]memberRow, error) {
	out := make([]memberRow, len(rows))
	for i, r := range rows {
		m := dbq.ListTeamMembersRow(r)
		out[i] = memberRow{role: m.Role, id: m.ID, email: m.Email, name: m.Name, avatarURL: m.AvatarUrl}
	}
	return out, err
}

// directRole returns the user's own role on the resource, not inherited.
func directRole(c *call, q *dbq.Queries, res resource, userID uuid.UUID) (access.Role, error) {
	var role int16
	var err error
	switch res.kind {
	case "teams":
		role, err = q.GetTeamMemberRole(c.ctx(), dbq.GetTeamMemberRoleParams{TeamID: res.id, UserID: userID})
	case "projects":
		role, err = q.GetProjectMemberRole(c.ctx(), dbq.GetProjectMemberRoleParams{ProjectID: res.id, UserID: userID})
	default:
		role, err = q.GetFileMemberRole(c.ctx(), dbq.GetFileMemberRoleParams{FileID: res.id, UserID: userID})
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return access.None, nil
	}
	return access.Role(role), err
}

// mayManage reports whether someone with role may give or take away the
// role other: owners manage every role, editors viewers and commenters.
func mayManage(role, other access.Role) bool {
	return role == access.Owner || (role == access.Editor && other <= access.Commenter)
}

func (s *Service) setMember(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	res, ok := s.loadResource(c)
	if !ok {
		return
	}
	userID, ok := c.pathID("userId")
	if !ok {
		return
	}
	var body struct {
		Role access.Role `json:"role"`
	}
	if !httpx.DecodeJSON(w, r, &body) {
		return
	}
	if !body.Role.Valid() {
		httpx.WriteInvalid(w, r, "role", "role must be viewer, commenter, editor or owner")
		return
	}
	var problem string
	var status int
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		u, err := q.GetUser(c.ctx(), userID)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && u.DisabledAt != nil) {
			status, problem = http.StatusNotFound, "no such user"
			return nil
		}
		if err != nil {
			return err
		}
		current, err := directRole(c, q, res, userID)
		if err != nil {
			return err
		}
		if !mayManage(res.role, body.Role) || (current != access.None && !mayManage(res.role, current)) {
			status, problem = http.StatusForbidden, "only owners can give or change this role"
			return nil
		}
		if res.kind == "teams" && current == access.Owner && body.Role != access.Owner {
			if n, err := q.CountTeamOwners(c.ctx(), res.id); err != nil {
				return err
			} else if n <= 1 {
				status, problem = http.StatusConflict, "a team needs at least one owner"
				return nil
			}
		}
		by := c.by()
		switch res.kind {
		case "teams":
			err = q.SetTeamMember(c.ctx(), dbq.SetTeamMemberParams{TeamID: res.id, UserID: userID, Role: int16(body.Role), CreatedBy: by})
		case "projects":
			err = q.SetProjectMember(c.ctx(), dbq.SetProjectMemberParams{ProjectID: res.id, UserID: userID, Role: int16(body.Role), CreatedBy: by})
		default:
			err = q.SetFileMember(c.ctx(), dbq.SetFileMemberParams{FileID: res.id, UserID: userID, Role: int16(body.Role), CreatedBy: by})
		}
		if err != nil {
			return err
		}
		if s.OnShare != nil && userID != c.userID && body.Role > current {
			if err := s.OnShare(c.ctx(), tx, ShareEvent{Resource: res.kind, ID: res.id, UserID: userID, Role: body.Role, ActorID: c.userID}); err != nil {
				return err
			}
		}
		return s.audit(c.ctx(), tx, c, "member.set", res.singular(), res.id, map[string]any{"user": userID, "role": body.Role.String(), "from": current.String()})
	})
	if err != nil {
		s.fail(c, "set member", err)
		return
	}
	if problem != "" {
		code := map[int]string{http.StatusNotFound: httpx.CodeNotFound, http.StatusForbidden: httpx.CodeForbidden, http.StatusConflict: httpx.CodeConflict}[status]
		httpx.WriteError(w, r, status, code, problem)
		return
	}
	u, err := dbq.New(s.pool).GetUser(c.ctx(), userID)
	if err != nil {
		s.fail(c, "get user", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, memberJSON{User: userJSON{ID: u.ID, Email: u.Email, Name: u.Name, AvatarURL: u.AvatarUrl}, Role: body.Role})
}

func (s *Service) removeMember(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	res, ok := s.loadResource(c)
	if !ok {
		return
	}
	userID, ok := c.pathID("userId")
	if !ok {
		return
	}
	var problem string
	var status int
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		current, err := directRole(c, q, res, userID)
		if err != nil {
			return err
		}
		if current == access.None {
			status, problem = http.StatusNotFound, "this person has no role of their own here"
			return nil
		}
		// Anyone may leave; removing others follows the same rule as
		// giving their role.
		if userID != c.userID && !mayManage(res.role, current) {
			status, problem = http.StatusForbidden, "only owners can remove this person"
			return nil
		}
		if res.kind == "teams" && current == access.Owner {
			if n, err := q.CountTeamOwners(c.ctx(), res.id); err != nil {
				return err
			} else if n <= 1 {
				status, problem = http.StatusConflict, "a team needs at least one owner"
				return nil
			}
		}
		switch res.kind {
		case "teams":
			_, err = q.DeleteTeamMember(c.ctx(), dbq.DeleteTeamMemberParams{TeamID: res.id, UserID: userID})
		case "projects":
			_, err = q.DeleteProjectMember(c.ctx(), dbq.DeleteProjectMemberParams{ProjectID: res.id, UserID: userID})
		default:
			_, err = q.DeleteFileMember(c.ctx(), dbq.DeleteFileMemberParams{FileID: res.id, UserID: userID})
		}
		if err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "member.remove", res.singular(), res.id, map[string]any{"user": userID, "role": current.String()})
	})
	if err != nil {
		s.fail(c, "remove member", err)
		return
	}
	if problem != "" {
		code := map[int]string{http.StatusNotFound: httpx.CodeNotFound, http.StatusForbidden: httpx.CodeForbidden, http.StatusConflict: httpx.CodeConflict}[status]
		httpx.WriteError(w, r, status, code, problem)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
