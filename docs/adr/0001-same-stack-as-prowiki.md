# 0001: Same stack as ProWiki

Status: accepted (2026-12-15)

## Context
Fidma is built by the same person and the same agents as ProWiki. ProWiki's
stack works well for this: one small container, Postgres only, fast CI, and
many solved problems (OIDC, audit log, real-time relay, MCP, backups).

## Decision
- Backend in Go 1.26, one binary, standard library `net/http` routing,
  `pgx`, `goose` migrations embedded, `sqlc`, `slog`.
- Frontend in React 19 + TypeScript + Vite + Tailwind, TanStack Query and
  Router, lucide icons, embedded with `go:embed`.
- Container: multi-stage build, static binary in distroless, non-root.
- PostgreSQL as the only runtime dependency; Supabase works.
- Code from ProWiki (auth, audit, collab relay, MCP, storage, backups) is
  copied and adapted, not shared as a module. The two products can then
  change at their own pace.

## Consequences
- Agents that know ProWiki can work in Fidma at once.
- Fixes in copied code must be ported by hand between the repos.
