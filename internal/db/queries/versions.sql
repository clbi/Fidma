-- Queries for version history (D-07). Versions are rows of file_snapshots
-- with kind 'checkpoint' or 'named'; their data is a version bundle.

-- name: LastCheckpoint :one
SELECT up_to_seq, created_at FROM file_snapshots
WHERE file_id = $1 AND kind = 'checkpoint'
ORDER BY created_at DESC, id DESC
LIMIT 1;

-- name: HeadSeq :one
-- The newest seq of the file's log, from updates or the latest compaction.
SELECT greatest(
    (SELECT coalesce(max(seq), 0) FROM file_updates u WHERE u.file_id = $1),
    (SELECT coalesce(max(up_to_seq), 0) FROM file_snapshots s WHERE s.file_id = $1 AND s.kind = 'compaction')
)::bigint AS head;

-- name: PruneCheckpoints :exec
-- Keeps every checkpoint of the last day, the newest of each day for 30
-- days, and none older.
DELETE FROM file_snapshots s
WHERE s.file_id = $1 AND s.kind = 'checkpoint'
  AND (s.created_at < now() - interval '30 days'
       OR (s.created_at < now() - interval '1 day'
           AND EXISTS (SELECT 1 FROM file_snapshots t
                       WHERE t.file_id = s.file_id AND t.kind = 'checkpoint'
                         AND date_trunc('day', t.created_at) = date_trunc('day', s.created_at)
                         AND t.created_at > s.created_at)));

-- name: ListFileVersions :many
SELECT s.id, s.file_id, s.kind, s.name, s.up_to_seq, s.created_at, s.created_by,
       coalesce(u.name, '')::text AS created_by_name
FROM file_snapshots s
LEFT JOIN users u ON u.id = s.created_by
WHERE s.file_id = $1 AND s.kind IN ('checkpoint', 'named')
ORDER BY s.created_at DESC, s.id DESC
LIMIT $2;

-- name: GetFileVersion :one
SELECT s.id, s.file_id, s.kind, s.name, s.up_to_seq, s.created_at, s.created_by,
       coalesce(u.name, '')::text AS created_by_name
FROM file_snapshots s
LEFT JOIN users u ON u.id = s.created_by
WHERE s.id = $1 AND s.file_id = $2 AND s.kind IN ('checkpoint', 'named');

-- name: GetFileVersionData :one
SELECT data FROM file_snapshots
WHERE id = $1 AND file_id = $2 AND kind IN ('checkpoint', 'named');

-- name: NameFileVersion :exec
UPDATE file_snapshots SET name = $3, kind = 'named'
WHERE id = $1 AND file_id = $2 AND kind IN ('checkpoint', 'named');

-- name: DeleteNamedVersion :execrows
DELETE FROM file_snapshots WHERE id = $1 AND file_id = $2 AND kind = 'named';
