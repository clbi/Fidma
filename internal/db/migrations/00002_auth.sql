-- +goose Up

-- Admins manage users and settings of the installation. A user without a
-- password signs in through an identity provider only.
ALTER TABLE users
    ADD COLUMN is_admin      boolean NOT NULL DEFAULT false,
    ADD COLUMN password_hash text;

-- Identities at OIDC providers, linked to users. A user can have at most
-- one identity per provider.
CREATE TABLE user_identities (
    provider   text NOT NULL,
    subject    text NOT NULL,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, subject),
    UNIQUE (user_id, provider)
);

-- Browser sessions. Only a hash of the cookie value is stored.
CREATE TABLE sessions (
    token_hash   bytea PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL,
    user_agent   text NOT NULL DEFAULT '',
    ip           text NOT NULL DEFAULT ''
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- One-time links to set a password (invitations, bootstrap admin, resets).
CREATE TABLE password_tokens (
    token_hash bytea PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose    text NOT NULL CHECK (purpose IN ('invite', 'reset')),
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX password_tokens_user_id_idx ON password_tokens (user_id);

-- State of OIDC sign-ins in progress (authorization code flow with PKCE).
CREATE TABLE oidc_states (
    state       text PRIMARY KEY,
    provider    text NOT NULL,
    nonce       text NOT NULL,
    verifier    text NOT NULL,
    redirect_to text NOT NULL DEFAULT '/',
    expires_at  timestamptz NOT NULL
);

-- Failed password sign-ins, for rate limiting by email and by address.
CREATE TABLE login_failures (
    key text NOT NULL,
    at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_failures_key_at_idx ON login_failures (key, at);

-- Who did what: sign-ins, account changes, sharing and permission changes.
CREATE TABLE audit_log (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at          timestamptz NOT NULL DEFAULT now(),
    actor_id    uuid REFERENCES users (id) ON DELETE SET NULL,
    action      text NOT NULL,
    target_type text NOT NULL DEFAULT '',
    target_id   text NOT NULL DEFAULT '',
    details     jsonb NOT NULL DEFAULT '{}',
    ip          text NOT NULL DEFAULT '',
    request_id  text NOT NULL DEFAULT ''
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id, at DESC);

-- +goose Down
DROP TABLE audit_log;
DROP TABLE login_failures;
DROP TABLE oidc_states;
DROP TABLE password_tokens;
DROP TABLE sessions;
DROP TABLE user_identities;
ALTER TABLE users DROP COLUMN password_hash, DROP COLUMN is_admin;
