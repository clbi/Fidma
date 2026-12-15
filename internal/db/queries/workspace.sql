-- Teams, projects and files with the caller's role (internal/workspace).
-- role is the highest of the caller's team, project and file roles as a
-- rank (0 none, 1 viewer, 2 commenter, 3 editor, 4 owner); admins are
-- owners everywhere.

-- name: ListTeams :many
SELECT t.id, t.name, t.created_at, t.updated_at,
       COALESCE(GREATEST(tm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM teams t
LEFT JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = @user_id
WHERE tm.role IS NOT NULL OR @is_admin::bool
ORDER BY lower(t.name), t.id;

-- name: GetTeam :one
SELECT t.id, t.name, t.created_at, t.updated_at,
       COALESCE(GREATEST(tm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM teams t
LEFT JOIN team_members tm ON tm.team_id = t.id AND tm.user_id = @user_id
WHERE t.id = @id;

-- name: InsertTeam :one
INSERT INTO teams (name, created_by) VALUES (@name, @created_by)
RETURNING id, name, created_at, updated_at;

-- name: RenameTeam :exec
UPDATE teams SET name = @name, updated_at = now() WHERE id = @id;

-- name: CountTeamProjects :one
SELECT count(*) FROM projects WHERE team_id = $1;

-- name: DeleteTeam :exec
DELETE FROM teams WHERE id = $1;

-- name: SetTeamMember :exec
INSERT INTO team_members (team_id, user_id, role, created_by) VALUES (@team_id, @user_id, @role, @created_by)
ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role;

-- name: ListProjects :many
SELECT p.id, p.team_id, p.name, p.created_at, p.updated_at, p.trashed_at,
       COALESCE(GREATEST(tm.role, pm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM projects p
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
WHERE p.team_id = @team_id AND p.trashed_at IS NULL
  AND (tm.role IS NOT NULL OR pm.role IS NOT NULL OR @is_admin::bool)
ORDER BY lower(p.name), p.id;

-- name: GetProject :one
SELECT p.id, p.team_id, p.name, p.created_at, p.updated_at, p.trashed_at,
       COALESCE(GREATEST(tm.role, pm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM projects p
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
WHERE p.id = @id;

-- name: InsertProject :one
INSERT INTO projects (team_id, name, created_by) VALUES (@team_id, @name, @created_by)
RETURNING id;

-- name: UpdateProject :exec
UPDATE projects SET name = @name, team_id = @team_id, updated_at = now() WHERE id = @id;

-- name: SetProjectTrashed :exec
UPDATE projects SET trashed_at = sqlc.narg(trashed_at), updated_at = now() WHERE id = @id;

-- name: DeleteProject :exec
DELETE FROM projects WHERE id = $1;

-- name: ListFiles :many
SELECT f.id, f.project_id, p.team_id, f.name, f.schema_version, f.created_at, f.updated_at, f.edited_at, f.trashed_at,
       (f.thumbnail IS NOT NULL)::bool AS has_thumbnail,
       COALESCE(GREATEST(tm.role, pm.role, fm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM files f
JOIN projects p ON p.id = f.project_id
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
LEFT JOIN file_members fm ON fm.file_id = f.id AND fm.user_id = @user_id
WHERE f.project_id = @project_id AND f.trashed_at IS NULL
  AND (tm.role IS NOT NULL OR pm.role IS NOT NULL OR fm.role IS NOT NULL OR @is_admin::bool)
ORDER BY f.edited_at DESC, f.id;

-- name: ListRecentFiles :many
SELECT f.id, f.project_id, p.team_id, f.name, f.schema_version, f.created_at, f.updated_at, f.edited_at, f.trashed_at,
       (f.thumbnail IS NOT NULL)::bool AS has_thumbnail,
       COALESCE(GREATEST(tm.role, pm.role, fm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM files f
JOIN projects p ON p.id = f.project_id
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
LEFT JOIN file_members fm ON fm.file_id = f.id AND fm.user_id = @user_id
WHERE f.trashed_at IS NULL AND p.trashed_at IS NULL
  AND (tm.role IS NOT NULL OR pm.role IS NOT NULL OR fm.role IS NOT NULL OR @is_admin::bool)
ORDER BY f.edited_at DESC, f.id
LIMIT @max_rows;

-- name: GetFileWithRole :one
SELECT f.id, f.project_id, p.team_id, f.name, f.schema_version, f.created_at, f.updated_at, f.edited_at, f.trashed_at,
       (f.thumbnail IS NOT NULL)::bool AS has_thumbnail,
       (p.trashed_at IS NOT NULL)::bool AS project_trashed,
       COALESCE(GREATEST(tm.role, pm.role, fm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM files f
JOIN projects p ON p.id = f.project_id
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
LEFT JOIN file_members fm ON fm.file_id = f.id AND fm.user_id = @user_id
WHERE f.id = @id;

-- name: ListTrashedProjects :many
SELECT p.id, p.team_id, p.name, p.created_at, p.updated_at, p.trashed_at,
       COALESCE(GREATEST(tm.role, pm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM projects p
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
WHERE p.trashed_at IS NOT NULL
  AND COALESCE(GREATEST(tm.role, pm.role, CASE WHEN @is_admin::bool THEN 4 END), 0) >= 3
ORDER BY p.trashed_at DESC;

-- name: ListTrashedFiles :many
-- Files in the trash themselves; files of a trashed project come back with it.
SELECT f.id, f.project_id, p.team_id, f.name, f.schema_version, f.created_at, f.updated_at, f.edited_at, f.trashed_at,
       (f.thumbnail IS NOT NULL)::bool AS has_thumbnail,
       COALESCE(GREATEST(tm.role, pm.role, fm.role, CASE WHEN @is_admin::bool THEN 4 END), 0)::smallint AS role
FROM files f
JOIN projects p ON p.id = f.project_id
LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = @user_id
LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = @user_id
LEFT JOIN file_members fm ON fm.file_id = f.id AND fm.user_id = @user_id
WHERE f.trashed_at IS NOT NULL AND p.trashed_at IS NULL
  AND COALESCE(GREATEST(tm.role, pm.role, fm.role, CASE WHEN @is_admin::bool THEN 4 END), 0) >= 3
ORDER BY f.trashed_at DESC;

-- name: InsertFile :one
INSERT INTO files (project_id, name, schema_version, created_by) VALUES (@project_id, @name, @schema_version, @created_by)
RETURNING id;

-- name: UpdateFile :exec
UPDATE files SET name = @name, project_id = @project_id, updated_at = now() WHERE id = @id;

-- name: SetFileTrashed :exec
UPDATE files SET trashed_at = sqlc.narg(trashed_at), updated_at = now() WHERE id = @id;

-- name: DeleteFile :exec
DELETE FROM files WHERE id = $1;

-- name: CopyFileContent :exec
-- Copies the stored Yjs updates and snapshots of one file to another. The
-- server never reads them, but they apply to any document.
WITH u AS (
    INSERT INTO file_updates (file_id, seq, data, user_id, created_at)
    SELECT @to_file::uuid, fu.seq, fu.data, fu.user_id, fu.created_at FROM file_updates fu WHERE fu.file_id = @from_file::uuid
)
INSERT INTO file_snapshots (file_id, up_to_seq, kind, name, data, created_by, created_at)
SELECT @to_file::uuid, s.up_to_seq, s.kind, s.name, s.data, s.created_by, s.created_at FROM file_snapshots s
WHERE s.file_id = @from_file::uuid AND s.kind = 'compaction';

-- name: CopyFileThumbnail :exec
UPDATE files SET thumbnail = src.thumbnail, thumbnail_type = src.thumbnail_type
FROM files src WHERE src.id = @from_file AND files.id = @to_file;

-- name: GetFileThumbnail :one
SELECT thumbnail, thumbnail_type, updated_at FROM files WHERE id = $1 AND thumbnail IS NOT NULL;

-- name: SetFileThumbnail :exec
UPDATE files SET thumbnail = @thumbnail, thumbnail_type = @thumbnail_type, updated_at = now() WHERE id = @id;

-- name: SetProjectMember :exec
INSERT INTO project_members (project_id, user_id, role, created_by) VALUES (@project_id, @user_id, @role, @created_by)
ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role;

-- name: SetFileMember :exec
INSERT INTO file_members (file_id, user_id, role, created_by) VALUES (@file_id, @user_id, @role, @created_by)
ON CONFLICT (file_id, user_id) DO UPDATE SET role = EXCLUDED.role;
