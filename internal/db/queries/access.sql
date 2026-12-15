-- Members and share links (internal/workspace, F-08).

-- name: ListTeamMembers :many
SELECT m.role, u.id, u.email, u.name, u.avatar_url
FROM team_members m JOIN users u ON u.id = m.user_id
WHERE m.team_id = $1 AND u.disabled_at IS NULL;

-- name: ListProjectMembers :many
SELECT m.role, u.id, u.email, u.name, u.avatar_url
FROM project_members m JOIN users u ON u.id = m.user_id
WHERE m.project_id = $1 AND u.disabled_at IS NULL;

-- name: ListFileMembers :many
SELECT m.role, u.id, u.email, u.name, u.avatar_url
FROM file_members m JOIN users u ON u.id = m.user_id
WHERE m.file_id = $1 AND u.disabled_at IS NULL;

-- name: GetTeamMemberRole :one
SELECT role FROM team_members WHERE team_id = $1 AND user_id = $2;

-- name: GetProjectMemberRole :one
SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2;

-- name: GetFileMemberRole :one
SELECT role FROM file_members WHERE file_id = $1 AND user_id = $2;

-- name: CountTeamOwners :one
SELECT count(*) FROM team_members WHERE team_id = $1 AND role = 4;

-- name: DeleteTeamMember :execrows
DELETE FROM team_members WHERE team_id = $1 AND user_id = $2;

-- name: DeleteProjectMember :execrows
DELETE FROM project_members WHERE project_id = $1 AND user_id = $2;

-- name: DeleteFileMember :execrows
DELETE FROM file_members WHERE file_id = $1 AND user_id = $2;

-- name: GrantFileRole :exec
-- Gives a role on a file without lowering a higher one.
INSERT INTO file_members (file_id, user_id, role, created_by) VALUES (@file_id, @user_id, @role, @created_by)
ON CONFLICT (file_id, user_id) DO UPDATE SET role = GREATEST(file_members.role, EXCLUDED.role);

-- name: CreateShareLink :one
INSERT INTO share_links (file_id, role, token_hash, created_by, expires_at)
VALUES (@file_id, @role, @token_hash, @created_by, sqlc.narg(expires_at)::timestamptz)
RETURNING id, file_id, role, created_at, expires_at;

-- name: ListShareLinks :many
SELECT id, file_id, role, created_at, expires_at FROM share_links
WHERE file_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
ORDER BY created_at;

-- name: GetShareLink :one
SELECT id, file_id, role, created_at, revoked_at FROM share_links WHERE id = $1;

-- name: GetShareLinkByToken :one
SELECT id, file_id, role FROM share_links
WHERE token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now());

-- name: RevokeShareLink :exec
UPDATE share_links SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL;
