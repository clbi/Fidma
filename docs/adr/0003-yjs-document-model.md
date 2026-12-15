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
- The server does not parse the document on the relay path (ADR 0005
  lets it read and edit files for MCP and the assistant). It orders updates, writes each to
  `file_updates` before it acknowledges it, replays the log to joiners, and
  asks a client for a merged snapshot when the log grows (as in ProWiki).
- Undo uses Yjs `UndoManager` limited to the local client's origin.
- The TypeScript schema in `web/src/doc/schema.ts` is the contract every
  track builds on. Changes to it need a schema version bump and a migration.

## Layout in detail (D-01)

The types and helpers are in `web/src/doc/schema.ts`; this section is the
summary.

| Shared type | Yjs type | Content |
|---|---|---|
| `meta` | `Y.Map` | `schemaVersion` (number, currently 1) and file settings |
| `pages` | `Y.Array<string>` | Page node ids in display order |
| `nodes` | `Y.Map<Y.Map>` | One map per node, keyed by node id |

- A node map holds `id`, `type`, `parentId` (null only for pages), `index`
  and the fields of its type. Values are plain JSON. Compound values (fills,
  strokes, effects, vector networks, text runs, instance overrides) are
  replaced whole, so concurrent edits of one field are last writer wins.
- Missing fields read as the defaults of the node type (`NODE_DEFAULTS`), so
  an optional field can be added without a version bump.
- Siblings are ordered by `index` (fractional index, base 62, from the
  `fractional-indexing` package), then by node id when two indexes are
  equal after concurrent inserts.
- Node ids are 16 random characters from `[0-9a-zA-Z]`.
- An instance has no child nodes; its content comes from the main
  component and its `overrides`. Readers derive that content as nodes whose
  ids join the instance id and the path of main component node ids with `;`
  (`I;a;b`); they are never stored, and the override key of `I;a;b` is
  `a;b`. `buildTree` accepts such derived nodes, and only those, under an
  instance.
- Design systems (S-01 to S-06) add four record maps next to `nodes`:
  `styles`, `variables`, `variableCollections` and `libraries` (snapshots of
  enabled libraries). Each value is one JSON record with an `id`, replaced
  whole. Node fields that point at them (`fillStyleId`, `boundVariables`,
  `explicitVariableModes`, ...) and the fields for constraints, auto layout
  and component properties are optional with defaults, so schema version 1
  still holds.
- `buildTree` derives the tree. Its repair rules, the same on every client:
  pages come from `pages`, then unlisted page nodes by id; a node whose
  parent is missing, is itself or cannot have children is an orphan; a
  cycle is broken at its member with the smallest id; orphans go on the
  first page at their stored index. Repairs are not written back by the
  reader.

## Binding in detail (D-02)

`web/src/doc/file.ts` has `FileDoc`, the only code that touches the shared
types; `web/src/doc/local.ts` keeps a copy in IndexedDB (`y-indexeddb`,
database `fidma-file-<fileId>`) so an open file reloads offline.

- `FileDoc.create` makes a new file (schema version and one page). It runs
  once, when the file is created; a client opening an existing file starts
  from an empty doc and fills it from storage and the room.
- Reads return plain node objects with defaults filled in, cached until the
  node changes. The tree from `buildTree` is cached until a node is added,
  removed or moved, or the page list changes.
- Writes (`addNode`, `addPage`, `update`, `move`, `movePage`, `remove`) carry
  `FileDoc.localOrigin`, which the undo manager (D-05) tracks. `remove`
  deletes the subtree; the last page cannot be deleted.
- `onChange` fires once per transaction with the node ids that changed or
  were removed, the fields written per node (`*` for a whole node), whether
  the structure changed, and whether the change was local.
- `repairTree` writes the repairs `buildTree` made as ordinary edits.
- Records are read and written with `records`, `record`, `putRecord` and
  `removeRecord`; change events list their ids per map.
- Layers (`addLayer`) add what is derived to what readers see: a layer can
  change a node as it is read, add nodes that are not stored (instance
  content), redirect a write (an edit inside an instance becomes an
  override), add writes at the end of each local transaction (layout, in
  the same undo step), and add derived ids to change events. `storedNode`
  and `updateStored` bypass layers.
- A doc with a newer `schemaVersion` than the client is refused with
  `FileVersionError`.

## Consequences
- Server code stays small and generic; all design logic is in the browser.
- Server-side features that need the content (MCP, thumbnails, search) load
  the Yjs document with a Go Yjs decoder or a small Node sidecar; decided
  in O-06.
- Rooms live in one server process at first; scaling out needs sticky
  routing per file.
