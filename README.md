# Fidma

**Design together in the browser.** Fidma is a collaborative interface design
tool: an infinite canvas, vector tools, components and auto layout, live
multiplayer editing, comments, prototypes and developer handoff. It ships as a
single Go binary with a Postgres database, the same way as ProWiki. You run it
yourself and your designs stay yours.

Status: early development. The server skeleton, database and container are
in place; the editor comes next.

## Development

Needs Go 1.26, Node 22 and Docker (for Postgres).

```sh
make build   # frontend and bin/fidma
make test    # go test and vitest
make lint    # go vet, gofmt, oxlint and tsc
make db      # Postgres in docker compose
make run     # Go server on :8080 against that database
make dev     # Vite dev server with hot reload, proxying to make run
make sqlc    # regenerate internal/db/dbq after changing queries or migrations
```

Database tests run when `FIDMA_TEST_DATABASE_URL` is set, for example
`FIDMA_TEST_DATABASE_URL=postgres://fidma:fidma@localhost:5432/fidma?sslmode=disable make test-go`.
Each test gets its own schema.

## Running

```sh
docker compose --profile app up --build   # Postgres and Fidma on http://localhost:8080
```

The binary has three commands: `fidma serve` (default), `fidma migrate` and
`fidma version`. Configuration is read from the environment:

| Variable | Default | |
|---|---|---|
| `FIDMA_DATABASE_URL` | (required) | Postgres URL; `DATABASE_URL` is used when unset |
| `FIDMA_DATABASE_SCHEMA` | `fidma` | Schema that holds Fidma's tables |
| `FIDMA_MIGRATE_ON_START` | `true` | Apply migrations when the server starts |
| `FIDMA_HTTP_ADDR` | `:8080` | Listen address; `PORT` is used when unset |
| `FIDMA_BASE_URL` | `http://localhost:8080` | Public URL, for links and sign-in redirects |
| `FIDMA_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `FIDMA_LOG_FORMAT` | `json` | `json` or `text` |
| `FIDMA_SHUTDOWN_TIMEOUT` | `15s` | Time for requests in flight on SIGTERM |
| `FIDMA_DEV_MODE` | `false` | Development helpers (`POST /auth/dev-login`); never in production |
| `FIDMA_LOCAL_ACCOUNTS` | on without OIDC | Email and password accounts stored in Fidma |
| `FIDMA_BOOTSTRAP_ADMIN_EMAIL` | | Always an admin; with local accounts the server logs a link to set its password |
| `FIDMA_SECRET_KEY` | | Encrypts passwords and keys saved under Settings; without it only plain settings can be saved there |
| `FIDMA_SESSION_TTL` | `168h` | How long a session lasts without activity |
| `FIDMA_OIDC_PROVIDERS` | | Comma-separated provider ids, each configured as below |

Everything from sign-in (`FIDMA_LOCAL_ACCOUNTS`, `FIDMA_SESSION_TTL`, the
OIDC providers) down to the assistant below can instead be set by an admin
under **Settings** in the app. Those settings are saved in Postgres
(secrets encrypted with `FIDMA_SECRET_KEY`, which must stay the same) and
take effect at once. An environment variable that is set wins and locks its
setting in the app. The variables in the table above from the database URL
to the secret key stay environment-only, since the server needs them before
it can read the database or to let anyone sign in at all. If the saved
settings stop making a valid configuration (such as after the secret key
changed), the server logs why and starts with the environment alone.

Each OIDC provider `<ID>` is set with `FIDMA_OIDC_<ID>_TYPE` (`entra`,
`keycloak` or `generic`; defaults to the id), `_ISSUER` (or `_TENANT_ID` for
Entra), `_CLIENT_ID`, `_CLIENT_SECRET`, and optionally `_NAME`, `_SCOPES` and
`_TRUST_EMAIL`. Register `<FIDMA_BASE_URL>/auth/callback/<id>` as the
redirect URI. Example for Entra ID:

```sh
FIDMA_OIDC_PROVIDERS=entra
FIDMA_OIDC_ENTRA_TENANT_ID=<directory id>
FIDMA_OIDC_ENTRA_CLIENT_ID=<application id>
FIDMA_OIDC_ENTRA_CLIENT_SECRET=<secret>
```

A sign-in links to an existing user only by a verified email, and a user who
already signs in through one provider is never taken over by another.

Images and fonts are stored by their SHA-256 hash, in Postgres by default or
in an S3-compatible bucket (`FIDMA_ASSET_STORAGE=s3`, with
`FIDMA_S3_ENDPOINT`, `FIDMA_S3_REGION`, `FIDMA_S3_BUCKET`,
`FIDMA_S3_ACCESS_KEY_ID`, `FIDMA_S3_SECRET_ACCESS_KEY`, and optionally
`FIDMA_S3_PREFIX` and `FIDMA_S3_PATH_STYLE`). Uploads are limited by
`FIDMA_MAX_IMAGE_MB` (20) and `FIDMA_MAX_FONT_MB` (10). Assets no file or
team uses any more are removed after a day.

Backups: set `FIDMA_BACKUP_TARGET` (`folder` with `FIDMA_BACKUP_DIR`, or
`s3` for the asset bucket) and `FIDMA_BACKUP_PASSPHRASE` for an encrypted
backup every day at `FIDMA_BACKUP_HOUR` (UTC, default 2), keeping
`FIDMA_BACKUP_KEEP` (7). `fidma backup run|list|restore` works from the
command line; see [Backups](docs/backup.md).

Email notifications (mentions, replies, shares) need an SMTP server:
`FIDMA_SMTP_HOST`, `FIDMA_SMTP_FROM` (such as `Fidma <fidma@example.com>`),
`FIDMA_SMTP_PORT` (587), `FIDMA_SMTP_TLS` (`starttls`, `tls` or `none`) and,
if the server wants them, `FIDMA_SMTP_USERNAME` and `FIDMA_SMTP_PASSWORD`.
Without `FIDMA_SMTP_HOST` notifications are shown in the app only.

AI assistants such as Claude, ChatGPT, VS Code and Cursor can read and
change files through the MCP server at `<FIDMA_BASE_URL>/mcp`: add it as a
connector and approve it in Fidma (OAuth). People see their connected apps
under Connected apps. `FIDMA_MCP_ENABLED=false` turns it off,
`FIDMA_MCP_WRITE=false` makes it read-only, and `FIDMA_MCP_CLIENTS` adds
other client apps (comma-separated redirect URI patterns, `*` for a port or
a path segment). See ADR 0005.

The in-app assistant (the AI tab in the editor) needs a model:
`FIDMA_AI_PROVIDER` (`anthropic` for the Claude API, or `openai` for OpenAI
and OpenAI-compatible servers such as Ollama, vLLM or LiteLLM),
`FIDMA_AI_MODEL` (for Claude, `claude-opus-5-5`), `FIDMA_AI_API_KEY`, and
`FIDMA_AI_BASE_URL` for a gateway or compatible server. It acts as the
signed-in user, and every change and comment it wants to make waits for the
user to approve it. Viewers get a read-only assistant.

`/healthz` answers while the process runs; `/readyz` also checks the
database and fails while the server shuts down.

Deploying: [Fly.io demo](docs/deploy/fly.md), [Supabase Postgres](docs/deploy/supabase.md).

## Documentation

- [Specification](docs/spec.md)
- [Backlog and parallel work plan](docs/backlog.md)
- [Architecture decisions](docs/adr/README.md)
- [Glossary](CONTEXT.md)
- [Permissions](docs/permissions.md)
- [Backups](docs/backup.md)
