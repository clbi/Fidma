-- Queries for comments (K-02).

-- name: LockFileForComments :exec
-- Serialises thread numbering per file.
SELECT 1 FROM files WHERE id = $1 FOR UPDATE;

-- name: CreateCommentThread :one
INSERT INTO comment_threads (file_id, number, page_id, x, y, node_id, offset_x, offset_y, created_by)
VALUES ($1, (SELECT coalesce(max(number), 0) + 1 FROM comment_threads t WHERE t.file_id = $1),
        $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: GetCommentThread :one
SELECT * FROM comment_threads WHERE id = $1 AND file_id = $2;

-- name: ListCommentThreads :many
SELECT * FROM comment_threads
WHERE file_id = $1
  AND (sqlc.arg(which)::text = 'all'
       OR (sqlc.arg(which) = 'open' AND resolved_at IS NULL)
       OR (sqlc.arg(which) = 'resolved' AND resolved_at IS NOT NULL))
ORDER BY created_at DESC, number DESC;

-- name: ListCommentsOfThreads :many
SELECT c.id, c.thread_id, c.author_id, coalesce(u.name, '')::text AS author_name,
       c.body, c.created_at, c.edited_at
FROM comments c
LEFT JOIN users u ON u.id = c.author_id
WHERE c.thread_id = ANY(sqlc.arg(thread_ids)::uuid[])
ORDER BY c.created_at, c.id;

-- name: ListMentionsOfComments :many
SELECT m.comment_id, m.user_id, coalesce(u.name, '')::text AS name
FROM comment_mentions m
JOIN users u ON u.id = m.user_id
WHERE m.comment_id = ANY(sqlc.arg(comment_ids)::uuid[])
ORDER BY u.name;

-- name: SetCommentThreadResolved :exec
UPDATE comment_threads
SET resolved_at = CASE WHEN sqlc.arg(resolved)::boolean THEN coalesce(resolved_at, now()) END,
    resolved_by = CASE WHEN sqlc.arg(resolved)::boolean THEN coalesce(resolved_by, sqlc.narg(by)) END
WHERE id = $1;

-- name: MoveCommentThread :exec
UPDATE comment_threads
SET page_id = $2, x = $3, y = $4, node_id = $5, offset_x = $6, offset_y = $7
WHERE id = $1;

-- name: DeleteCommentThread :exec
DELETE FROM comment_threads WHERE id = $1;

-- name: CreateComment :one
INSERT INTO comments (thread_id, author_id, body) VALUES ($1, $2, $3)
RETURNING *;

-- name: GetComment :one
SELECT c.* FROM comments c WHERE c.id = $1 AND c.thread_id = $2;

-- name: FirstCommentOfThread :one
SELECT id FROM comments WHERE thread_id = $1 ORDER BY created_at, id LIMIT 1;

-- name: EditComment :exec
UPDATE comments SET body = $2, edited_at = now() WHERE id = $1;

-- name: DeleteComment :exec
DELETE FROM comments WHERE id = $1;

-- name: ClearCommentMentions :exec
DELETE FROM comment_mentions WHERE comment_id = $1;

-- name: AddCommentMention :exec
INSERT INTO comment_mentions (comment_id, user_id) VALUES ($1, $2)
ON CONFLICT DO NOTHING;
