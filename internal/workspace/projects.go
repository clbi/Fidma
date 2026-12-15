package workspace

import (
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

func (s *Service) listProjects(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	id, ok := c.pathID("teamId")
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	t, err := q.GetTeam(c.ctx(), dbq.GetTeamParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get team", err)
		return
	}
	rows, err := q.ListProjects(c.ctx(), dbq.ListProjectsParams{TeamID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "list projects", err)
		return
	}
	// People with a role on a project but not on its team see those
	// projects; people with neither do not see the team at all.
	if t.Role == 0 && len(rows) == 0 {
		c.notFound()
		return
	}
	httpx.WriteJSON(w, http.StatusOK, toProjects(rows))
}

func (s *Service) createProject(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	t, ok := s.team(c, dbq.New(s.pool), access.Editor)
	if !ok {
		return
	}
	var body nameBody
	if !httpx.DecodeJSON(w, r, &body) {
		return
	}
	name, problem := cleanName(body.Name)
	if problem != "" {
		httpx.WriteInvalid(w, r, "name", problem)
		return
	}
	var id uuid.UUID
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		var err error
		if id, err = q.InsertProject(c.ctx(), dbq.InsertProjectParams{TeamID: t.ID, Name: name, CreatedBy: c.by()}); err != nil {
			return err
		}
		// The creator owns the project, so they can delete it even as a
		// team editor.
		if err := q.SetProjectMember(c.ctx(), dbq.SetProjectMemberParams{ProjectID: id, UserID: c.userID, Role: int16(access.Owner), CreatedBy: c.by()}); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "project.create", "project", id, map[string]any{"name": name, "teamId": t.ID})
	})
	if err != nil {
		s.fail(c, "create project", err)
		return
	}
	s.writeProject(c, id, http.StatusCreated)
}

// project loads the project in the path with the caller's role, checking
// need. A trashed project is only found when allowTrashed is set.
func (s *Service) project(c *call, need access.Role, allowTrashed bool) (dbq.GetProjectRow, bool) {
	id, ok := c.pathID("projectId")
	if !ok {
		return dbq.GetProjectRow{}, false
	}
	p, err := dbq.New(s.pool).GetProject(c.ctx(), dbq.GetProjectParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get project", err)
		return p, false
	}
	if p.TrashedAt != nil && !allowTrashed && p.Role > 0 {
		httpx.WriteError(c.w, c.r, http.StatusConflict, httpx.CodeConflict, "the project is in the trash; restore it first")
		return p, false
	}
	return p, c.allowed(access.Role(p.Role), need)
}

func (s *Service) writeProject(c *call, id uuid.UUID, status int) {
	p, err := dbq.New(s.pool).GetProject(c.ctx(), dbq.GetProjectParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get project", err)
		return
	}
	httpx.WriteJSON(c.w, status, toProject(p))
}

func (s *Service) getProject(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	if p, ok := s.project(c, access.Viewer, true); ok {
		httpx.WriteJSON(w, http.StatusOK, toProject(p))
	}
}

func (s *Service) updateProject(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	p, ok := s.project(c, access.Editor, false)
	if !ok {
		return
	}
	var body struct {
		Name   *string    `json:"name"`
		TeamID *uuid.UUID `json:"teamId"`
	}
	if !httpx.DecodeJSON(w, r, &body) {
		return
	}
	name, teamID := p.Name, p.TeamID
	if body.Name != nil {
		var problem string
		if name, problem = cleanName(*body.Name); problem != "" {
			httpx.WriteInvalid(w, r, "name", problem)
			return
		}
	}
	if body.TeamID != nil && *body.TeamID != p.TeamID {
		// Moving needs editor rights on the team it goes to.
		t, err := dbq.New(s.pool).GetTeam(c.ctx(), dbq.GetTeamParams{ID: *body.TeamID, UserID: c.userID, IsAdmin: c.isAdmin})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			s.fail(c, "get team", err)
			return
		}
		if access.Role(t.Role) == access.None {
			httpx.WriteInvalid(w, r, "teamId", "no such team")
			return
		}
		if !c.allowed(access.Role(t.Role), access.Editor) {
			return
		}
		teamID = t.ID
	}
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.UpdateProject(c.ctx(), dbq.UpdateProjectParams{ID: p.ID, Name: name, TeamID: teamID}); err != nil {
			return err
		}
		details := map[string]any{}
		if name != p.Name {
			details["from"], details["to"] = p.Name, name
		}
		if teamID != p.TeamID {
			details["fromTeam"], details["toTeam"] = p.TeamID, teamID
		}
		return s.audit(c.ctx(), tx, c, "project.update", "project", p.ID, details)
	})
	if err != nil {
		s.fail(c, "update project", err)
		return
	}
	s.writeProject(c, p.ID, http.StatusOK)
}

func (s *Service) trashProject(w http.ResponseWriter, r *http.Request) {
	s.setProjectTrashed(w, r, true)
}

func (s *Service) restoreProject(w http.ResponseWriter, r *http.Request) {
	s.setProjectTrashed(w, r, false)
}

func (s *Service) setProjectTrashed(w http.ResponseWriter, r *http.Request, trash bool) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	p, ok := s.project(c, access.Editor, true)
	if !ok {
		return
	}
	if (p.TrashedAt != nil) == trash {
		s.writeProject(c, p.ID, http.StatusOK) // already there
		return
	}
	var at *time.Time
	action := "project.restore"
	if trash {
		now := time.Now()
		at, action = &now, "project.trash"
	}
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.SetProjectTrashed(c.ctx(), dbq.SetProjectTrashedParams{ID: p.ID, TrashedAt: at}); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, action, "project", p.ID, nil)
	})
	if err != nil {
		s.fail(c, action, err)
		return
	}
	s.writeProject(c, p.ID, http.StatusOK)
}

func (s *Service) deleteProject(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	p, ok := s.project(c, access.Owner, true)
	if !ok {
		return
	}
	if p.TrashedAt == nil {
		httpx.WriteError(w, r, http.StatusConflict, httpx.CodeConflict, "move the project to the trash first")
		return
	}
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.DeleteProject(c.ctx(), p.ID); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "project.delete", "project", p.ID, map[string]any{"name": p.Name, "teamId": p.TeamID})
	})
	if err != nil {
		s.fail(c, "delete project", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
