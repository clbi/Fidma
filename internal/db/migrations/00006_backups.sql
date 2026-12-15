-- +goose Up

-- Backups made by the server (ADR 0004). One runs at a time; a running
-- backup touches updated_at while it makes progress, so one that stopped
-- (the server died) can be failed later.
CREATE TABLE backup_runs (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text NOT NULL UNIQUE,
    trigger     text NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
    state       text NOT NULL CHECK (state IN ('running', 'succeeded', 'failed')),
    target      text NOT NULL,
    started_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    started_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    parts       integer NOT NULL DEFAULT 0,
    size        bigint NOT NULL DEFAULT 0,
    tables      integer NOT NULL DEFAULT 0,
    rows        bigint NOT NULL DEFAULT 0,
    files       integer NOT NULL DEFAULT 0,
    missing     integer NOT NULL DEFAULT 0,
    error       text,
    -- deleted_at is when retention removed the backup's files.
    deleted_at  timestamptz
);
CREATE INDEX backup_runs_started_idx ON backup_runs (started_at DESC);

-- +goose Down
DROP TABLE backup_runs;
