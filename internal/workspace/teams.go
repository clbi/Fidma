package workspace

import (
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

func (s *Service) listTeams(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	rows, err := dbq.New(s.pool).ListTeams(c.ctx(), dbq.ListTeamsParams{UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "list teams", err)
		return
	}
	out := make([]teamJSON, len(rows))
	for i, t := range rows {
		out[i] = toTeam(dbq.GetTeamRow(t))
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

type nameBody struct {
	Name string `json:"name"`
}

func (s *Service) createTeam(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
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
	var team dbq.GetTeamRow
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		t, err := q.InsertTeam(c.ctx(), dbq.InsertTeamParams{Name: name, CreatedBy: c.by()})
		if err != nil {
			return err
		}
		if err := q.SetTeamMember(c.ctx(), dbq.SetTeamMemberParams{TeamID: t.ID, UserID: c.userID, Role: int16(access.Owner), CreatedBy: c.by()}); err != nil {
			return err
		}
		team = dbq.GetTeamRow{ID: t.ID, Name: t.Name, CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt, Role: int16(access.Owner)}
		return s.audit(c.ctx(), tx, c, "team.create", "team", t.ID, map[string]any{"name": name})
	})
	if err != nil {
		s.fail(c, "create team", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, toTeam(team))
}

// team loads the team in the path with the caller's role, checking need.
func (s *Service) team(c *call, q *dbq.Queries, need access.Role) (dbq.GetTeamRow, bool) {
	id, ok := c.pathID("teamId")
	if !ok {
		return dbq.GetTeamRow{}, false
	}
	t, err := q.GetTeam(c.ctx(), dbq.GetTeamParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get team", err)
		return t, false
	}
	return t, c.allowed(access.Role(t.Role), need)
}

func (s *Service) getTeam(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	if t, ok := s.team(c, dbq.New(s.pool), access.Viewer); ok {
		httpx.WriteJSON(w, http.StatusOK, toTeam(t))
	}
}

func (s *Service) updateTeam(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	t, ok := s.team(c, dbq.New(s.pool), access.Owner)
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
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.RenameTeam(c.ctx(), dbq.RenameTeamParams{ID: t.ID, Name: name}); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "team.rename", "team", t.ID, map[string]any{"from": t.Name, "to": name})
	})
	if err != nil {
		s.fail(c, "rename team", err)
		return
	}
	t, err = dbq.New(s.pool).GetTeam(c.ctx(), dbq.GetTeamParams{ID: t.ID, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get team", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, toTeam(t))
}

func (s *Service) deleteTeam(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	t, ok := s.team(c, dbq.New(s.pool), access.Owner)
	if !ok {
		return
	}
	var conflict bool
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		n, err := q.CountTeamProjects(c.ctx(), t.ID)
		if err != nil {
			return err
		}
		if n > 0 {
			conflict = true
			return nil
		}
		if err := q.DeleteTeam(c.ctx(), t.ID); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "team.delete", "team", t.ID, map[string]any{"name": t.Name})
	})
	if err != nil {
		s.fail(c, "delete team", err)
		return
	}
	if conflict {
		httpx.WriteError(w, r, http.StatusConflict, httpx.CodeConflict, "delete or move the team's projects first, including those in the trash")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
