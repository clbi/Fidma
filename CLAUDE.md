# Fidma

Collaborative design tool in the browser, comparable to Figma. Single Go binary with an embedded React frontend, backed by Postgres; built the same way as ProWiki (`clbi/ProWiki`). See `docs/spec.md`, `docs/backlog.md` and `docs/adr/`.

## Layout and commands

- `cmd/fidma`: the binary (`serve`, `migrate`, `backup`, `version`). `internal/`: Go packages (`buildinfo`, `config`, `server`, `web` for the embedded frontend, `db` with goose migrations and sqlc queries compiled into `db/dbq`, `testdb` for database tests). `web/`: Vite + React 19 + TypeScript + Tailwind; it builds into `internal/web/dist`.
- `internal/apispec/openapi.yaml` is the REST contract for `/api/v1`. Handlers register through `Server.HandleAPI` and write errors with `internal/httpx`. After changing the spec run `npm run gen:api` in `web/` (it writes `web/src/api/schema.gen.ts`); call the API through `web/src/api/client.ts`. Operations marked `x-fidma-planned` are agreed but not served; remove the marker when implementing one (a test enforces both directions).
- `web/src/doc/schema.ts` is the document contract: node types, defaults, fractional index helpers and tree derivation (ADR 0003).
- The server runs the document code too (ADR 0005): `web/src/server/docjs.ts` with everything it imports from `web/src/doc/` is bundled into `internal/docjs/docjs.js`, which is committed. After changing those files (or on a merge conflict in the bundle) run `npm run build:docjs` in `web/`; CI checks the bundle is current.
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
