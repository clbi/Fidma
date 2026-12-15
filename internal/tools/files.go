package tools

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/docjs"
	"github.com/clbi/fidma/internal/room"
	"github.com/clbi/fidma/internal/workspace"
)

// Files reads and changes file content as the user in the context.
type Files struct {
	Pool *pgxpool.Pool
	Hub  *room.Hub
	Docs *docjs.Runtime
}

var errNotFound = &Error{Status: http.StatusNotFound, Code: "not_found"}

// check returns the user's id after checking they have at least need on the file.
func (f *Files) check(ctx context.Context, fileID string, need access.Role) (uuid.UUID, error) {
	p, ok := auth.PrincipalFrom(ctx)
	if !ok {
		return uuid.Nil, &Error{Status: http.StatusUnauthorized, Code: "unauthorized", Message: "not signed in"}
	}
	id, err := uuid.Parse(fileID)
	if err != nil {
		return uuid.Nil, errNotFound
	}
	role, err := workspace.FileRole(ctx, f.Pool, p.User.ID, p.User.IsAdmin, id)
	if err != nil {
		return uuid.Nil, err
	}
	if role == access.None {
		return uuid.Nil, errNotFound
	}
	if !role.Can(need) {
		return uuid.Nil, &Error{Status: http.StatusForbidden, Code: "forbidden", Message: "you need to be " + need.String() + " of this file to do this"}
	}
	return p.User.ID, nil
}

// docErr turns errors from the document code into tool errors.
func docErr(err error) error {
	switch {
	case errors.Is(err, docjs.ErrInvalid):
		return &ArgumentError{Msg: err.Error()}
	case errors.Is(err, docjs.ErrTimeout):
		return &Error{Status: http.StatusServiceUnavailable, Code: "timeout", Message: "the file took too long to load; try again"}
	case errors.Is(err, room.ErrSeeding):
		return &Error{Status: http.StatusConflict, Code: "conflict", Message: "the file is being created; try again in a moment"}
	case errors.Is(err, room.ErrLogFull):
		return &Error{Status: http.StatusConflict, Code: "conflict", Message: "the file's change log is full; open it in Fidma so it can be compacted"}
	}
	return err
}

// Read answers a read about a file the user can view.
func (f *Files) Read(ctx context.Context, fileID string, read docjs.Read) (json.RawMessage, error) {
	if _, err := f.check(ctx, fileID, access.Viewer); err != nil {
		return nil, err
	}
	log, err := f.Hub.Read(ctx, fileID)
	if err != nil {
		return nil, err
	}
	res, err := f.Docs.Run(ctx, fileID, log, docjs.Request{Read: &read})
	if err != nil {
		return nil, docErr(err)
	}
	return res.Result, nil
}

// Edit applies ops to a file the user can edit and stores the change as
// theirs; everyone in the file sees it live. read, if given, is answered
// after the edit.
func (f *Files) Edit(ctx context.Context, fileID string, ops []docjs.Op, read *docjs.Read) (docjs.Result, error) {
	userID, err := f.check(ctx, fileID, access.Editor)
	if err != nil {
		return docjs.Result{}, err
	}
	var res docjs.Result
	ran := false
	_, err = f.Hub.Edit(ctx, fileID, userID.String(), func(log room.Stored) ([]byte, error) {
		var err error
		res, err = f.Docs.Run(ctx, fileID, log, docjs.Request{Ops: ops, Read: read})
		ran = err == nil
		return res.Update, err
	})
	if err != nil {
		if ran {
			// The cached copy has a change that was not stored.
			f.Docs.Forget(fileID)
		}
		return docjs.Result{}, docErr(err)
	}
	return res, nil
}
