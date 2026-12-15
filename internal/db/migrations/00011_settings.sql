-- +goose Up

-- Installation settings that admins change in the app (F-11). Each row is
-- one setting, named by its environment variable (FIDMA_SMTP_HOST). A
-- secret is kept only in sealed, encrypted with FIDMA_SECRET_KEY
-- (internal/secretbox); value is then empty. An environment variable that
-- is set wins over the row.
CREATE TABLE app_settings (
    key        text PRIMARY KEY CHECK (key ~ '^FIDMA_[A-Z0-9_]+$'),
    value      text NOT NULL DEFAULT '',
    sealed     bytea,
    updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE app_settings;
