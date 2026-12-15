-- +goose Up

-- Share links stop working at expires_at; NULL never expires. Links made
-- before this column existed keep working.
ALTER TABLE share_links ADD COLUMN expires_at timestamptz;

-- +goose Down
ALTER TABLE share_links DROP COLUMN expires_at;
