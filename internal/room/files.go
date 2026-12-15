package room

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/db/dbq"
)

// FileExists reports whether a file is stored and not in the trash.
func FileExists(ctx context.Context, pool *pgxpool.Pool, fileID string) (bool, error) {
	id, err := uuid.Parse(fileID)
	if err != nil {
		return false, nil
	}
	f, err := dbq.New(pool).GetFile(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return f.TrashedAt == nil, nil
}
