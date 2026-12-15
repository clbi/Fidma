-- Images and fonts (internal/assets).

-- name: GetAsset :one
SELECT * FROM assets WHERE hash = $1;

-- name: UpsertAsset :one
-- Records an asset, or touches an existing one. Touching locks the row and
-- restarts its grace period, so cleanup cannot remove it during an upload.
-- Returns the backend that holds (or will hold) the content.
INSERT INTO assets (hash, kind, content_type, size, backend) VALUES (@hash, @kind, @content_type, @size, @backend)
ON CONFLICT (hash) DO UPDATE SET created_at = now()
RETURNING backend, (xmax = 0)::bool AS inserted;

-- name: PutAssetBlob :exec
INSERT INTO asset_blobs (hash, data) VALUES (@hash, @data) ON CONFLICT (hash) DO NOTHING;

-- name: GetAssetBlob :one
SELECT data FROM asset_blobs WHERE hash = $1;

-- name: DeleteAssetBlob :exec
DELETE FROM asset_blobs WHERE hash = $1;

-- name: LinkFileAsset :exec
INSERT INTO file_assets (file_id, hash, created_by) VALUES (@file_id, @hash, @created_by)
ON CONFLICT (file_id, hash) DO NOTHING;

-- name: FileHasAsset :one
SELECT EXISTS (SELECT 1 FROM file_assets WHERE file_id = @file_id AND hash = @hash);

-- name: CopyFileAssets :exec
INSERT INTO file_assets (file_id, hash, created_by)
SELECT @to_file::uuid, fa.hash, fa.created_by FROM file_assets fa WHERE fa.file_id = @from_file::uuid
ON CONFLICT (file_id, hash) DO NOTHING;

-- name: ListTeamFonts :many
SELECT f.hash, f.family, f.weight, f.style, a.content_type, a.size, f.created_at
FROM team_fonts f JOIN assets a ON a.hash = f.hash
WHERE f.team_id = $1
ORDER BY lower(f.family), f.weight, f.style;

-- name: AddTeamFont :exec
INSERT INTO team_fonts (team_id, hash, family, weight, style, created_by)
VALUES (@team_id, @hash, @family, @weight, @style, @created_by)
ON CONFLICT (team_id, hash) DO UPDATE SET family = EXCLUDED.family, weight = EXCLUDED.weight, style = EXCLUDED.style;

-- name: DeleteTeamFont :execrows
DELETE FROM team_fonts WHERE team_id = @team_id AND hash = @hash;

-- name: TeamHasFont :one
SELECT EXISTS (SELECT 1 FROM team_fonts WHERE team_id = @team_id AND hash = @hash);

-- name: ListUnusedAssets :many
-- Assets no file or team uses any more, older than the grace period so an
-- upload in progress is never taken.
SELECT a.hash, a.backend FROM assets a
WHERE a.created_at < @before
  AND NOT EXISTS (SELECT 1 FROM file_assets fa WHERE fa.hash = a.hash)
  AND NOT EXISTS (SELECT 1 FROM team_fonts tf WHERE tf.hash = a.hash)
LIMIT 500;

-- name: LockUnusedAsset :one
-- Locks an asset for removal if it is still unused and past its grace
-- period; an upload that touched it in the meantime wins.
SELECT a.hash, a.backend FROM assets a
WHERE a.hash = @hash AND a.created_at < @before
  AND NOT EXISTS (SELECT 1 FROM file_assets fa WHERE fa.hash = a.hash)
  AND NOT EXISTS (SELECT 1 FROM team_fonts tf WHERE tf.hash = a.hash)
FOR UPDATE;

-- name: DeleteAsset :exec
DELETE FROM assets a WHERE a.hash = @hash
  AND NOT EXISTS (SELECT 1 FROM file_assets fa WHERE fa.hash = a.hash)
  AND NOT EXISTS (SELECT 1 FROM team_fonts tf WHERE tf.hash = a.hash);
