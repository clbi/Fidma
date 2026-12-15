-- +goose Up

-- Comment threads (K-02): pinned to a point on a page, or to a node with an
-- offset from its top left corner. number counts the file's threads from 1
-- and is shown on the pin.
CREATE TABLE comment_threads (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id     uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    number      integer NOT NULL,
    page_id     text NOT NULL,
    x           double precision NOT NULL,
    y           double precision NOT NULL,
    node_id     text,
    offset_x    double precision NOT NULL DEFAULT 0,
    offset_y    double precision NOT NULL DEFAULT 0,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz,
    resolved_by uuid REFERENCES users (id) ON DELETE SET NULL,
    UNIQUE (file_id, number)
);

-- The comments of a thread, oldest first; the first started it.
CREATE TABLE comments (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_id  uuid NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
    author_id  uuid REFERENCES users (id) ON DELETE SET NULL,
    body       text NOT NULL CHECK (body <> ''),
    created_at timestamptz NOT NULL DEFAULT now(),
    edited_at  timestamptz
);
CREATE INDEX comments_thread_idx ON comments (thread_id, created_at);

-- People mentioned in a comment.
CREATE TABLE comment_mentions (
    comment_id uuid NOT NULL REFERENCES comments (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX comment_mentions_user_idx ON comment_mentions (user_id);

-- +goose Down
DROP TABLE comment_mentions;
DROP TABLE comments;
DROP TABLE comment_threads;
