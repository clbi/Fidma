-- +goose Up

-- Roles on teams, projects and files. A role on a team applies to its
-- projects and files, and a role on a project to its files; the role a
-- person has on a file is the highest of the three (internal/access).
-- Roles are stored as ranks so GREATEST() combines them:
-- 1 viewer, 2 commenter, 3 editor, 4 owner.
CREATE TABLE team_members (
    team_id    uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role       smallint NOT NULL CHECK (role BETWEEN 1 AND 4),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user_id_idx ON team_members (user_id);

CREATE TABLE project_members (
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role       smallint NOT NULL CHECK (role BETWEEN 1 AND 4),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user_id_idx ON project_members (user_id);

CREATE TABLE file_members (
    file_id    uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role       smallint NOT NULL CHECK (role BETWEEN 1 AND 4),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (file_id, user_id)
);
CREATE INDEX file_members_user_id_idx ON file_members (user_id);

-- File thumbnails are small (at most 512 KB) and kept with the file.
ALTER TABLE files
    ADD COLUMN thumbnail      bytea,
    ADD COLUMN thumbnail_type text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE files DROP COLUMN thumbnail_type, DROP COLUMN thumbnail;
DROP TABLE file_members;
DROP TABLE project_members;
DROP TABLE team_members;
