-- Queries for team libraries (S-06).

-- name: PublishLibrary :one
INSERT INTO library_publications (file_id, description, content, components, styles, variables, published_by)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (file_id) DO UPDATE SET
    version = library_publications.version + 1,
    description = EXCLUDED.description,
    content = EXCLUDED.content,
    components = EXCLUDED.components,
    styles = EXCLUDED.styles,
    variables = EXCLUDED.variables,
    published_by = EXCLUDED.published_by,
    published_at = now()
RETURNING file_id;

-- name: UnpublishLibrary :execrows
DELETE FROM library_publications WHERE file_id = $1;

-- name: GetLibrarySummary :one
SELECT l.file_id, f.name, l.version, l.description, l.components, l.styles, l.variables, l.published_at,
       coalesce(u.name, '')::text AS published_by_name
FROM library_publications l
JOIN files f ON f.id = l.file_id
JOIN projects p ON p.id = f.project_id
LEFT JOIN users u ON u.id = l.published_by
WHERE l.file_id = $1 AND f.trashed_at IS NULL AND p.trashed_at IS NULL;

-- name: ListLibraries :many
-- Every published library in a file that is not in the trash; the caller
-- filters by role.
SELECT l.file_id, f.name, l.version, l.description, l.components, l.styles, l.variables, l.published_at,
       coalesce(u.name, '')::text AS published_by_name
FROM library_publications l
JOIN files f ON f.id = l.file_id
JOIN projects p ON p.id = f.project_id
LEFT JOIN users u ON u.id = l.published_by
WHERE f.trashed_at IS NULL AND p.trashed_at IS NULL
ORDER BY f.name, l.file_id;

-- name: GetLibraryContent :one
SELECT content FROM library_publications WHERE file_id = $1;
