-- +goose Up

-- Notifications (K-03): someone mentioned a person, replied in a thread of
-- theirs, or gave them a role. A notification is emailed when it is still
-- unread a few minutes later and the person wants email.
CREATE TABLE notifications (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    kind           text NOT NULL CHECK (kind IN ('mention', 'reply', 'share')),
    actor_id       uuid REFERENCES users (id) ON DELETE SET NULL,
    resource       text NOT NULL CHECK (resource IN ('teams', 'projects', 'files')),
    resource_id    uuid NOT NULL,
    thread_id      uuid REFERENCES comment_threads (id) ON DELETE CASCADE,
    comment_id     uuid REFERENCES comments (id) ON DELETE CASCADE,
    role           smallint,
    created_at     timestamptz NOT NULL DEFAULT now(),
    read_at        timestamptz,
    emailed_at     timestamptz,
    email_attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_to_email_idx ON notifications (created_at)
    WHERE read_at IS NULL AND emailed_at IS NULL;

-- Per-person settings; no row means the defaults (email on).
CREATE TABLE notification_settings (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    email   boolean NOT NULL DEFAULT true
);

-- +goose Down
DROP TABLE notification_settings;
DROP TABLE notifications;
