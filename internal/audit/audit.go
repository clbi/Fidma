// Package audit records who did what in the audit_log table: sign-ins,
// account changes, and changes to sharing and permissions.
package audit

import (
	"context"
	"encoding/json"
	"net"
	"net/http"

	"github.com/google/uuid"

	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
)

// Entry is one audit record.
type Entry struct {
	// Actor is the user who acted; uuid.Nil for the system.
	Actor      uuid.UUID
	Action     string // for example "auth.login" or "file.trash"
	TargetType string // for example "user", "team", "project", "file"
	TargetID   string
	Details    map[string]any
}

// Record writes e. r, when not nil, adds the client address and request ID.
func Record(ctx context.Context, db dbq.DBTX, r *http.Request, e Entry) error {
	details := []byte("{}")
	if len(e.Details) > 0 {
		var err error
		if details, err = json.Marshal(e.Details); err != nil {
			return err
		}
	}
	p := dbq.InsertAuditParams{
		Action:     e.Action,
		TargetType: e.TargetType,
		TargetID:   e.TargetID,
		Details:    details,
	}
	if e.Actor != uuid.Nil {
		p.ActorID = uuid.NullUUID{UUID: e.Actor, Valid: true}
	}
	if r != nil {
		p.Ip = ClientIP(r)
		p.RequestID = httpx.RequestID(r.Context())
	}
	return dbq.New(db).InsertAudit(ctx, p)
}

// ClientIP is the address of the connection the request came on. Behind a
// reverse proxy that is the proxy's address.
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
