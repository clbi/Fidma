-- Queries for the room store (internal/room, D-04).

-- name: InsertFileUpdate :exec
-- The room assigns seq; the primary key rejects a seq that is taken.
INSERT INTO file_updates (file_id, seq, data, user_id) VALUES ($1, $2, $3, $4);

-- name: DeleteFileUpdatesUpTo :exec
DELETE FROM file_updates WHERE file_id = $1 AND seq <= @up_to_seq;

-- name: DeleteCompactionsBefore :exec
DELETE FROM file_snapshots
WHERE file_id = $1 AND kind = 'compaction' AND up_to_seq < @up_to_seq;

-- name: TouchFileEdited :exec
-- Marks the file as edited, at most once a minute so a busy room does not
-- rewrite the row on every update.
UPDATE files SET edited_at = now()
WHERE id = $1 AND edited_at < now() - interval '1 minute';
