// Package notify tells people what others did that concerns them (K-03):
// a mention in a comment, a reply in a thread they are part of, a role
// given to them. Notifications are listed in the app, and emailed when
// still unread a few minutes later and the person wants email.
package notify

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/comments"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
	"github.com/clbi/fidma/internal/workspace"
)

// Kinds of notification.
const (
	KindMention = "mention"
	KindReply   = "reply"
	KindShare   = "share"
)

// EmailDelay is how long a notification stays unread before it is emailed.
const EmailDelay = 3 * time.Minute

// Service records notifications, serves them and emails them.
type Service struct {
	pool    *pgxpool.Pool
	log     *slog.Logger
	baseURL string
	// Mailer sends email; nil means the installation sends none.
	Mailer Mailer
}

// New returns the service. baseURL is the installation's public URL, for
// links in email.
func New(pool *pgxpool.Pool, log *slog.Logger, baseURL string) *Service {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Service{pool: pool, log: log, baseURL: strings.TrimRight(baseURL, "/")}
}

// Router is where the service registers its routes (server.Server).
type Router interface {
	HandleAPI(pattern string, h http.HandlerFunc)
}

// Register adds the routes.
func (s *Service) Register(r Router) {
	r.HandleAPI("GET /api/v1/notifications", s.list)
	r.HandleAPI("POST /api/v1/notifications/read", s.markRead)
	r.HandleAPI("GET /api/v1/notifications/settings", s.getSettings)
	r.HandleAPI("PUT /api/v1/notifications/settings", s.putSettings)
}

var _ comments.Notifier = (*Service)(nil)

// CommentAdded notifies the people mentioned in a comment and, for a reply,
// the others in the thread.
func (s *Service) CommentAdded(ctx context.Context, tx pgx.Tx, e comments.Event) error {
	q := dbq.New(tx)
	told := map[uuid.UUID]bool{e.Author.ID: true}
	add := func(user uuid.UUID, kind string) error {
		if told[user] {
			return nil
		}
		told[user] = true
		return q.CreateNotification(ctx, dbq.CreateNotificationParams{
			UserID: user, Kind: kind, ActorID: uuid.NullUUID{UUID: e.Author.ID, Valid: true},
			Resource: "files", ResourceID: e.FileID,
			ThreadID:  uuid.NullUUID{UUID: e.ThreadID, Valid: true},
			CommentID: uuid.NullUUID{UUID: e.Comment, Valid: true},
		})
	}
	for _, id := range e.Mentioned {
		if err := add(id, KindMention); err != nil {
			return err
		}
	}
	if !e.Reply {
		return nil
	}
	people, err := q.ThreadParticipants(ctx, e.ThreadID)
	if err != nil {
		return err
	}
	for _, p := range people {
		if !p.Valid || told[p.UUID] {
			continue
		}
		u, err := q.GetUser(ctx, p.UUID)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		// Only people who can still see the file.
		role, err := workspace.FileRole(ctx, tx, u.ID, u.IsAdmin, e.FileID)
		if err != nil {
			return err
		}
		if role == access.None || u.DisabledAt != nil {
			continue
		}
		if err := add(u.ID, KindReply); err != nil {
			return err
		}
	}
	return nil
}

// Shared notifies a person given a role (workspace.Service.OnShare).
func (s *Service) Shared(ctx context.Context, tx pgx.Tx, e workspace.ShareEvent) error {
	return dbq.New(tx).CreateNotification(ctx, dbq.CreateNotificationParams{
		UserID: e.UserID, Kind: KindShare, ActorID: uuid.NullUUID{UUID: e.ActorID, Valid: true},
		Resource: e.Resource, ResourceID: e.ID, Role: pgtype.Int2{Int16: int16(e.Role), Valid: true},
	})
}

// Notification is the API shape of a notification.
type Notification struct {
	ID           uuid.UUID  `json:"id"`
	Kind         string     `json:"kind"`
	CreatedAt    time.Time  `json:"createdAt"`
	ReadAt       *time.Time `json:"readAt"`
	ActorID      *uuid.UUID `json:"actorId"`
	ActorName    string     `json:"actorName"`
	Resource     string     `json:"resource"`
	ResourceID   uuid.UUID  `json:"resourceId"`
	ResourceName string     `json:"resourceName"`
	ThreadID     *uuid.UUID `json:"threadId"`
	CommentID    *uuid.UUID `json:"commentId"`
	Role         *string    `json:"role"`
	Excerpt      string     `json:"excerpt"`
	Link         string     `json:"link"`
}

func ptr(id uuid.NullUUID) *uuid.UUID {
	if !id.Valid {
		return nil
	}
	v := id.UUID
	return &v
}

func toNotification(r dbq.ListNotificationsRow) Notification {
	n := Notification{
		ID: r.ID, Kind: r.Kind, CreatedAt: r.CreatedAt, ReadAt: r.ReadAt, ActorID: ptr(r.ActorID), ActorName: r.ActorName,
		Resource: r.Resource, ResourceID: r.ResourceID, ResourceName: r.ResourceName,
		ThreadID: ptr(r.ThreadID), CommentID: ptr(r.CommentID), Excerpt: r.Excerpt,
	}
	if r.Role.Valid {
		role := access.Role(r.Role.Int16).String()
		n.Role = &role
	}
	switch {
	case r.Resource == "files" && n.ThreadID != nil:
		n.Link = "/file/" + r.ResourceID.String() + "?comment=" + n.ThreadID.String()
	case r.Resource == "files":
		n.Link = "/file/" + r.ResourceID.String()
	case r.Resource == "projects":
		n.Link = "/project/" + r.ResourceID.String()
	default:
		n.Link = "/"
	}
	return n
}

// Describe is the one-line text of a notification, for email.
func Describe(n Notification) string {
	who := n.ActorName
	if who == "" {
		who = "Someone"
	}
	switch n.Kind {
	case KindMention:
		return fmt.Sprintf("%s mentioned you in %s", who, n.ResourceName)
	case KindReply:
		return fmt.Sprintf("%s replied in %s", who, n.ResourceName)
	default:
		what := map[string]string{"teams": "the team", "projects": "the project", "files": "the file"}[n.Resource]
		role := "access"
		if n.Role != nil {
			role = *n.Role
		}
		return fmt.Sprintf("%s made you %s of %s %s", who, article(role), what, n.ResourceName)
	}
}

func article(role string) string {
	if role != "" && strings.ContainsRune("aeiou", rune(role[0])) {
		return "an " + role
	}
	return "a " + role
}

// visible keeps the notifications about files the person can still see.
func (s *Service) visible(ctx context.Context, u dbq.User, rows []dbq.ListNotificationsRow) ([]Notification, error) {
	out := make([]Notification, 0, len(rows))
	roles := map[uuid.UUID]access.Role{}
	for _, r := range rows {
		if r.Resource == "files" {
			role, ok := roles[r.ResourceID]
			if !ok {
				var err error
				if role, err = workspace.FileRole(ctx, s.pool, u.ID, u.IsAdmin, r.ResourceID); err != nil {
					return nil, err
				}
				roles[r.ResourceID] = role
			}
			if role == access.None {
				continue
			}
		}
		out = append(out, toNotification(r))
	}
	return out, nil
}

func (s *Service) fail(w http.ResponseWriter, r *http.Request, what string, err error) {
	s.log.ErrorContext(r.Context(), "notify: "+what, "error", err)
	httpx.WriteInternal(w, r)
}

func (s *Service) list(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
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
	q := dbq.New(s.pool)
	rows, err := q.ListNotifications(r.Context(), dbq.ListNotificationsParams{UserID: p.User.ID, Limit: limit})
	if err != nil {
		s.fail(w, r, "list", err)
		return
	}
	items, err := s.visible(r.Context(), p.User, rows)
	if err != nil {
		s.fail(w, r, "list", err)
		return
	}
	unread, err := q.CountUnreadNotifications(r.Context(), p.User.ID)
	if err != nil {
		s.fail(w, r, "count", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"unread": unread, "items": items})
}

func (s *Service) markRead(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	var req struct {
		IDs []uuid.UUID `json:"ids"`
		All bool        `json:"all"`
	}
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	if len(req.IDs) > 200 {
		httpx.WriteInvalid(w, r, "ids", "at most 200")
		return
	}
	if !req.All && len(req.IDs) == 0 {
		httpx.WriteInvalid(w, r, "ids", "give ids, or all: true")
		return
	}
	q := dbq.New(s.pool)
	var err error
	if req.All {
		err = q.MarkAllNotificationsRead(r.Context(), p.User.ID)
	} else {
		err = q.MarkNotificationsRead(r.Context(), dbq.MarkNotificationsReadParams{UserID: p.User.ID, Ids: req.IDs})
	}
	if err != nil {
		s.fail(w, r, "mark read", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type settings struct {
	Email          bool `json:"email"`
	EmailAvailable bool `json:"emailAvailable"`
}

func (s *Service) getSettings(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	email, err := dbq.New(s.pool).GetNotificationSettings(r.Context(), p.User.ID)
	if err != nil {
		s.fail(w, r, "settings", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, settings{Email: email, EmailAvailable: s.Mailer != nil})
}

func (s *Service) putSettings(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	var req struct {
		Email *bool `json:"email"`
	}
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	if req.Email == nil {
		httpx.WriteInvalid(w, r, "email", "is required")
		return
	}
	if err := dbq.New(s.pool).SetNotificationSettings(r.Context(), dbq.SetNotificationSettingsParams{UserID: p.User.ID, Email: *req.Email}); err != nil {
		s.fail(w, r, "settings", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, settings{Email: *req.Email, EmailAvailable: s.Mailer != nil})
}

// Run emails unread notifications every interval until ctx ends. Without
// a Mailer it only marks notifications as handled, so turning email on
// later does not send a backlog.
func (s *Service) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := s.SendEmails(ctx); err != nil && ctx.Err() == nil {
			s.log.Warn("notify: sending email failed", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// SendEmails emails the notifications that are due, one message each.
func (s *Service) SendEmails(ctx context.Context) error {
	q := dbq.New(s.pool)
	delay := int32(EmailDelay / time.Second)
	if s.Mailer == nil {
		// Nothing to send with; mark everything due as handled.
		return q.MarkDueNotificationsHandled(ctx, delay)
	}
	if err := q.SkipNotificationEmails(ctx, delay); err != nil {
		return err
	}
	claimed, err := q.ClaimNotificationsToEmail(ctx, dbq.ClaimNotificationsToEmailParams{DelaySeconds: delay, Max: 100})
	if err != nil {
		return err
	}
	var firstErr error
	for _, c := range claimed {
		if err := s.email(ctx, q, c); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			// Try again on the next run, up to five times.
			_ = q.UnclaimNotificationEmail(ctx, c.ID)
		}
	}
	return firstErr
}

func (s *Service) email(ctx context.Context, q *dbq.Queries, c dbq.ClaimNotificationsToEmailRow) error {
	u, err := q.GetUser(ctx, c.UserID)
	if err != nil {
		return err
	}
	row, err := q.GetNotification(ctx, c.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // what it was about is gone
	}
	if err != nil {
		return err
	}
	items, err := s.visible(ctx, u, []dbq.ListNotificationsRow{dbq.ListNotificationsRow(row)})
	if err != nil || len(items) == 0 {
		return err
	}
	n := items[0]
	text := Describe(n)
	var b strings.Builder
	b.WriteString(text + ".\n")
	if n.Excerpt != "" {
		b.WriteString("\n> " + strings.ReplaceAll(n.Excerpt, "\n", "\n> ") + "\n")
	}
	b.WriteString("\nOpen it: " + s.baseURL + n.Link + "\n")
	b.WriteString("\n-- \nYou get this email because of your notifications in Fidma.\n")
	b.WriteString("Turn email off under Notifications in Fidma.\n")
	return s.Mailer.Send(ctx, c.Email, "[Fidma] "+text, b.String())
}
