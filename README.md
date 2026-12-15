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
| `FIDMA_DEV_MODE` | `false` | Development helpers; never in production |

`/healthz` answers while the process runs; `/readyz` also checks the
database and fails while the server shuts down.

Deploying: [Fly.io demo](docs/deploy/fly.md), [Supabase Postgres](docs/deploy/supabase.md).

## Documentation

- [Specification](docs/spec.md)
- [Backlog and parallel work plan](docs/backlog.md)
- [Architecture decisions](docs/adr/README.md)
- [Glossary](CONTEXT.md)
