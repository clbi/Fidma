-- Queries for the core tables. Run `make sqlc` after changing this folder or
-- the migrations; the generated Go code is in internal/db/dbq.

-- name: CreateUser :one
INSERT INTO users (email, name) VALUES ($1, $2)
RETURNING *;

-- name: GetUserByEmail :one
SELECT * FROM users WHERE lower(email) = lower(@email);

-- name: CreateTeam :one
INSERT INTO teams (name, created_by) VALUES ($1, $2)
RETURNING *;

-- name: CreateProject :one
INSERT INTO projects (team_id, name, created_by) VALUES ($1, $2, $3)
RETURNING *;

-- name: CreateFile :one
INSERT INTO files (project_id, name, schema_version, created_by) VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetFile :one
SELECT * FROM files WHERE id = $1;

-- name: AppendFileUpdate :one
-- Appends an update with the next sequence number for the file. Callers
-- serialize appends per file (the room does); the primary key rejects a
-- duplicate seq if two writers race.
INSERT INTO file_updates (file_id, seq, data, user_id)
SELECT @file_id, coalesce(max(seq), 0) + 1, @data, @user_id
FROM file_updates WHERE file_id = @file_id
RETURNING seq;

-- name: ListFileUpdatesAfter :many
SELECT seq, data FROM file_updates
WHERE file_id = $1 AND seq > $2
ORDER BY seq;

-- name: InsertFileSnapshot :one
INSERT INTO file_snapshots (file_id, up_to_seq, kind, name, data, created_by)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id;

-- name: LatestFileSnapshot :one
SELECT * FROM file_snapshots
WHERE file_id = $1 AND kind = 'compaction'
ORDER BY up_to_seq DESC
LIMIT 1;
