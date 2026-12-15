package workspace

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

func (s *Service) listFiles(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	id, ok := c.pathID("projectId")
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	p, err := q.GetProject(c.ctx(), dbq.GetProjectParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get project", err)
		return
	}
	rows, err := q.ListFiles(c.ctx(), dbq.ListFilesParams{ProjectID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "list files", err)
		return
	}
	if (p.Role == 0 && len(rows) == 0) || p.TrashedAt != nil {
		c.notFound()
		return
	}
	httpx.WriteJSON(w, http.StatusOK, toFiles(rows))
}

func (s *Service) listRecentFiles(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	limit := 50
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 200 {
			httpx.WriteInvalid(w, r, "limit", "limit must be 1 to 200")
			return
		}
		limit = n
	}
	rows, err := dbq.New(s.pool).ListRecentFiles(c.ctx(), dbq.ListRecentFilesParams{UserID: c.userID, IsAdmin: c.isAdmin, MaxRows: int32(limit)})
	if err != nil {
		s.fail(c, "list recent files", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, toFiles(rows))
}

func (s *Service) listTrash(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	q := dbq.New(s.pool)
	projects, err := q.ListTrashedProjects(c.ctx(), dbq.ListTrashedProjectsParams{UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "list trashed projects", err)
		return
	}
	files, err := q.ListTrashedFiles(c.ctx(), dbq.ListTrashedFilesParams{UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "list trashed files", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"projects": toProjects(projects), "files": toFiles(files)})
}

func (s *Service) createFile(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	p, ok := s.project(c, access.Editor, false)
	if !ok {
		return
	}
	var body struct {
		Name *string `json:"name"`
	}
	if r.ContentLength != 0 && !httpx.DecodeJSON(w, r, &body) {
		return
	}
	name := "Untitled"
	if body.Name != nil {
		var problem string
		if name, problem = cleanName(*body.Name); problem != "" {
			httpx.WriteInvalid(w, r, "name", problem)
			return
		}
	}
	id, err := s.insertFile(c, p.ID, name, nil)
	if err != nil {
		s.fail(c, "create file", err)
		return
	}
	s.writeFile(c, id, http.StatusCreated)
}

// insertFile creates a file owned by the caller, copying the content of
// from when it is not nil.
func (s *Service) insertFile(c *call, projectID uuid.UUID, name string, from *dbq.GetFileWithRoleRow) (uuid.UUID, error) {
	var id uuid.UUID
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		version := int32(SchemaVersion)
		if from != nil {
			version = from.SchemaVersion
		}
		var err error
		if id, err = q.InsertFile(c.ctx(), dbq.InsertFileParams{ProjectID: projectID, Name: name, SchemaVersion: version, CreatedBy: c.by()}); err != nil {
			return err
		}
		if err := q.SetFileMember(c.ctx(), dbq.SetFileMemberParams{FileID: id, UserID: c.userID, Role: int16(access.Owner), CreatedBy: c.by()}); err != nil {
			return err
		}
		details := map[string]any{"name": name, "projectId": projectID}
		action := "file.create"
		if from != nil {
			if err := q.CopyFileContent(c.ctx(), dbq.CopyFileContentParams{FromFile: from.ID, ToFile: id}); err != nil {
				return err
			}
			if err := q.CopyFileThumbnail(c.ctx(), dbq.CopyFileThumbnailParams{FromFile: from.ID, ToFile: id}); err != nil {
				return err
			}
			if err := q.CopyFileAssets(c.ctx(), dbq.CopyFileAssetsParams{FromFile: from.ID, ToFile: id}); err != nil {
				return err
			}
			action, details["from"] = "file.duplicate", from.ID
		}
		return s.audit(c.ctx(), tx, c, action, "file", id, details)
	})
	return id, err
}

// file loads the file in the path with the caller's role, checking need.
// A trashed file is only found when allowTrashed is set; a file in a
// trashed project is not found.
func (s *Service) file(c *call, need access.Role, allowTrashed bool) (dbq.GetFileWithRoleRow, bool) {
	id, ok := c.pathID("fileId")
	if !ok {
		return dbq.GetFileWithRoleRow{}, false
	}
	f, err := dbq.New(s.pool).GetFileWithRole(c.ctx(), dbq.GetFileWithRoleParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get file", err)
		return f, false
	}
	if f.ProjectTrashed {
		c.notFound()
		return f, false
	}
	if f.TrashedAt != nil && !allowTrashed && f.Role > 0 {
		httpx.WriteError(c.w, c.r, http.StatusConflict, httpx.CodeConflict, "the file is in the trash; restore it first")
		return f, false
	}
	return f, c.allowed(access.Role(f.Role), need)
}

func (s *Service) writeFile(c *call, id uuid.UUID, status int) {
	f, err := dbq.New(s.pool).GetFileWithRole(c.ctx(), dbq.GetFileWithRoleParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get file", err)
		return
	}
	httpx.WriteJSON(c.w, status, fileFromGet(f))
}

func (s *Service) getFile(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	if f, ok := s.file(c, access.Viewer, true); ok {
		httpx.WriteJSON(w, http.StatusOK, fileFromGet(f))
	}
}

// targetProject checks that the caller may add files to the project with
// id: it exists, is not trashed and they are an editor.
func (s *Service) targetProject(c *call, id uuid.UUID) bool {
	p, err := dbq.New(s.pool).GetProject(c.ctx(), dbq.GetProjectParams{ID: id, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		s.fail(c, "get project", err)
		return false
	}
	if p.Role == 0 || p.TrashedAt != nil {
		httpx.WriteInvalid(c.w, c.r, "projectId", "no such project")
		return false
	}
	return c.allowed(access.Role(p.Role), access.Editor)
}

func (s *Service) updateFile(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Editor, false)
	if !ok {
		return
	}
	var body struct {
		Name      *string    `json:"name"`
		ProjectID *uuid.UUID `json:"projectId"`
	}
	if !httpx.DecodeJSON(w, r, &body) {
		return
	}
	name, projectID := f.Name, f.ProjectID
	if body.Name != nil {
		var problem string
		if name, problem = cleanName(*body.Name); problem != "" {
			httpx.WriteInvalid(w, r, "name", problem)
			return
		}
	}
	if body.ProjectID != nil && *body.ProjectID != f.ProjectID {
		if !s.targetProject(c, *body.ProjectID) {
			return
		}
		projectID = *body.ProjectID
	}
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.UpdateFile(c.ctx(), dbq.UpdateFileParams{ID: f.ID, Name: name, ProjectID: projectID}); err != nil {
			return err
		}
		details := map[string]any{}
		if name != f.Name {
			details["from"], details["to"] = f.Name, name
		}
		if projectID != f.ProjectID {
			details["fromProject"], details["toProject"] = f.ProjectID, projectID
		}
		return s.audit(c.ctx(), tx, c, "file.update", "file", f.ID, details)
	})
	if err != nil {
		s.fail(c, "update file", err)
		return
	}
	s.writeFile(c, f.ID, http.StatusOK)
}

func (s *Service) duplicateFile(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Viewer, false)
	if !ok {
		return
	}
	var body struct {
		ProjectID *uuid.UUID `json:"projectId"`
		Name      *string    `json:"name"`
	}
	if r.ContentLength != 0 && !httpx.DecodeJSON(w, r, &body) {
		return
	}
	projectID := f.ProjectID
	if body.ProjectID != nil {
		projectID = *body.ProjectID
	}
	if !s.targetProject(c, projectID) {
		return
	}
	name := f.Name + " (copy)"
	if body.Name != nil {
		var problem string
		if name, problem = cleanName(*body.Name); problem != "" {
			httpx.WriteInvalid(w, r, "name", problem)
			return
		}
	} else if len([]rune(name)) > 200 {
		name = f.Name
	}
	id, err := s.insertFile(c, projectID, name, &f)
	if err != nil {
		s.fail(c, "duplicate file", err)
		return
	}
	s.writeFile(c, id, http.StatusCreated)
}

func (s *Service) trashFile(w http.ResponseWriter, r *http.Request)   { s.setFileTrashed(w, r, true) }
func (s *Service) restoreFile(w http.ResponseWriter, r *http.Request) { s.setFileTrashed(w, r, false) }

func (s *Service) setFileTrashed(w http.ResponseWriter, r *http.Request, trash bool) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Editor, true)
	if !ok {
		return
	}
	if (f.TrashedAt != nil) == trash {
		s.writeFile(c, f.ID, http.StatusOK)
		return
	}
	var at *time.Time
	action := "file.restore"
	if trash {
		now := time.Now()
		at, action = &now, "file.trash"
	}
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.SetFileTrashed(c.ctx(), dbq.SetFileTrashedParams{ID: f.ID, TrashedAt: at}); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, action, "file", f.ID, nil)
	})
	if err != nil {
		s.fail(c, action, err)
		return
	}
	s.writeFile(c, f.ID, http.StatusOK)
}

func (s *Service) deleteFile(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Owner, true)
	if !ok {
		return
	}
	if f.TrashedAt == nil {
		httpx.WriteError(w, r, http.StatusConflict, httpx.CodeConflict, "move the file to the trash first")
		return
	}
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		if err := q.DeleteFile(c.ctx(), f.ID); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "file.delete", "file", f.ID, map[string]any{"name": f.Name, "projectId": f.ProjectID})
	})
	if err != nil {
		s.fail(c, "delete file", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) getThumbnail(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Viewer, true)
	if !ok {
		return
	}
	t, err := dbq.New(s.pool).GetFileThumbnail(c.ctx(), f.ID)
	if err != nil {
		s.fail(c, "get thumbnail", err)
		return
	}
	w.Header().Set("Content-Type", t.ThumbnailType)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", t.UpdatedAt, bytes.NewReader(t.Thumbnail))
}

func (s *Service) putThumbnail(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Editor, false)
	if !ok {
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxThumbnail))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		httpx.WriteError(w, r, http.StatusRequestEntityTooLarge, httpx.CodeTooLarge, "the thumbnail must be at most 512 KB")
		return
	}
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "could not read the body")
		return
	}
	// Trust the bytes, not the header: only PNG and WebP are stored.
	ct := imageType(data)
	if ct == "" || ct != r.Header.Get("Content-Type") {
		httpx.WriteError(w, r, http.StatusUnsupportedMediaType, httpx.CodeBadRequest, "send a PNG or WebP image with its Content-Type")
		return
	}
	if err := dbq.New(s.pool).SetFileThumbnail(c.ctx(), dbq.SetFileThumbnailParams{ID: f.ID, Thumbnail: data, ThumbnailType: ct}); err != nil {
		s.fail(c, "store thumbnail", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func imageType(b []byte) string {
	switch {
	case bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n")):
		return "image/png"
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		return "image/webp"
	}
	return ""
}
