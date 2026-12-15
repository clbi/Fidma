# Fly.io demo

The demo runs the same container image as every other install (see the
`Dockerfile`): one Fly machine that stops when idle, and Postgres outside the
machine. `fly.toml` describes the app; `.github/workflows/deploy-fly.yml`
deploys `main` after every merge.

## One-time setup

1. Create the app (pick another name if `fidma-demo` is taken, and change
   `app` and `FIDMA_BASE_URL` in `fly.toml` and the URL in the workflow):

   ```sh
   fly apps create fidma-demo
   ```

2. Give it a database. Any Postgres 15 or newer works; two easy choices:

   - **Supabase**: see [supabase.md](supabase.md) for the connection string.
   - **Fly Managed Postgres**: `fly mpg create`, then attach it to the app.
     Attaching sets `DATABASE_URL`, which Fidma reads when
     `FIDMA_DATABASE_URL` is not set.

   Otherwise set the URL yourself:

   ```sh
   fly secrets set -a fidma-demo FIDMA_DATABASE_URL='postgres://...'
   ```

3. Let GitHub deploy: create a deploy token and store it as the repository
   secret `FLY_API_TOKEN` (in the `demo` environment or the repository):

   ```sh
   fly tokens create deploy -a fidma-demo
   ```

The next push to `main` deploys; you can also run the workflow by hand
(Actions, "Deploy demo to Fly.io", Run workflow). Until the secret exists the
workflow is skipped and CI stays green.

## How it runs

- Migrations run when the server starts (`FIDMA_MIGRATE_ON_START`, on by
  default), under an advisory lock so two machines never migrate at once.
- Fly checks `/readyz`, which pings the database. On `SIGTERM` the server
  fails `/readyz` first, then finishes requests in flight within
  `FIDMA_SHUTDOWN_TIMEOUT` (15 s; Fly waits `kill_timeout`, 20 s).
- The machine stops when idle and starts on the next request, so the first
  request after a pause takes a few seconds.
