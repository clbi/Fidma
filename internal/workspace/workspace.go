// Package workspace serves the teams, projects and files API: create,
// rename, move, duplicate, trash and restore, and file thumbnails. Every
// handler checks the caller's role (internal/access); objects the caller
// has no role on are reported as not found.
package workspace

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/audit"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

// SchemaVersion is the document schema version new files start at
// (web/src/doc/schema.ts).
const SchemaVersion = 1

// MaxThumbnail is the largest thumbnail accepted.
const MaxThumbnail = 512 << 10

// Service serves the workspace API.
type Service struct {
	pool    *pgxpool.Pool
	log     *slog.Logger
	baseURL string
	// OnShare, when set, hears when someone gives another person a role or
	// a higher one (K-03 notifications). It runs in the same transaction.
	OnShare func(ctx context.Context, tx pgx.Tx, e ShareEvent) error
}

// ShareEvent is a role given to someone on a team, project or file.
type ShareEvent struct {
	// Resource is teams, projects or files.
	Resource string
	ID       uuid.UUID
	UserID   uuid.UUID
	Role     access.Role
	ActorID  uuid.UUID
}

// New returns the service. baseURL is the installation's public URL, for
// share links.
func New(pool *pgxpool.Pool, log *slog.Logger, baseURL string) *Service {
	return &Service{pool: pool, log: log, baseURL: baseURL}
}

// Router is where the service registers its routes (server.Server).
type Router interface {
	HandleAPI(pattern string, h http.HandlerFunc)
}

// Register adds the service's routes.
func (s *Service) Register(r Router) {
	r.HandleAPI("GET /api/v1/teams", s.listTeams)
	r.HandleAPI("POST /api/v1/teams", s.createTeam)
	r.HandleAPI("GET /api/v1/teams/{teamId}", s.getTeam)
	r.HandleAPI("PATCH /api/v1/teams/{teamId}", s.updateTeam)
	r.HandleAPI("DELETE /api/v1/teams/{teamId}", s.deleteTeam)

	r.HandleAPI("GET /api/v1/teams/{teamId}/projects", s.listProjects)
	r.HandleAPI("POST /api/v1/teams/{teamId}/projects", s.createProject)
	r.HandleAPI("GET /api/v1/projects/{projectId}", s.getProject)
	r.HandleAPI("PATCH /api/v1/projects/{projectId}", s.updateProject)
	r.HandleAPI("DELETE /api/v1/projects/{projectId}", s.deleteProject)
	r.HandleAPI("POST /api/v1/projects/{projectId}/trash", s.trashProject)
	r.HandleAPI("POST /api/v1/projects/{projectId}/restore", s.restoreProject)

	r.HandleAPI("GET /api/v1/projects/{projectId}/files", s.listFiles)
	r.HandleAPI("POST /api/v1/projects/{projectId}/files", s.createFile)
	r.HandleAPI("GET /api/v1/files/recent", s.listRecentFiles)
	r.HandleAPI("GET /api/v1/trash", s.listTrash)
	r.HandleAPI("GET /api/v1/files/{fileId}", s.getFile)
	r.HandleAPI("PATCH /api/v1/files/{fileId}", s.updateFile)
	r.HandleAPI("DELETE /api/v1/files/{fileId}", s.deleteFile)
	r.HandleAPI("POST /api/v1/files/{fileId}/duplicate", s.duplicateFile)
	r.HandleAPI("POST /api/v1/files/{fileId}/trash", s.trashFile)
	r.HandleAPI("POST /api/v1/files/{fileId}/restore", s.restoreFile)
	r.HandleAPI("GET /api/v1/files/{fileId}/thumbnail", s.getThumbnail)
	r.HandleAPI("PUT /api/v1/files/{fileId}/thumbnail", s.putThumbnail)

	r.HandleAPI("GET /api/v1/{resource}/{resourceId}/members", s.listMembers)
	r.HandleAPI("PUT /api/v1/{resource}/{resourceId}/members/{userId}", s.setMember)
	r.HandleAPI("DELETE /api/v1/{resource}/{resourceId}/members/{userId}", s.removeMember)
	r.HandleAPI("GET /api/v1/files/{fileId}/share-links", s.listShareLinks)
	r.HandleAPI("POST /api/v1/files/{fileId}/share-links", s.createShareLink)
	r.HandleAPI("DELETE /api/v1/share-links/{shareLinkId}", s.revokeShareLink)
	r.HandleAPI("POST /api/v1/share/{token}", s.redeemShareLink)
}

// call is one authenticated request.
type call struct {
	w       http.ResponseWriter
	r       *http.Request
	user    dbq.User
	userID  uuid.UUID
	isAdmin bool
}

// begin returns the call, or writes 401 and returns nil.
func (s *Service) begin(w http.ResponseWriter, r *http.Request) *call {
	p, ok := auth.Require(w, r)
	if !ok {
		return nil
	}
	return &call{w: w, r: r, user: p.User, userID: p.User.ID, isAdmin: p.User.IsAdmin}
}

func (c *call) ctx() context.Context { return c.r.Context() }

func (c *call) by() uuid.NullUUID { return uuid.NullUUID{UUID: c.userID, Valid: true} }

// pathID reads a UUID path value; a malformed one is a 404.
func (c *call) pathID(name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.r.PathValue(name))
	if err != nil {
		c.notFound()
	}
	return id, err == nil
}

func (c *call) notFound() {
	httpx.WriteError(c.w, c.r, http.StatusNotFound, httpx.CodeNotFound, "not found")
}

func (c *call) forbidden(need access.Role) {
	httpx.WriteError(c.w, c.r, http.StatusForbidden, httpx.CodeForbidden, "you need to be "+article(need)+" "+need.String()+" to do this")
}

func article(r access.Role) string {
	if r == access.Editor || r == access.Owner {
		return "an"
	}
	return "a"
}

// allowed checks the caller's role: none is not found, too low forbidden.
func (c *call) allowed(have, need access.Role) bool {
	switch {
	case have == access.None:
		c.notFound()
		return false
	case !have.Can(need):
		c.forbidden(need)
		return false
	}
	return true
}

func (s *Service) fail(c *call, what string, err error) {
	if errors.Is(err, pgx.ErrNoRows) {
		c.notFound()
		return
	}
	s.log.ErrorContext(c.ctx(), what, "error", err, "request_id", httpx.RequestID(c.ctx()))
	httpx.WriteInternal(c.w, c.r)
}

func (s *Service) audit(ctx context.Context, tx dbq.DBTX, c *call, action, targetType string, id uuid.UUID, details map[string]any) error {
	return audit.Record(ctx, tx, c.r, audit.Entry{Actor: c.userID, Action: action, TargetType: targetType, TargetID: id.String(), Details: details})
}

// cleanName checks a name from a request: trimmed, 1 to 200 characters, no
// control characters.
func cleanName(name string) (string, string) {
	name = strings.TrimSpace(name)
	switch {
	case name == "":
		return "", "the name must not be empty"
	case utf8.RuneCountInString(name) > 200:
		return "", "the name must be at most 200 characters"
	case strings.IndexFunc(name, unicode.IsControl) >= 0:
		return "", "the name must not contain control characters"
	}
	return name, ""
}

// JSON objects of the API (openapi.yaml).

type teamJSON struct {
	ID        uuid.UUID   `json:"id"`
	Name      string      `json:"name"`
	Role      access.Role `json:"role"`
	CreatedAt time.Time   `json:"createdAt"`
	UpdatedAt time.Time   `json:"updatedAt"`
}

type projectJSON struct {
	ID        uuid.UUID   `json:"id"`
	TeamID    uuid.UUID   `json:"teamId"`
	Name      string      `json:"name"`
	Role      access.Role `json:"role"`
	CreatedAt time.Time   `json:"createdAt"`
	UpdatedAt time.Time   `json:"updatedAt"`
	TrashedAt *time.Time  `json:"trashedAt,omitempty"`
}

type fileJSON struct {
	ID            uuid.UUID   `json:"id"`
	ProjectID     uuid.UUID   `json:"projectId"`
	TeamID        uuid.UUID   `json:"teamId"`
	Name          string      `json:"name"`
	Role          access.Role `json:"role"`
	SchemaVersion int32       `json:"schemaVersion"`
	CreatedAt     time.Time   `json:"createdAt"`
	UpdatedAt     time.Time   `json:"updatedAt"`
	EditedAt      time.Time   `json:"editedAt"`
	TrashedAt     *time.Time  `json:"trashedAt,omitempty"`
	HasThumbnail  bool        `json:"hasThumbnail"`
}

// fileRow is what every file query returns; sqlc makes one type per query.
type fileRow interface {
	dbq.ListFilesRow | dbq.ListRecentFilesRow | dbq.ListTrashedFilesRow
}

func toFiles[T fileRow](rows []T) []fileJSON {
	out := make([]fileJSON, len(rows))
	for i, r := range rows {
		out[i] = toFile(dbq.ListFilesRow(r))
	}
	return out
}

func fileFromGet(f dbq.GetFileWithRoleRow) fileJSON {
	return toFile(dbq.ListFilesRow{ID: f.ID, ProjectID: f.ProjectID, TeamID: f.TeamID, Name: f.Name,
		SchemaVersion: f.SchemaVersion, CreatedAt: f.CreatedAt, UpdatedAt: f.UpdatedAt, EditedAt: f.EditedAt,
		TrashedAt: f.TrashedAt, HasThumbnail: f.HasThumbnail, Role: f.Role})
}

func toFile(f dbq.ListFilesRow) fileJSON {
	return fileJSON{ID: f.ID, ProjectID: f.ProjectID, TeamID: f.TeamID, Name: f.Name, Role: access.Role(f.Role),
		SchemaVersion: f.SchemaVersion, CreatedAt: f.CreatedAt, UpdatedAt: f.UpdatedAt, EditedAt: f.EditedAt,
		TrashedAt: f.TrashedAt, HasThumbnail: f.HasThumbnail}
}

type projectRow interface {
	dbq.ListProjectsRow | dbq.ListTrashedProjectsRow | dbq.GetProjectRow
}

func toProjects[T projectRow](rows []T) []projectJSON {
	out := make([]projectJSON, len(rows))
	for i, r := range rows {
		out[i] = toProject(dbq.GetProjectRow(r))
	}
	return out
}

func toProject(p dbq.GetProjectRow) projectJSON {
	return projectJSON{ID: p.ID, TeamID: p.TeamID, Name: p.Name, Role: access.Role(p.Role),
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt, TrashedAt: p.TrashedAt}
}

func toTeam(t dbq.GetTeamRow) teamJSON {
	return teamJSON{ID: t.ID, Name: t.Name, Role: access.Role(t.Role), CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt}
}

// withTx runs fn in a transaction.
func (s *Service) withTx(ctx context.Context, fn func(q *dbq.Queries, tx pgx.Tx) error) error {
	return db.WithTx(ctx, s.pool, func(tx pgx.Tx) error { return fn(dbq.New(tx), tx) })
}
