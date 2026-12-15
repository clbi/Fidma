# 0003: Each file is a Yjs document; the server relays and stores it

Status: accepted (2026-12-15)

## Context
Several people edit the same file at the same time. Edits must merge
without conflicts or lost work, work offline for short periods, and support
per-user undo. ProWiki already relays Yjs updates for pages (`internal/collab`).

## Decision
- One Yjs document per file. Layout:
  - `nodes`: `Y.Map<nodeId, Y.Map>`; each node map holds `type`, `parentId`,
    `index` (fractional index string) and its properties.
  - `pages`: ordered list of page node ids.
  - `meta`: schema version and file settings.
- The tree is derived from `parentId` + `index`, not from nested Y types, so
  concurrent moves cannot duplicate or lose nodes. Cycles created by
  concurrent reparenting are repaired on read by a deterministic rule.
- The server does not parse the document. It orders updates, writes each to
  `file_updates` before it acknowledges it, replays the log to joiners, and
  asks a client for a merged snapshot when the log grows (as in ProWiki).
- Undo uses Yjs `UndoManager` limited to the local client's origin.
- The TypeScript schema in `web/src/doc/schema.ts` is the contract every
  track builds on. Changes to it need a schema version bump and a migration.

## Consequences
- Server code stays small and generic; all design logic is in the browser.
- Server-side features that need the content (MCP, thumbnails, search) load
  the Yjs document with a Go Yjs decoder or a small Node sidecar; decided
  in O-06.
- Rooms live in one server process at first; scaling out needs sticky
  routing per file.
