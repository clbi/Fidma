// Package versions serves a file's version history (D-07): automatic
// checkpoints and named versions, stored as version bundles in
// file_snapshots by the room store (internal/room). Restoring a version is
// done by the client; see web/src/doc/versions.ts.
package versions

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/workspace"
)

// Service handles the version endpoints.
type Service struct {
	pool *pgxpool.Pool
	log  *slog.Logger
}

// New returns the service.
func New(pool *pgxpool.Pool, log *slog.Logger) *Service {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Service{pool: pool, log: log}
}

// Router is where the service registers its routes (server.Server).
type Router interface {
	HandleAPI(pattern string, h http.HandlerFunc)
}

// Register adds the routes.
func (s *Service) Register(r Router) {
	r.HandleAPI("GET /api/v1/files/{fileId}/versions", s.list)
	r.HandleAPI("POST /api/v1/files/{fileId}/versions", s.create)
	r.HandleAPI("PATCH /api/v1/files/{fileId}/versions/{versionId}", s.rename)
	r.HandleAPI("DELETE /api/v1/files/{fileId}/versions/{versionId}", s.delete)
	r.HandleAPI("GET /api/v1/files/{fileId}/versions/{versionId}/content", s.content)
}

// Version is the API shape of a version (FileVersion in the OpenAPI spec).
type Version struct {
	ID            int64      `json:"id"`
	FileID        uuid.UUID  `json:"fileId"`
	Kind          string     `json:"kind"`
	Name          string     `json:"name"`
	UpToSeq       int64      `json:"upToSeq"`
	CreatedAt     time.Time  `json:"createdAt"`
	CreatedBy     *uuid.UUID `json:"createdBy"`
	CreatedByName string     `json:"createdByName"`
}

func toVersion(v dbq.GetFileVersionRow) Version {
	out := Version{ID: v.ID, FileID: v.FileID, Kind: v.Kind, Name: v.Name, UpToSeq: v.UpToSeq, CreatedAt: v.CreatedAt, CreatedByName: v.CreatedByName}
	if v.CreatedBy.Valid {
		id := v.CreatedBy.UUID
		out.CreatedBy = &id
	}
	return out
}

// file checks the caller's role on the path's file. It writes the error
// response and returns false when the caller is signed out, has no role
// (404) or less than need (403).
func (s *Service) file(w http.ResponseWriter, r *http.Request, need access.Role) (uuid.UUID, auth.Principal, bool) {
	p, ok := auth.Require(w, r)
	if !ok {
		return uuid.Nil, p, false
	}
	id, err := uuid.Parse(r.PathValue("fileId"))
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such file")
		return uuid.Nil, p, false
	}
	role, err := workspace.FileRole(r.Context(), s.pool, p.User.ID, p.User.IsAdmin, id)
	if err != nil {
		s.fail(w, r, "file role", err)
		return uuid.Nil, p, false
	}
	if role == access.None {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such file")
		return uuid.Nil, p, false
	}
	if !role.Can(need) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "you need the "+need.String()+" role on this file")
		return uuid.Nil, p, false
	}
	return id, p, true
}

func (s *Service) fail(w http.ResponseWriter, r *http.Request, what string, err error) {
	s.log.ErrorContext(r.Context(), "versions: "+what, "error", err)
	httpx.WriteInternal(w, r)
}

func versionID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("versionId"), 10, 64)
	if err != nil || id < 1 {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such version")
		return 0, false
	}
	return id, true
}

func notFound(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such version")
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.file(w, r, access.Viewer)
	if !ok {
		return
	}
	limit := int32(50)
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 200 {
			httpx.WriteInvalid(w, r, "limit", "must be 1 to 200")
			return
		}
		limit = int32(n)
	}
	rows, err := dbq.New(s.pool).ListFileVersions(r.Context(), dbq.ListFileVersionsParams{FileID: fileID, Limit: limit})
	if err != nil {
		s.fail(w, r, "list", err)
		return
	}
	out := make([]Version, 0, len(rows))
	for _, row := range rows {
		out = append(out, toVersion(dbq.GetFileVersionRow(row)))
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

type nameRequest struct {
	Name string `json:"name"`
}

func readName(w http.ResponseWriter, r *http.Request) (string, bool) {
	var req nameRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return "", false
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 200 {
		httpx.WriteInvalid(w, r, "name", "must be 1 to 200 characters")
		return "", false
	}
	return name, true
}

func (s *Service) create(w http.ResponseWriter, r *http.Request) {
	fileID, p, ok := s.file(w, r, access.Editor)
	if !ok {
		return
	}
	name, ok := readName(w, r)
	if !ok {
		return
	}
	v, err := room.SaveVersion(r.Context(), s.pool, fileID, "named", name, uuid.NullUUID{UUID: p.User.ID, Valid: true})
	if err != nil {
		s.fail(w, r, "save", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, toVersion(v))
}

func (s *Service) rename(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.file(w, r, access.Editor)
	if !ok {
		return
	}
	id, ok := versionID(w, r)
	if !ok {
		return
	}
	name, ok := readName(w, r)
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	if err := q.NameFileVersion(r.Context(), dbq.NameFileVersionParams{ID: id, FileID: fileID, Name: name}); err != nil {
		s.fail(w, r, "rename", err)
		return
	}
	v, err := q.GetFileVersion(r.Context(), dbq.GetFileVersionParams{ID: id, FileID: fileID})
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		s.fail(w, r, "rename", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, toVersion(v))
}

func (s *Service) delete(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.file(w, r, access.Editor)
	if !ok {
		return
	}
	id, ok := versionID(w, r)
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	n, err := q.DeleteNamedVersion(r.Context(), dbq.DeleteNamedVersionParams{ID: id, FileID: fileID})
	if err != nil {
		s.fail(w, r, "delete", err)
		return
	}
	if n == 0 {
		if _, err := q.GetFileVersion(r.Context(), dbq.GetFileVersionParams{ID: id, FileID: fileID}); err == nil {
			httpx.WriteError(w, r, http.StatusConflict, httpx.CodeConflict, "checkpoints cannot be deleted; they expire on their own")
			return
		}
		notFound(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) content(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.file(w, r, access.Viewer)
	if !ok {
		return
	}
	id, ok := versionID(w, r)
	if !ok {
		return
	}
	data, err := dbq.New(s.pool).GetFileVersionData(r.Context(), dbq.GetFileVersionDataParams{ID: id, FileID: fileID})
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return
	}
	if err != nil {
		s.fail(w, r, "content", err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	// A version never changes, but who may read it does.
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	_, _ = w.Write(data)
}
