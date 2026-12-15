-- +goose Up
-- OAuth 2.1 for MCP clients (O-06, ADR 0005). Fidma is its own
-- authorization server. Clients identify themselves with a client ID
-- metadata document (an HTTPS URL, cached here) or register dynamically.
CREATE TABLE oauth_clients (
    id            text        PRIMARY KEY,
    kind          text        NOT NULL CHECK (kind IN ('dynamic', 'metadata')),
    name          text        NOT NULL,
    client_uri    text        NOT NULL DEFAULT '',
    redirect_uris text[]      NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    fetched_at    timestamptz NOT NULL DEFAULT now()
);

-- Authorization codes live for a minute and are used once. Only a hash is stored.
CREATE TABLE oauth_codes (
    code_hash      bytea       PRIMARY KEY,
    client_id      text        NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
    user_id        uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    redirect_uri   text        NOT NULL,
    code_challenge text        NOT NULL,
    scope          text        NOT NULL,
    expires_at     timestamptz NOT NULL
);

-- A grant is one user's consent for one client. It holds the current
-- refresh token, which rotates on every use.
CREATE TABLE oauth_grants (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id          text        NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
    user_id            uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    scope              text        NOT NULL,
    refresh_hash       bytea       NOT NULL UNIQUE,
    refresh_expires_at timestamptz NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    last_used_at       timestamptz NOT NULL DEFAULT now(),
    revoked_at         timestamptz
);
CREATE INDEX oauth_grants_user_idx ON oauth_grants (user_id);

-- Access tokens live for an hour and only work on /mcp.
CREATE TABLE oauth_tokens (
    token_hash   bytea       PRIMARY KEY,
    grant_id     uuid        NOT NULL REFERENCES oauth_grants (id) ON DELETE CASCADE,
    expires_at   timestamptz NOT NULL,
    last_used_at timestamptz
);
CREATE INDEX oauth_tokens_grant_idx ON oauth_tokens (grant_id);

-- +goose Down
DROP TABLE oauth_tokens;
DROP TABLE oauth_grants;
DROP TABLE oauth_codes;
DROP TABLE oauth_clients;
