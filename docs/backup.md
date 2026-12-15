# Backups

Fidma backs itself up: every table of its schema and the images and fonts
kept outside Postgres, compressed and encrypted with your passphrase
([ADR 0004](adr/0004-encrypted-backups.md)). No `pg_dump` is needed.

## Turning backups on

| Variable | Default | Meaning |
|---|---|---|
| `FIDMA_BACKUP_TARGET` | (off) | `folder` or `s3` |
| `FIDMA_BACKUP_DIR` | | Folder for the `folder` target, such as a mounted volume |
| `FIDMA_BACKUP_PASSPHRASE` | | At least 16 characters; needed to restore |
| `FIDMA_BACKUP_HOUR` | `2` | Hour of the daily backup, UTC |
| `FIDMA_BACKUP_KEEP` | `7` | Successful backups kept; older ones are deleted |

The `s3` target uses the bucket from `FIDMA_S3_*`, under `backups/`. Keep
the passphrase somewhere other than the server: without it a backup cannot
be read. Prefer a folder on other storage, or a bucket with versioning, so
that losing the asset bucket does not take the backups with it.

With several replicas, only one makes each backup. A backup that stops
making progress for ten minutes is marked failed. Failures are logged at
error level and written to the audit log.

## Making and listing backups

- Automatically every day at the configured hour (a missed hour is caught
  up within six hours).
- `fidma backup run` makes one now, in the foreground.
- Admins can start one with `POST /api/v1/admin/backups` and see recent
  ones with `GET /api/v1/admin/backups`.
- `fidma backup list` lists recent backups.

Each backup is a folder `backups/fidma-<date>-<time>-<id>/` holding
`part-00001.age`, `part-00002.age` and so on, and `index.json` with the
parts' checksums.

## Restoring

Stop Fidma, then run with the same `FIDMA_DATABASE_URL`, schema and asset
storage settings as the server:

```sh
# from the target, by name
fidma backup restore --name fidma-20261215-020000-a1b2c3
# from a copied folder, or one file with the parts joined in order
fidma backup restore --from ./fidma-20261215-020000-a1b2c3
```

The passphrase comes from `FIDMA_BACKUP_PASSPHRASE` or the first line of
standard input. The whole backup is read and checked before the database
is touched. A database that already has users is refused unless you pass
`--replace`, which overwrites everything in it. Assets go back into the
backend they came from; when that backend is not configured, or with
`--files-to-db`, they are kept in Postgres. Then newer migrations run and
Fidma can start as usual.

Without Fidma, a backup can be decrypted with the age tool:
`cat part-*.age | age -d | tar -tzv`.
