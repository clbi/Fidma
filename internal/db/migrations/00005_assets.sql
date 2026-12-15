-- +goose Up

-- Images and fonts, stored once per content: the key is the SHA-256 of the
-- bytes. backend says where the bytes are (db or s3); every backend that
-- holds assets must stay configured.
CREATE TABLE assets (
    hash         text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
    kind         text NOT NULL CHECK (kind IN ('image', 'font')),
    content_type text NOT NULL,
    size         bigint NOT NULL CHECK (size > 0),
    backend      text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

-- Content of assets kept in Postgres (the db backend).
CREATE TABLE asset_blobs (
    hash text PRIMARY KEY REFERENCES assets (hash) ON DELETE CASCADE,
    data bytea NOT NULL
);

-- Images used in a file. Whoever can view the file can read them.
CREATE TABLE file_assets (
    file_id    uuid NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    hash       text NOT NULL REFERENCES assets (hash),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (file_id, hash)
);
CREATE INDEX file_assets_hash_idx ON file_assets (hash);

-- Fonts uploaded to a team, available in all of its files.
CREATE TABLE team_fonts (
    team_id    uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    hash       text NOT NULL REFERENCES assets (hash),
    family     text NOT NULL CHECK (family <> ''),
    weight     integer NOT NULL DEFAULT 400 CHECK (weight BETWEEN 1 AND 1000),
    style      text NOT NULL DEFAULT 'normal' CHECK (style IN ('normal', 'italic')),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (team_id, hash)
);
CREATE INDEX team_fonts_hash_idx ON team_fonts (hash);

-- +goose Down
DROP TABLE team_fonts;
DROP TABLE file_assets;
DROP TABLE asset_blobs;
DROP TABLE assets;
