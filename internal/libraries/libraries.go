// Package libraries serves team libraries (S-06): a file publishes its
// components, styles and variables, and other files enable the library by
// copying what was published into their document (a LibrarySnapshot, see
// web/src/doc/schema.ts). The server stores the published content as the
// client sent it and only counts what is in it.
package libraries

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
	"github.com/clbi/fidma/internal/workspace"
)

// MaxContent is the largest library a file may publish.
const MaxContent = 16 << 20

// Service handles the library endpoints.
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
	r.HandleAPI("GET /api/v1/libraries", s.list)
	r.HandleAPI("GET /api/v1/libraries/{fileId}", s.get)
	r.HandleAPI("GET /api/v1/files/{fileId}/library", s.getOwn)
	r.HandleAPI("PUT /api/v1/files/{fileId}/library", s.publish)
	r.HandleAPI("DELETE /api/v1/files/{fileId}/library", s.unpublish)
}

// Summary is the API shape of a published library (LibrarySummary).
type Summary struct {
	FileID          uuid.UUID `json:"fileId"`
	Name            string    `json:"name"`
	Description     string    `json:"description"`
	Version         int64     `json:"version"`
	PublishedAt     time.Time `json:"publishedAt"`
	PublishedByName string    `json:"publishedByName"`
	Components      int32     `json:"components"`
	Styles          int32     `json:"styles"`
	Variables       int32     `json:"variables"`
}

// Library is a summary with the published content.
type Library struct {
	Summary
	Content json.RawMessage `json:"content"`
}

func toSummary(r dbq.GetLibrarySummaryRow) Summary {
	return Summary{
		FileID: r.FileID, Name: r.Name, Description: r.Description, Version: r.Version, PublishedAt: r.PublishedAt,
		PublishedByName: r.PublishedByName, Components: r.Components, Styles: r.Styles, Variables: r.Variables,
	}
}

// Content is what a library publishes (LibraryContent). Items stay as the
// client wrote them; only node types are read, to count components.
type Content struct {
	Nodes               []json.RawMessage `json:"nodes"`
	Styles              []json.RawMessage `json:"styles"`
	Variables           []json.RawMessage `json:"variables"`
	VariableCollections []json.RawMessage `json:"variableCollections"`
}

// counts returns the published components (and sets), styles and variables.
func (c Content) counts() (components, styles, variables int32, err error) {
	for i, raw := range c.Nodes {
		var n struct {
			ID   string `json:"id"`
			Type string `json:"type"`
		}
		if err := json.Unmarshal(raw, &n); err != nil || n.ID == "" || n.Type == "" {
			return 0, 0, 0, fmt.Errorf("nodes[%d] needs an id and a type", i)
		}
		if n.Type == "component" || n.Type == "component-set" {
			components++
		}
	}
	return components, int32(len(c.Styles)), int32(len(c.Variables)), nil
}

// fileRole checks the caller's role on the path's file. It writes the error
// response and returns false when the caller is signed out, has no role
// (404) or less than need (403).
func (s *Service) fileRole(w http.ResponseWriter, r *http.Request, need access.Role) (uuid.UUID, auth.Principal, bool) {
	p, ok := auth.Require(w, r)
	if !ok {
		return uuid.Nil, p, false
	}
	id, err := uuid.Parse(r.PathValue("fileId"))
	if err != nil {
		notFound(w, r)
		return uuid.Nil, p, false
	}
	role, err := workspace.FileRole(r.Context(), s.pool, p.User.ID, p.User.IsAdmin, id)
	if err != nil {
		s.fail(w, r, "file role", err)
		return uuid.Nil, p, false
	}
	if role == access.None {
		notFound(w, r)
		return uuid.Nil, p, false
	}
	if !role.Can(need) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "you need the "+need.String()+" role on this file")
		return uuid.Nil, p, false
	}
	return id, p, true
}

func notFound(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such library")
}

func (s *Service) fail(w http.ResponseWriter, r *http.Request, what string, err error) {
	s.log.ErrorContext(r.Context(), "libraries: "+what, "error", err)
	httpx.WriteInternal(w, r)
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	rows, err := dbq.New(s.pool).ListLibraries(r.Context())
	if err != nil {
		s.fail(w, r, "list", err)
		return
	}
	out := []Summary{}
	for _, row := range rows {
		role, err := workspace.FileRole(r.Context(), s.pool, p.User.ID, p.User.IsAdmin, row.FileID)
		if err != nil {
			s.fail(w, r, "file role", err)
			return
		}
		if role.Can(access.Viewer) {
			out = append(out, toSummary(dbq.GetLibrarySummaryRow(row)))
		}
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

// summary reads a library that is published and not in the trash.
func (s *Service) summary(w http.ResponseWriter, r *http.Request, fileID uuid.UUID) (Summary, bool) {
	row, err := dbq.New(s.pool).GetLibrarySummary(r.Context(), fileID)
	if errors.Is(err, pgx.ErrNoRows) {
		notFound(w, r)
		return Summary{}, false
	}
	if err != nil {
		s.fail(w, r, "get", err)
		return Summary{}, false
	}
	return toSummary(row), true
}

func (s *Service) get(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.fileRole(w, r, access.Viewer)
	if !ok {
		return
	}
	sum, ok := s.summary(w, r, fileID)
	if !ok {
		return
	}
	content, err := dbq.New(s.pool).GetLibraryContent(r.Context(), fileID)
	if err != nil {
		s.fail(w, r, "content", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, Library{Summary: sum, Content: content})
}

func (s *Service) getOwn(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.fileRole(w, r, access.Viewer)
	if !ok {
		return
	}
	if sum, ok := s.summary(w, r, fileID); ok {
		httpx.WriteJSON(w, http.StatusOK, sum)
	}
}

// PublishRequest is the body of a publish (PublishLibraryRequest).
type PublishRequest struct {
	Description string  `json:"description"`
	Content     Content `json:"content"`
}

// decode reads a JSON body of up to MaxContent bytes, refusing unknown
// fields at the top level.
func decode(w http.ResponseWriter, r *http.Request, v *PublishRequest) bool {
	if ct := r.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(ct, "application/json") {
		httpx.WriteError(w, r, http.StatusUnsupportedMediaType, httpx.CodeBadRequest, "send the body as application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, MaxContent))
	dec.DisallowUnknownFields()
	err := dec.Decode(v)
	if err == nil {
		if _, extra := dec.Token(); extra != io.EOF {
			err = errors.New("unexpected data after the JSON value")
		}
	}
	if err != nil {
		var tooLarge *http.MaxBytesError
		switch {
		case errors.As(err, &tooLarge):
			httpx.WriteError(w, r, http.StatusRequestEntityTooLarge, httpx.CodeTooLarge, fmt.Sprintf("the library is larger than %d bytes", tooLarge.Limit))
		case errors.Is(err, io.EOF):
			httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "the request body is empty")
		default:
			httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "invalid JSON: "+err.Error())
		}
		return false
	}
	return true
}

func (s *Service) publish(w http.ResponseWriter, r *http.Request) {
	fileID, p, ok := s.fileRole(w, r, access.Editor)
	if !ok {
		return
	}
	var req PublishRequest
	if !decode(w, r, &req) {
		return
	}
	if req.Content.Nodes == nil || req.Content.Styles == nil || req.Content.Variables == nil || req.Content.VariableCollections == nil {
		httpx.WriteInvalid(w, r, "content", "needs nodes, styles, variables and variableCollections")
		return
	}
	if len(req.Description) > 2000 {
		httpx.WriteInvalid(w, r, "description", "must be at most 2000 characters")
		return
	}
	components, styles, variables, err := req.Content.counts()
	if err != nil {
		httpx.WriteInvalid(w, r, "content", err.Error())
		return
	}
	if components+styles+variables == 0 {
		httpx.WriteInvalid(w, r, "content", "has no components, styles or variables to publish")
		return
	}
	content, err := json.Marshal(req.Content)
	if err != nil {
		s.fail(w, r, "encode", err)
		return
	}
	if _, err := dbq.New(s.pool).PublishLibrary(r.Context(), dbq.PublishLibraryParams{
		FileID: fileID, Description: req.Description, Content: content,
		Components: components, Styles: styles, Variables: variables,
		PublishedBy: uuid.NullUUID{UUID: p.User.ID, Valid: true},
	}); err != nil {
		s.fail(w, r, "publish", err)
		return
	}
	if sum, ok := s.summary(w, r, fileID); ok {
		httpx.WriteJSON(w, http.StatusOK, sum)
	}
}

func (s *Service) unpublish(w http.ResponseWriter, r *http.Request) {
	fileID, _, ok := s.fileRole(w, r, access.Editor)
	if !ok {
		return
	}
	n, err := dbq.New(s.pool).UnpublishLibrary(r.Context(), fileID)
	if err != nil {
		s.fail(w, r, "unpublish", err)
		return
	}
	if n == 0 {
		notFound(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
