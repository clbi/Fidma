# Fidma

Collaborative design tool in the browser, comparable to Figma. Single Go binary with an embedded React frontend, backed by Postgres; built the same way as ProWiki (`clbi/ProWiki`). See `docs/spec.md`, `docs/backlog.md` and `docs/adr/`.

## Layout and commands

- `cmd/fidma`: the binary (`serve`, `migrate`, `version`). `internal/`: Go packages (`buildinfo`, `config`, `server`, `web` for the embedded frontend, `db` with goose migrations and sqlc queries compiled into `db/dbq`, `testdb` for database tests). `web/`: Vite + React 19 + TypeScript + Tailwind; it builds into `internal/web/dist`.
- `web/src/doc/schema.ts` is the document contract: node types, defaults, fractional index helpers and tree derivation (ADR 0003).
- `make test`, `make lint` and `make build` run what CI runs. Database tests need `FIDMA_TEST_DATABASE_URL` (`make db` starts Postgres). After changing `internal/db/queries/` or migrations, run `make sqlc`; CI checks the generated code. In `web/`: `npm test`, `npm run lint` (oxlint), `npm run typecheck`.

## Working in parallel

Work is split into tracks and waves in `docs/backlog.md`. Pick a ticket whose `Depends` are merged, work on its own branch, and stay inside the folders of its track. Changes to a contract (repo layout, `web/src/doc/schema.ts`, the room protocol, the renderer API, the OpenAPI spec) go in their own pull request.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `clbi/Fidma`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` at the root and ADRs in `docs/adr/`. See `docs/agents/domain.md`.
