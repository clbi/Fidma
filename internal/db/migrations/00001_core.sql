-- +goose Up

-- Fidma runs one organization per installation, so there is no tenant
-- table: every user, team and file belongs to this installation.

CREATE TABLE users (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email       text NOT NULL CHECK (email <> ''),
    name        text NOT NULL DEFAULT '',
    avatar_url  text NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    -- A disabled user keeps their history but cannot sign in.
    disabled_at timestamptz
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE teams (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL CHECK (name <> ''),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id    uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    name       text NOT NULL CHECK (name <> ''),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- Set while the project is in the trash; it can be restored until it is
    -- purged.
    trashed_at timestamptz
);
CREATE INDEX projects_team_id_idx ON projects (team_id);

CREATE TABLE files (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id     uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name           text NOT NULL CHECK (name <> ''),
    -- The document schema version (web/src/doc/schema.ts) the file was last
    -- written with; the client migrates older documents on load.
    schema_version integer NOT NULL DEFAULT 1,
    created_by     uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    -- When the document itself last changed, for "recent files".
    edited_at      timestamptz NOT NULL DEFAULT now(),
    trashed_at     timestamptz
);
CREATE INDEX files_project_id_idx ON files (project_id);
CREATE INDEX files_edited_at_idx ON files (edited_at DESC) WHERE trashed_at IS NULL;

-- Yjs updates for a file, in the order the server accepted them. The server
-- does not interpret them (ADR 0003). seq is per file and has no gaps.
CREATE TABLE file_updates (
    file_id    uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    seq        bigint NOT NULL CHECK (seq > 0),
    data       bytea NOT NULL,
    user_id    uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (file_id, seq)
);

-- Merged Yjs state of a file covering every update up to and including
-- up_to_seq. Compaction writes kind 'compaction'; version history keeps
-- 'checkpoint' and 'named' snapshots.
CREATE TABLE file_snapshots (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    file_id    uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    up_to_seq  bigint NOT NULL CHECK (up_to_seq >= 0),
    kind       text NOT NULL CHECK (kind IN ('compaction', 'checkpoint', 'named')),
    name       text NOT NULL DEFAULT '',
    data       bytea NOT NULL,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX file_snapshots_file_seq_idx ON file_snapshots (file_id, up_to_seq DESC);

-- +goose Down
DROP TABLE file_snapshots;
DROP TABLE file_updates;
DROP TABLE files;
DROP TABLE projects;
DROP TABLE teams;
DROP TABLE users;
