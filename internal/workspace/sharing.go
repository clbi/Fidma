package workspace

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

type shareLinkJSON struct {
	ID        uuid.UUID   `json:"id"`
	FileID    uuid.UUID   `json:"fileId"`
	Role      access.Role `json:"role"`
	URL       string      `json:"url,omitempty"`
	CreatedAt time.Time   `json:"createdAt"`
	ExpiresAt *time.Time  `json:"expiresAt,omitempty"`
}

// Share links last a day unless their creator picks another time (0 is
// never), and at most a year.
const (
	defaultShareLinkHours = 24
	maxShareLinkHours     = 8760
)

func hashShareToken(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

func (s *Service) listShareLinks(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Editor, false)
	if !ok {
		return
	}
	rows, err := dbq.New(s.pool).ListShareLinks(c.ctx(), f.ID)
	if err != nil {
		s.fail(c, "list share links", err)
		return
	}
	out := make([]shareLinkJSON, len(rows))
	for i, l := range rows {
		out[i] = shareLinkJSON{ID: l.ID, FileID: l.FileID, Role: access.Role(l.Role), CreatedAt: l.CreatedAt, ExpiresAt: l.ExpiresAt}
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

func (s *Service) createShareLink(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	f, ok := s.file(c, access.Editor, false)
	if !ok {
		return
	}
	var body struct {
		Role           access.Role `json:"role"`
		ExpiresInHours *int        `json:"expiresInHours"`
	}
	if !httpx.DecodeJSON(w, r, &body) {
		return
	}
	if body.Role != access.Viewer && body.Role != access.Commenter {
		httpx.WriteInvalid(w, r, "role", "a share link gives viewer or commenter access")
		return
	}
	hours := defaultShareLinkHours
	if body.ExpiresInHours != nil {
		hours = *body.ExpiresInHours
	}
	if hours < 0 || hours > maxShareLinkHours {
		httpx.WriteInvalid(w, r, "expiresInHours", "a share link lasts from 1 to 8760 hours, or 0 for never")
		return
	}
	var expiresAt *time.Time
	if hours > 0 {
		t := time.Now().Add(time.Duration(hours) * time.Hour)
		expiresAt = &t
	}
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	token := base64.RawURLEncoding.EncodeToString(b)
	var link dbq.CreateShareLinkRow
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		var err error
		link, err = q.CreateShareLink(c.ctx(), dbq.CreateShareLinkParams{FileID: f.ID, Role: int16(body.Role), TokenHash: hashShareToken(token), CreatedBy: c.by(), ExpiresAt: expiresAt})
		if err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "share_link.create", "file", f.ID, map[string]any{"link": link.ID, "role": body.Role.String(), "expiresInHours": hours})
	})
	if err != nil {
		s.fail(c, "create share link", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, shareLinkJSON{ID: link.ID, FileID: link.FileID, Role: access.Role(link.Role),
		URL: s.baseURL + "/share/" + token, CreatedAt: link.CreatedAt, ExpiresAt: link.ExpiresAt})
}

func (s *Service) revokeShareLink(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	id, ok := c.pathID("shareLinkId")
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	link, err := q.GetShareLink(c.ctx(), id)
	if err != nil {
		s.fail(c, "get share link", err)
		return
	}
	f, err := q.GetFileWithRole(c.ctx(), dbq.GetFileWithRoleParams{ID: link.FileID, UserID: c.userID, IsAdmin: c.isAdmin})
	if err != nil {
		s.fail(c, "get file", err)
		return
	}
	if !c.allowed(access.Role(f.Role), access.Editor) {
		return
	}
	if link.RevokedAt == nil {
		err = s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
			if err := q.RevokeShareLink(c.ctx(), id); err != nil {
				return err
			}
			return s.audit(c.ctx(), tx, c, "share_link.revoke", "file", f.ID, map[string]any{"link": id})
		})
		if err != nil {
			s.fail(c, "revoke share link", err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// redeemShareLink gives the caller the link's role on its file, keeping a
// higher role they already have, and returns the file.
func (s *Service) redeemShareLink(w http.ResponseWriter, r *http.Request) {
	c := s.begin(w, r)
	if c == nil {
		return
	}
	var fileID uuid.UUID
	err := s.withTx(c.ctx(), func(q *dbq.Queries, tx pgx.Tx) error {
		link, err := q.GetShareLinkByToken(c.ctx(), hashShareToken(r.PathValue("token")))
		if err != nil {
			return err
		}
		f, err := q.GetFileWithRole(c.ctx(), dbq.GetFileWithRoleParams{ID: link.FileID, UserID: c.userID, IsAdmin: c.isAdmin})
		if err != nil {
			return err
		}
		if f.TrashedAt != nil || f.ProjectTrashed {
			return pgx.ErrNoRows
		}
		fileID = f.ID
		if access.Role(f.Role) >= access.Role(link.Role) {
			return nil
		}
		if err := q.GrantFileRole(c.ctx(), dbq.GrantFileRoleParams{FileID: f.ID, UserID: c.userID, Role: link.Role, CreatedBy: c.by()}); err != nil {
			return err
		}
		return s.audit(c.ctx(), tx, c, "share_link.redeem", "file", f.ID, map[string]any{"link": link.ID, "role": access.Role(link.Role).String()})
	})
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "this link is invalid, was revoked or has expired")
		return
	}
	if err != nil {
		s.fail(c, "redeem share link", err)
		return
	}
	s.writeFile(c, fileID, http.StatusOK)
}

// FileRole is the role a user has on a file, for checks outside the API
// such as joining a file's room (D-03). Trashed files and files of trashed
// projects give no role.
func FileRole(ctx context.Context, db dbq.DBTX, userID uuid.UUID, isAdmin bool, fileID uuid.UUID) (access.Role, error) {
	f, err := dbq.New(db).GetFileWithRole(ctx, dbq.GetFileWithRoleParams{ID: fileID, UserID: userID, IsAdmin: isAdmin})
	if errors.Is(err, pgx.ErrNoRows) {
		return access.None, nil
	}
	if err != nil {
		return access.None, err
	}
	if f.TrashedAt != nil || f.ProjectTrashed {
		return access.None, nil
	}
	return access.Role(f.Role), nil
}
