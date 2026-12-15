package assets

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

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

// Limits are the largest uploads accepted.
type Limits struct {
	Image int64
	Font  int64
}

// DefaultLimits are used when a limit is zero.
var DefaultLimits = Limits{Image: 20 << 20, Font: 10 << 20}

// gracePeriod is how long an unused asset is kept before cleanup removes it.
const gracePeriod = 24 * time.Hour

// Service serves the assets API.
type Service struct {
	pool   *pgxpool.Pool
	log    *slog.Logger
	stores *Stores
	limits Limits
}

// New returns the service.
func New(pool *pgxpool.Pool, log *slog.Logger, stores *Stores, limits Limits) *Service {
	if limits.Image <= 0 {
		limits.Image = DefaultLimits.Image
	}
	if limits.Font <= 0 {
		limits.Font = DefaultLimits.Font
	}
	return &Service{pool: pool, log: log, stores: stores, limits: limits}
}

// Router is where the service registers its routes (server.Server).
type Router interface {
	HandleAPI(pattern string, h http.HandlerFunc)
}

// Register adds the service's routes.
func (s *Service) Register(r Router) {
	r.HandleAPI("POST /api/v1/files/{fileId}/assets", s.uploadImage)
	r.HandleAPI("GET /api/v1/files/{fileId}/assets/{hash}", s.getFileAsset)
	r.HandleAPI("GET /api/v1/files/{fileId}/fonts", s.listFileFonts)
	r.HandleAPI("GET /api/v1/teams/{teamId}/fonts", s.listTeamFonts)
	r.HandleAPI("POST /api/v1/teams/{teamId}/fonts", s.uploadFont)
	r.HandleAPI("DELETE /api/v1/teams/{teamId}/fonts/{hash}", s.deleteFont)
}

type assetJSON struct {
	Hash        string `json:"hash"`
	Kind        string `json:"kind"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
	URL         string `json:"url"`
}

type fontJSON struct {
	assetJSON
	Family string `json:"family"`
	Weight int32  `json:"weight"`
	Style  string `json:"style"`
}

func notFound(w http.ResponseWriter, r *http.Request) {
	httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "not found")
}

func (s *Service) internal(w http.ResponseWriter, r *http.Request, what string, err error) {
	s.log.ErrorContext(r.Context(), what, "error", err, "request_id", httpx.RequestID(r.Context()))
	httpx.WriteInternal(w, r)
}

// fileRole loads the file in the path and checks the caller's role on it.
func (s *Service) fileRole(w http.ResponseWriter, r *http.Request, need access.Role) (auth.Principal, dbq.GetFileWithRoleRow, bool) {
	p, ok := auth.Require(w, r)
	if !ok {
		return p, dbq.GetFileWithRoleRow{}, false
	}
	id, err := uuid.Parse(r.PathValue("fileId"))
	if err != nil {
		notFound(w, r)
		return p, dbq.GetFileWithRoleRow{}, false
	}
	f, err := dbq.New(s.pool).GetFileWithRole(r.Context(), dbq.GetFileWithRoleParams{ID: id, UserID: p.User.ID, IsAdmin: p.User.IsAdmin})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (f.Role == 0 || f.ProjectTrashed || f.TrashedAt != nil)) {
		notFound(w, r)
		return p, f, false
	}
	if err != nil {
		s.internal(w, r, "get file", err)
		return p, f, false
	}
	if !access.Role(f.Role).Can(need) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "you need to be an "+need.String()+" of this file")
		return p, f, false
	}
	return p, f, true
}

// teamRole loads the team in the path and checks the caller's role on it.
func (s *Service) teamRole(w http.ResponseWriter, r *http.Request, need access.Role) (auth.Principal, uuid.UUID, bool) {
	p, ok := auth.Require(w, r)
	if !ok {
		return p, uuid.Nil, false
	}
	id, err := uuid.Parse(r.PathValue("teamId"))
	if err != nil {
		notFound(w, r)
		return p, id, false
	}
	t, err := dbq.New(s.pool).GetTeam(r.Context(), dbq.GetTeamParams{ID: id, UserID: p.User.ID, IsAdmin: p.User.IsAdmin})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && t.Role == 0) {
		notFound(w, r)
		return p, id, false
	}
	if err != nil {
		s.internal(w, r, "get team", err)
		return p, id, false
	}
	if !access.Role(t.Role).Can(need) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "you need to be an "+need.String()+" of this team")
		return p, id, false
	}
	return p, id, true
}

// readUpload reads the body up to limit and checks its type with sniff.
func readUpload(w http.ResponseWriter, r *http.Request, limit int64, sniff func([]byte) string, what string) ([]byte, string, bool) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		httpx.WriteError(w, r, http.StatusRequestEntityTooLarge, httpx.CodeTooLarge, "the "+what+" must be at most "+strconv.FormatInt(limit>>20, 10)+" MB")
		return nil, "", false
	}
	if err != nil {
		httpx.WriteError(w, r, http.StatusBadRequest, httpx.CodeBadRequest, "could not read the body")
		return nil, "", false
	}
	ct := sniff(data)
	if ct == "" {
		kinds := "PNG, JPEG, GIF, WebP or AVIF"
		if what == "font" {
			kinds = "WOFF2, WOFF, TTF or OTF"
		}
		httpx.WriteError(w, r, http.StatusUnsupportedMediaType, httpx.CodeBadRequest, "send a "+kinds+" "+what)
		return nil, "", false
	}
	return data, ct, true
}

// store records the asset and its content in tx and returns its hash.
func (s *Service) store(ctx context.Context, tx pgx.Tx, kind, ct string, data []byte) (string, error) {
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	q := dbq.New(tx)
	row, err := q.UpsertAsset(ctx, dbq.UpsertAssetParams{Hash: hash, Kind: kind, ContentType: ct, Size: int64(len(data)), Backend: s.stores.Default})
	if err != nil {
		return "", err
	}
	if row.Inserted {
		st, err := s.stores.get(row.Backend)
		if err != nil {
			return "", err
		}
		if err := st.Put(ctx, tx, hash, ct, data); err != nil {
			return "", err
		}
	}
	return hash, nil
}

func (s *Service) uploadImage(w http.ResponseWriter, r *http.Request) {
	p, f, ok := s.fileRole(w, r, access.Editor)
	if !ok {
		return
	}
	data, ct, ok := readUpload(w, r, s.limits.Image, sniffImage, "image")
	if !ok {
		return
	}
	var hash string
	err := db.WithTx(r.Context(), s.pool, func(tx pgx.Tx) error {
		var err error
		if hash, err = s.store(r.Context(), tx, "image", ct, data); err != nil {
			return err
		}
		return dbq.New(tx).LinkFileAsset(r.Context(), dbq.LinkFileAssetParams{FileID: f.ID, Hash: hash, CreatedBy: uuid.NullUUID{UUID: p.User.ID, Valid: true}})
	})
	if err != nil {
		s.internal(w, r, "store image", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, assetJSON{Hash: hash, Kind: "image", ContentType: ct, Size: int64(len(data)), URL: assetURL(f.ID, hash)})
}

func assetURL(fileID uuid.UUID, hash string) string {
	return "/api/v1/files/" + fileID.String() + "/assets/" + hash
}

var hashPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// getFileAsset serves an image used in the file or a font of its team.
func (s *Service) getFileAsset(w http.ResponseWriter, r *http.Request) {
	_, f, ok := s.fileRole(w, r, access.Viewer)
	if !ok {
		return
	}
	hash := r.PathValue("hash")
	if !hashPattern.MatchString(hash) {
		notFound(w, r)
		return
	}
	ctx := r.Context()
	q := dbq.New(s.pool)
	linked, err := q.FileHasAsset(ctx, dbq.FileHasAssetParams{FileID: f.ID, Hash: hash})
	if err == nil && !linked {
		linked, err = q.TeamHasFont(ctx, dbq.TeamHasFontParams{TeamID: f.TeamID, Hash: hash})
	}
	if err != nil {
		s.internal(w, r, "check asset", err)
		return
	}
	if !linked {
		notFound(w, r)
		return
	}
	// Content never changes for a hash, so browsers may keep it.
	etag := `"` + hash + `"`
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	a, err := q.GetAsset(ctx, hash)
	if err != nil {
		s.internal(w, r, "get asset", err)
		return
	}
	st, err := s.stores.get(a.Backend)
	if err != nil {
		s.internal(w, r, "asset backend", err)
		return
	}
	data, err := st.Get(ctx, s.pool, hash)
	if err != nil {
		s.internal(w, r, "read asset", err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", a.ContentType)
	h.Set("Content-Length", strconv.Itoa(len(data)))
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	h.Set("ETag", etag)
	h.Set("Content-Security-Policy", "default-src 'none'")
	_, _ = w.Write(data)
}

func (s *Service) fonts(w http.ResponseWriter, r *http.Request, teamID uuid.UUID, urlFor func(hash string) string) {
	rows, err := dbq.New(s.pool).ListTeamFonts(r.Context(), teamID)
	if err != nil {
		s.internal(w, r, "list fonts", err)
		return
	}
	out := make([]fontJSON, len(rows))
	for i, f := range rows {
		out[i] = fontJSON{assetJSON: assetJSON{Hash: f.Hash, Kind: "font", ContentType: f.ContentType, Size: f.Size, URL: urlFor(f.Hash)},
			Family: f.Family, Weight: f.Weight, Style: f.Style}
	}
	httpx.WriteJSON(w, http.StatusOK, out)
}

// listFileFonts lists the fonts of the file's team, with URLs the file's
// viewers can load them from.
func (s *Service) listFileFonts(w http.ResponseWriter, r *http.Request) {
	if _, f, ok := s.fileRole(w, r, access.Viewer); ok {
		s.fonts(w, r, f.TeamID, func(hash string) string { return assetURL(f.ID, hash) })
	}
}

func (s *Service) listTeamFonts(w http.ResponseWriter, r *http.Request) {
	if _, teamID, ok := s.teamRole(w, r, access.Viewer); ok {
		s.fonts(w, r, teamID, func(string) string { return "" })
	}
}

// uploadFont adds a font to a team. family, weight (1-1000, default 400)
// and style (normal or italic) come as query parameters.
func (s *Service) uploadFont(w http.ResponseWriter, r *http.Request) {
	p, teamID, ok := s.teamRole(w, r, access.Editor)
	if !ok {
		return
	}
	q := r.URL.Query()
	family := strings.TrimSpace(q.Get("family"))
	if family == "" || len(family) > 100 || strings.IndexFunc(family, unicode.IsControl) >= 0 {
		httpx.WriteInvalid(w, r, "family", "give the font family name, up to 100 characters")
		return
	}
	weight := 400
	if v := q.Get("weight"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 1000 {
			httpx.WriteInvalid(w, r, "weight", "weight must be 1 to 1000")
			return
		}
		weight = n
	}
	style := q.Get("style")
	if style == "" {
		style = "normal"
	}
	if style != "normal" && style != "italic" {
		httpx.WriteInvalid(w, r, "style", "style must be normal or italic")
		return
	}
	data, ct, ok := readUpload(w, r, s.limits.Font, sniffFont, "font")
	if !ok {
		return
	}
	var hash string
	err := db.WithTx(r.Context(), s.pool, func(tx pgx.Tx) error {
		var err error
		if hash, err = s.store(r.Context(), tx, "font", ct, data); err != nil {
			return err
		}
		if err := dbq.New(tx).AddTeamFont(r.Context(), dbq.AddTeamFontParams{TeamID: teamID, Hash: hash, Family: family, Weight: int32(weight), Style: style,
			CreatedBy: uuid.NullUUID{UUID: p.User.ID, Valid: true}}); err != nil {
			return err
		}
		return audit.Record(r.Context(), tx, r, audit.Entry{Actor: p.User.ID, Action: "font.add", TargetType: "team", TargetID: teamID.String(),
			Details: map[string]any{"hash": hash, "family": family, "weight": weight, "style": style}})
	})
	if err != nil {
		s.internal(w, r, "store font", err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, fontJSON{assetJSON: assetJSON{Hash: hash, Kind: "font", ContentType: ct, Size: int64(len(data))},
		Family: family, Weight: int32(weight), Style: style})
}

func (s *Service) deleteFont(w http.ResponseWriter, r *http.Request) {
	p, teamID, ok := s.teamRole(w, r, access.Editor)
	if !ok {
		return
	}
	hash := r.PathValue("hash")
	var n int64
	err := db.WithTx(r.Context(), s.pool, func(tx pgx.Tx) error {
		var err error
		if n, err = dbq.New(tx).DeleteTeamFont(r.Context(), dbq.DeleteTeamFontParams{TeamID: teamID, Hash: hash}); err != nil || n == 0 {
			return err
		}
		return audit.Record(r.Context(), tx, r, audit.Entry{Actor: p.User.ID, Action: "font.remove", TargetType: "team", TargetID: teamID.String(),
			Details: map[string]any{"hash": hash}})
	})
	if err != nil {
		s.internal(w, r, "delete font", err)
		return
	}
	if n == 0 {
		notFound(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// Cleanup removes assets that no file or team has used for the grace
// period, from the database and their backend. The server runs it hourly.
func (s *Service) Cleanup(ctx context.Context) error {
	before := time.Now().Add(-gracePeriod)
	unused, err := dbq.New(s.pool).ListUnusedAssets(ctx, before)
	if err != nil {
		return err
	}
	var errs []error
	for _, a := range unused {
		err := db.WithTx(ctx, s.pool, func(tx pgx.Tx) error {
			q := dbq.New(tx)
			locked, err := q.LockUnusedAsset(ctx, dbq.LockUnusedAssetParams{Hash: a.Hash, Before: before})
			if errors.Is(err, pgx.ErrNoRows) {
				return nil // used again in the meantime
			}
			if err != nil {
				return err
			}
			st, err := s.stores.get(locked.Backend)
			if err != nil {
				return err
			}
			if err := st.Delete(ctx, tx, a.Hash); err != nil {
				return err
			}
			return q.DeleteAsset(ctx, a.Hash)
		})
		if err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
