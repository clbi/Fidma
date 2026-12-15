-- Queries for notifications (K-03).

-- name: CreateNotification :exec
INSERT INTO notifications (user_id, kind, actor_id, resource, resource_id, thread_id, comment_id, role)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8);

-- name: ThreadParticipants :many
-- Who started a thread or wrote in it.
SELECT created_by AS user_id FROM comment_threads t WHERE t.id = $1 AND created_by IS NOT NULL
UNION
SELECT author_id FROM comments c WHERE c.thread_id = $1 AND author_id IS NOT NULL;

-- name: ListNotifications :many
SELECT n.id, n.kind, n.actor_id, coalesce(a.name, '')::text AS actor_name, n.resource, n.resource_id,
       coalesce(f.name, p.name, t.name, '')::text AS resource_name,
       n.thread_id, n.comment_id, n.role, coalesce(left(c.body, 200), '')::text AS excerpt,
       n.created_at, n.read_at
FROM notifications n
LEFT JOIN users a ON a.id = n.actor_id
LEFT JOIN files f ON n.resource = 'files' AND f.id = n.resource_id
LEFT JOIN projects p ON n.resource = 'projects' AND p.id = n.resource_id
LEFT JOIN teams t ON n.resource = 'teams' AND t.id = n.resource_id
LEFT JOIN comments c ON c.id = n.comment_id
WHERE n.user_id = $1
  AND coalesce(f.id, p.id, t.id) IS NOT NULL
ORDER BY n.created_at DESC, n.id DESC
LIMIT $2;

-- name: GetNotification :one
SELECT n.id, n.kind, n.actor_id, coalesce(a.name, '')::text AS actor_name, n.resource, n.resource_id,
       coalesce(f.name, p.name, t.name, '')::text AS resource_name,
       n.thread_id, n.comment_id, n.role, coalesce(left(c.body, 200), '')::text AS excerpt,
       n.created_at, n.read_at
FROM notifications n
LEFT JOIN users a ON a.id = n.actor_id
LEFT JOIN files f ON n.resource = 'files' AND f.id = n.resource_id
LEFT JOIN projects p ON n.resource = 'projects' AND p.id = n.resource_id
LEFT JOIN teams t ON n.resource = 'teams' AND t.id = n.resource_id
LEFT JOIN comments c ON c.id = n.comment_id
WHERE n.id = $1
  AND coalesce(f.id, p.id, t.id) IS NOT NULL;

-- name: CountUnreadNotifications :one
SELECT count(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL;

-- name: MarkNotificationsRead :exec
UPDATE notifications SET read_at = now()
WHERE user_id = $1 AND read_at IS NULL AND id = ANY(sqlc.arg(ids)::uuid[]);

-- name: MarkAllNotificationsRead :exec
UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL;

-- name: GetNotificationSettings :one
SELECT coalesce((SELECT email FROM notification_settings WHERE user_id = $1), true)::boolean AS email;

-- name: SetNotificationSettings :exec
INSERT INTO notification_settings (user_id, email) VALUES ($1, $2)
ON CONFLICT (user_id) DO UPDATE SET email = excluded.email;

-- name: ClaimNotificationsToEmail :many
-- Claims unread notifications older than the delay for people who want
-- email, so concurrent senders do not send one twice.
UPDATE notifications n SET emailed_at = now(), email_attempts = n.email_attempts + 1
FROM users u
WHERE n.id IN (
    SELECT n2.id FROM notifications n2
    WHERE n2.read_at IS NULL AND n2.emailed_at IS NULL AND n2.email_attempts < 5
      AND n2.created_at < now() - make_interval(secs => sqlc.arg(delay_seconds)::int)
    ORDER BY n2.created_at
    LIMIT sqlc.arg(max)
    FOR UPDATE SKIP LOCKED)
  AND u.id = n.user_id AND u.disabled_at IS NULL AND u.email <> ''
  AND coalesce((SELECT s.email FROM notification_settings s WHERE s.user_id = u.id), true)
RETURNING n.id, n.user_id, u.email;

-- name: SkipNotificationEmails :exec
-- Notifications nobody will email: read, or the person wants no email.
UPDATE notifications n SET emailed_at = now()
WHERE n.read_at IS NULL AND n.emailed_at IS NULL
  AND n.created_at < now() - make_interval(secs => sqlc.arg(delay_seconds)::int)
  AND (EXISTS (SELECT 1 FROM notification_settings s WHERE s.user_id = n.user_id AND NOT s.email)
       OR EXISTS (SELECT 1 FROM users u WHERE u.id = n.user_id AND (u.disabled_at IS NOT NULL OR u.email = '')));

-- name: UnclaimNotificationEmail :exec
UPDATE notifications SET emailed_at = NULL WHERE id = $1;

-- name: MarkDueNotificationsHandled :exec
-- Without email, due notifications are marked handled, so turning email on
-- later does not send a backlog.
UPDATE notifications SET emailed_at = now()
WHERE read_at IS NULL AND emailed_at IS NULL
  AND created_at < now() - make_interval(secs => sqlc.arg(delay_seconds)::int);
