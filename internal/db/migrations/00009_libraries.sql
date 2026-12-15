-- +goose Up

-- Team libraries (S-06): what a file published, as the client sent it (the
-- nodes, styles and variables of a LibrarySnapshot, web/src/doc/schema.ts).
-- version increases with every publish; files that enable the library keep
-- a copy in their document and compare versions to offer updates.
CREATE TABLE library_publications (
    file_id         uuid PRIMARY KEY REFERENCES files (id) ON DELETE CASCADE,
    version         bigint NOT NULL DEFAULT 1,
    description     text NOT NULL DEFAULT '',
    content         jsonb NOT NULL,
    components      integer NOT NULL DEFAULT 0,
    styles          integer NOT NULL DEFAULT 0,
    variables       integer NOT NULL DEFAULT 0,
    published_by    uuid REFERENCES users (id) ON DELETE SET NULL,
    published_at    timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE library_publications;
