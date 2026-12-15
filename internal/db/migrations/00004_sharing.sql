-- +goose Up

-- Links that give whoever opens them, once signed in, view or comment
-- access to a file. Only a hash of the token is stored.
CREATE TABLE share_links (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id    uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    role       smallint NOT NULL CHECK (role IN (1, 2)),
    token_hash bytea NOT NULL UNIQUE,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
CREATE INDEX share_links_file_id_idx ON share_links (file_id);

-- +goose Down
DROP TABLE share_links;
