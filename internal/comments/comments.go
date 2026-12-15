// Package comments serves a file's comment threads (K-02): pins on a page
// point or a node, replies, resolving and @mentions. Comments live in
// Postgres, not in the file's Yjs document, so commenters (who may not
// edit the document) can write them and they have their own history.
package comments

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
	"github.com/clbi/fidma/internal/workspace"
)

// Limits.
const (
	maxBody     = 5000
	maxMentions = 50
	maxIDLength = 100
)

// Event is something that happened to a thread that people may be told
// about (K-03): a new thread or reply, with who was mentioned.
type Event struct {
	FileID   uuid.UUID
	ThreadID uuid.UUID
	Comment  uuid.UUID
	Author   dbq.User
	// Mentioned are the users mentioned in the comment who may see the file.
	Mentioned []uuid.UUID
	// Reply is true for a reply, false for the comment that started a thread.
	Reply bool
}

// Notifier hears about new comments. It runs in the transaction that
// stores the comment, so what it records commits or rolls back with it.
type Notifier interface {
	CommentAdded(ctx context.Context, tx pgx.Tx, e Event) error
}

// Service handles the comment endpoints.
type Service struct {
	pool *pgxpool.Pool
	log  *slog.Logger
	// Notify, when set, hears about every new comment.
	Notify Notifier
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
	r.HandleAPI("GET /api/v1/files/{fileId}/comments", s.list)
	r.HandleAPI("POST /api/v1/files/{fileId}/comments", s.create)
	r.HandleAPI("PATCH /api/v1/files/{fileId}/comments/{threadId}", s.update)
	r.HandleAPI("DELETE /api/v1/files/{fileId}/comments/{threadId}", s.deleteThread)
	r.HandleAPI("POST /api/v1/files/{fileId}/comments/{threadId}/replies", s.reply)
	r.HandleAPI("PATCH /api/v1/files/{fileId}/comments/{threadId}/replies/{commentId}", s.edit)
	r.HandleAPI("DELETE /api/v1/files/{fileId}/comments/{threadId}/replies/{commentId}", s.deleteComment)
}

// Anchor is where a thread's pin is (CommentAnchor in the OpenAPI spec).
type Anchor struct {
	PageID  string   `json:"pageId"`
	X       float64  `json:"x"`
	Y       float64  `json:"y"`
	NodeID  *string  `json:"nodeId"`
	OffsetX *float64 `json:"offsetX,omitempty"`
	OffsetY *float64 `json:"offsetY,omitempty"`
}

// Mention is a person mentioned in a comment.
type Mention struct {
	UserID uuid.UUID `json:"userId"`
	Name   string    `json:"name"`
}

// Comment is the API shape of a comment.
type Comment struct {
	ID         uuid.UUID  `json:"id"`
	ThreadID   uuid.UUID  `json:"threadId"`
	AuthorID   *uuid.UUID `json:"authorId"`
	AuthorName string     `json:"authorName"`
	Body       string     `json:"body"`
	Mentions   []Mention  `json:"mentions"`
	CreatedAt  time.Time  `json:"createdAt"`
	EditedAt   *time.Time `json:"editedAt"`
}

// Thread is the API shape of a thread with its comments.
type Thread struct {
	ID         uuid.UUID  `json:"id"`
	FileID     uuid.UUID  `json:"fileId"`
	Number     int32      `json:"number"`
	Anchor     Anchor     `json:"anchor"`
	CreatedAt  time.Time  `json:"createdAt"`
	ResolvedAt *time.Time `json:"resolvedAt"`
	ResolvedBy *uuid.UUID `json:"resolvedBy"`
	Comments   []Comment  `json:"comments"`
}

type caller struct {
	file uuid.UUID
	user dbq.User
	role access.Role
}

// file checks the caller's role on the path's file. It writes the error
// response and returns false when the caller is signed out, has no role
// (404) or less than need (403).
func (s *Service) file(w http.ResponseWriter, r *http.Request, need access.Role) (caller, bool) {
	p, ok := auth.Require(w, r)
	if !ok {
		return caller{}, false
	}
	id, err := uuid.Parse(r.PathValue("fileId"))
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such file")
		return caller{}, false
	}
	role, err := workspace.FileRole(r.Context(), s.pool, p.User.ID, p.User.IsAdmin, id)
	if err != nil {
		s.fail(w, r, "file role", err)
		return caller{}, false
	}
	if role == access.None {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such file")
		return caller{}, false
	}
	if !role.Can(need) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "you need the "+need.String()+" role on this file")
		return caller{}, false
	}
	return caller{file: id, user: p.User, role: role}, true
}

func (s *Service) fail(w http.ResponseWriter, r *http.Request, what string, err error) {
	s.log.ErrorContext(r.Context(), "comments: "+what, "error", err)
	httpx.WriteInternal(w, r)
}

func pathID(w http.ResponseWriter, r *http.Request, name, what string) (uuid.UUID, bool) {
	id, err := uuid.Parse(r.PathValue(name))
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such "+what)
		return uuid.Nil, false
	}
	return id, true
}

// thread loads the path's thread of c's file.
func (s *Service) thread(w http.ResponseWriter, r *http.Request, q *dbq.Queries, c caller) (dbq.CommentThread, bool) {
	id, ok := pathID(w, r, "threadId", "thread")
	if !ok {
		return dbq.CommentThread{}, false
	}
	t, err := q.GetCommentThread(r.Context(), dbq.GetCommentThreadParams{ID: id, FileID: c.file})
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such thread")
		return t, false
	}
	if err != nil {
		s.fail(w, r, "thread", err)
		return t, false
	}
	return t, true
}

func finite(v ...float64) bool {
	for _, f := range v {
		if math.IsNaN(f) || math.IsInf(f, 0) || math.Abs(f) > 1e9 {
			return false
		}
	}
	return true
}

// checkAnchor validates an anchor and writes the error.
func checkAnchor(w http.ResponseWriter, r *http.Request, a *Anchor) bool {
	if a == nil {
		httpx.WriteInvalid(w, r, "anchor", "is required")
		return false
	}
	if a.PageID == "" || len(a.PageID) > maxIDLength {
		httpx.WriteInvalid(w, r, "anchor.pageId", "must be 1 to 100 characters")
		return false
	}
	if a.NodeID != nil && (*a.NodeID == "" || len(*a.NodeID) > maxIDLength) {
		httpx.WriteInvalid(w, r, "anchor.nodeId", "must be 1 to 100 characters")
		return false
	}
	ox, oy := 0.0, 0.0
	if a.OffsetX != nil {
		ox = *a.OffsetX
	}
	if a.OffsetY != nil {
		oy = *a.OffsetY
	}
	if !finite(a.X, a.Y, ox, oy) {
		httpx.WriteInvalid(w, r, "anchor", "coordinates must be finite numbers")
		return false
	}
	return true
}

type bodyRequest struct {
	Body     string      `json:"body"`
	Mentions []uuid.UUID `json:"mentions"`
}

func checkBody(w http.ResponseWriter, r *http.Request, b *bodyRequest) bool {
	b.Body = strings.TrimSpace(b.Body)
	if b.Body == "" || len([]rune(b.Body)) > maxBody {
		httpx.WriteInvalid(w, r, "body", "must be 1 to 5000 characters")
		return false
	}
	if len(b.Mentions) > maxMentions {
		httpx.WriteInvalid(w, r, "mentions", "at most 50 people")
		return false
	}
	return true
}

// mentionable keeps the mentioned users who may see the file.
func (s *Service) mentionable(ctx context.Context, db dbq.DBTX, fileID uuid.UUID, ids []uuid.UUID) ([]uuid.UUID, error) {
	q := dbq.New(db)
	seen := map[uuid.UUID]bool{}
	var out []uuid.UUID
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		u, err := q.GetUser(ctx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if u.DisabledAt != nil {
			continue
		}
		role, err := workspace.FileRole(ctx, db, u.ID, u.IsAdmin, fileID)
		if err != nil {
			return nil, err
		}
		if role != access.None {
			out = append(out, id)
		}
	}
	return out, nil
}

// addComment stores a comment and its mentions and tells the notifier.
func (s *Service) addComment(ctx context.Context, tx pgx.Tx, c caller, threadID uuid.UUID, b bodyRequest, reply bool) error {
	q := dbq.New(tx)
	cm, err := q.CreateComment(ctx, dbq.CreateCommentParams{ThreadID: threadID, AuthorID: uuid.NullUUID{UUID: c.user.ID, Valid: true}, Body: b.Body})
	if err != nil {
		return err
	}
	mentioned, err := s.setMentions(ctx, tx, c.file, cm.ID, b.Mentions)
	if err != nil {
		return err
	}
	if s.Notify != nil {
		return s.Notify.CommentAdded(ctx, tx, Event{
			FileID: c.file, ThreadID: threadID, Comment: cm.ID, Author: c.user, Mentioned: mentioned, Reply: reply,
		})
	}
	return nil
}

func (s *Service) setMentions(ctx context.Context, db dbq.DBTX, fileID, commentID uuid.UUID, ids []uuid.UUID) ([]uuid.UUID, error) {
	q := dbq.New(db)
	mentioned, err := s.mentionable(ctx, db, fileID, ids)
	if err != nil {
		return nil, err
	}
	if err := q.ClearCommentMentions(ctx, commentID); err != nil {
		return nil, err
	}
	for _, id := range mentioned {
		if err := q.AddCommentMention(ctx, dbq.AddCommentMentionParams{CommentID: commentID, UserID: id}); err != nil {
			return nil, err
		}
	}
	return mentioned, nil
}

// load returns threads with their comments and mentions.
func load(ctx context.Context, q *dbq.Queries, threads []dbq.CommentThread) ([]Thread, error) {
	out := make([]Thread, 0, len(threads))
	if len(threads) == 0 {
		return out, nil
	}
	ids := make([]uuid.UUID, len(threads))
	for i, t := range threads {
		ids[i] = t.ID
	}
	rows, err := q.ListCommentsOfThreads(ctx, ids)
	if err != nil {
		return nil, err
	}
	commentIDs := make([]uuid.UUID, len(rows))
	for i, c := range rows {
		commentIDs[i] = c.ID
	}
	mentions, err := q.ListMentionsOfComments(ctx, commentIDs)
	if err != nil {
		return nil, err
	}
	byComment := map[uuid.UUID][]Mention{}
	for _, m := range mentions {
		byComment[m.CommentID] = append(byComment[m.CommentID], Mention{UserID: m.UserID, Name: m.Name})
	}
	byThread := map[uuid.UUID][]Comment{}
	for _, c := range rows {
		cm := Comment{
			ID: c.ID, ThreadID: c.ThreadID, AuthorName: c.AuthorName, Body: c.Body,
			Mentions: byComment[c.ID], CreatedAt: c.CreatedAt, EditedAt: c.EditedAt,
		}
		if cm.Mentions == nil {
			cm.Mentions = []Mention{}
		}
		if c.AuthorID.Valid {
			id := c.AuthorID.UUID
			cm.AuthorID = &id
		}
		byThread[c.ThreadID] = append(byThread[c.ThreadID], cm)
	}
	for _, t := range threads {
		th := Thread{
			ID: t.ID, FileID: t.FileID, Number: t.Number, CreatedAt: t.CreatedAt, ResolvedAt: t.ResolvedAt,
			Anchor:   Anchor{PageID: t.PageID, X: t.X, Y: t.Y},
			Comments: byThread[t.ID],
		}
		if th.Comments == nil {
			th.Comments = []Comment{}
		}
		if t.NodeID.Valid {
			node, ox, oy := t.NodeID.String, t.OffsetX, t.OffsetY
			th.Anchor.NodeID, th.Anchor.OffsetX, th.Anchor.OffsetY = &node, &ox, &oy
		}
		if t.ResolvedBy.Valid {
			id := t.ResolvedBy.UUID
			th.ResolvedBy = &id
		}
		out = append(out, th)
	}
	return out, nil
}

// respond writes one thread as it is now.
func (s *Service) respond(w http.ResponseWriter, r *http.Request, c caller, threadID uuid.UUID, status int) {
	q := dbq.New(s.pool)
	t, err := q.GetCommentThread(r.Context(), dbq.GetCommentThreadParams{ID: threadID, FileID: c.file})
	if err != nil {
		s.fail(w, r, "reload thread", err)
		return
	}
	threads, err := load(r.Context(), q, []dbq.CommentThread{t})
	if err != nil {
		s.fail(w, r, "reload thread", err)
		return
	}
	httpx.WriteJSON(w, status, threads[0])
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Viewer)
	if !ok {
		return
	}
	which := r.URL.Query().Get("resolved")
	switch which {
	case "":
		which = "open"
	case "open", "resolved", "all":
	default:
		httpx.WriteInvalid(w, r, "resolved", "must be open, resolved or all")
		return
	}
	q := dbq.New(s.pool)
	rows, err := q.ListCommentThreads(r.Context(), dbq.ListCommentThreadsParams{FileID: c.file, Which: which})
	if err != nil {
		s.fail(w, r, "list", err)
		return
	}
	threads, err := load(r.Context(), q, rows)
	if err != nil {
		s.fail(w, r, "list", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, threads)
}

func anchorParams(a Anchor) (node pgtype.Text, ox, oy float64) {
	if a.NodeID != nil {
		node = pgtype.Text{String: *a.NodeID, Valid: true}
		if a.OffsetX != nil {
			ox = *a.OffsetX
		}
		if a.OffsetY != nil {
			oy = *a.OffsetY
		}
	}
	return node, ox, oy
}

func (s *Service) create(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Commenter)
	if !ok {
		return
	}
	var req struct {
		bodyRequest
		Anchor *Anchor `json:"anchor"`
	}
	if !httpx.DecodeJSON(w, r, &req) || !checkBody(w, r, &req.bodyRequest) || !checkAnchor(w, r, req.Anchor) {
		return
	}
	var threadID uuid.UUID
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		q := dbq.New(tx)
		if err := q.LockFileForComments(r.Context(), c.file); err != nil {
			return err
		}
		node, ox, oy := anchorParams(*req.Anchor)
		t, err := q.CreateCommentThread(r.Context(), dbq.CreateCommentThreadParams{
			FileID: c.file, PageID: req.Anchor.PageID, X: req.Anchor.X, Y: req.Anchor.Y,
			NodeID: node, OffsetX: ox, OffsetY: oy, CreatedBy: uuid.NullUUID{UUID: c.user.ID, Valid: true},
		})
		if err != nil {
			return err
		}
		threadID = t.ID
		return s.addComment(r.Context(), tx, c, t.ID, req.bodyRequest, false)
	})
	if err != nil {
		s.fail(w, r, "create", err)
		return
	}
	s.respond(w, r, c, threadID, http.StatusCreated)
}

// mayManage says whether c may move or delete what author created: the
// author, or an editor.
func mayManage(c caller, author uuid.NullUUID) bool {
	return c.role.Can(access.Editor) || (author.Valid && author.UUID == c.user.ID)
}

func (s *Service) update(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Commenter)
	if !ok {
		return
	}
	var req struct {
		Resolved *bool   `json:"resolved"`
		Anchor   *Anchor `json:"anchor"`
	}
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	if req.Anchor != nil && !checkAnchor(w, r, req.Anchor) {
		return
	}
	q := dbq.New(s.pool)
	t, ok := s.thread(w, r, q, c)
	if !ok {
		return
	}
	if req.Anchor != nil && !mayManage(c, t.CreatedBy) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "only the person who started the thread, or an editor, can move it")
		return
	}
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		q := dbq.New(tx)
		if req.Resolved != nil {
			if err := q.SetCommentThreadResolved(r.Context(), dbq.SetCommentThreadResolvedParams{
				ID: t.ID, Resolved: *req.Resolved, By: uuid.NullUUID{UUID: c.user.ID, Valid: true},
			}); err != nil {
				return err
			}
		}
		if req.Anchor != nil {
			node, ox, oy := anchorParams(*req.Anchor)
			if err := q.MoveCommentThread(r.Context(), dbq.MoveCommentThreadParams{
				ID: t.ID, PageID: req.Anchor.PageID, X: req.Anchor.X, Y: req.Anchor.Y, NodeID: node, OffsetX: ox, OffsetY: oy,
			}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		s.fail(w, r, "update", err)
		return
	}
	s.respond(w, r, c, t.ID, http.StatusOK)
}

func (s *Service) deleteThread(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Commenter)
	if !ok {
		return
	}
	q := dbq.New(s.pool)
	t, ok := s.thread(w, r, q, c)
	if !ok {
		return
	}
	if !mayManage(c, t.CreatedBy) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "only the person who started the thread, or an editor, can delete it")
		return
	}
	if err := q.DeleteCommentThread(r.Context(), t.ID); err != nil {
		s.fail(w, r, "delete thread", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) reply(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Commenter)
	if !ok {
		return
	}
	var req bodyRequest
	if !httpx.DecodeJSON(w, r, &req) || !checkBody(w, r, &req) {
		return
	}
	t, ok := s.thread(w, r, dbq.New(s.pool), c)
	if !ok {
		return
	}
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		if t.ResolvedAt != nil {
			if err := dbq.New(tx).SetCommentThreadResolved(r.Context(), dbq.SetCommentThreadResolvedParams{ID: t.ID, Resolved: false}); err != nil {
				return err
			}
		}
		return s.addComment(r.Context(), tx, c, t.ID, req, true)
	})
	if err != nil {
		s.fail(w, r, "reply", err)
		return
	}
	s.respond(w, r, c, t.ID, http.StatusCreated)
}

// comment loads the path's thread and comment.
func (s *Service) comment(w http.ResponseWriter, r *http.Request, c caller) (dbq.CommentThread, dbq.Comment, bool) {
	q := dbq.New(s.pool)
	t, ok := s.thread(w, r, q, c)
	if !ok {
		return t, dbq.Comment{}, false
	}
	id, ok := pathID(w, r, "commentId", "comment")
	if !ok {
		return t, dbq.Comment{}, false
	}
	cm, err := q.GetComment(r.Context(), dbq.GetCommentParams{ID: id, ThreadID: t.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "no such comment")
		return t, cm, false
	}
	if err != nil {
		s.fail(w, r, "comment", err)
		return t, cm, false
	}
	return t, cm, true
}

func (s *Service) edit(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Commenter)
	if !ok {
		return
	}
	var req bodyRequest
	if !httpx.DecodeJSON(w, r, &req) || !checkBody(w, r, &req) {
		return
	}
	t, cm, ok := s.comment(w, r, c)
	if !ok {
		return
	}
	if !cm.AuthorID.Valid || cm.AuthorID.UUID != c.user.ID {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "only its author can change a comment")
		return
	}
	err := pgx.BeginFunc(r.Context(), s.pool, func(tx pgx.Tx) error {
		q := dbq.New(tx)
		if err := q.EditComment(r.Context(), dbq.EditCommentParams{ID: cm.ID, Body: req.Body}); err != nil {
			return err
		}
		_, err := s.setMentions(r.Context(), tx, c.file, cm.ID, req.Mentions)
		return err
	})
	if err != nil {
		s.fail(w, r, "edit", err)
		return
	}
	s.respond(w, r, c, t.ID, http.StatusOK)
}

func (s *Service) deleteComment(w http.ResponseWriter, r *http.Request) {
	c, ok := s.file(w, r, access.Commenter)
	if !ok {
		return
	}
	t, cm, ok := s.comment(w, r, c)
	if !ok {
		return
	}
	if !mayManage(c, cm.AuthorID) {
		httpx.WriteError(w, r, http.StatusForbidden, httpx.CodeForbidden, "only its author, or an editor, can delete a comment")
		return
	}
	q := dbq.New(s.pool)
	first, err := q.FirstCommentOfThread(r.Context(), t.ID)
	if err != nil {
		s.fail(w, r, "delete comment", err)
		return
	}
	if first == cm.ID {
		httpx.WriteError(w, r, http.StatusConflict, httpx.CodeConflict, "this comment started the thread; delete the thread instead")
		return
	}
	if err := q.DeleteComment(r.Context(), cm.ID); err != nil {
		s.fail(w, r, "delete comment", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
