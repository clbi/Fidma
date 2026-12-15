# Fidma backlog

Tickets are small, vertical slices. `Depends` lists tickets that must be done
first. Milestones match section 12 of the [spec](spec.md).

## How the work runs in parallel

The work is split into seven tracks. Each track can be driven by its own
thread (agent session) on its own branch, and merged through its own pull
requests. Tracks meet only through a few **contracts**, which are written
first so nobody waits on another track's internals:

| Contract | Ticket | Used by |
|---|---|---|
| Repo layout, Makefile, CI | F-01 | everyone |
| Document schema (TypeScript types and Yjs layout) | D-01 | canvas, editor, sync, systems, output |
| REST API shape (OpenAPI) and generated client | F-05 | editor, collaboration |
| Room protocol (websocket messages) | D-03 | sync, collaboration |
| Renderer and scene API | C-01 | editor, output |

| Track | Prefix | Area | Main folders |
|---|---|---|---|
| Platform | F | Go server, database, auth, teams, files, permissions, deploy | `cmd/`, `internal/`, `deploy/` |
| Document and sync | D | Schema, Yjs binding, room relay, persistence, undo, versions | `web/src/doc/`, `internal/collab/`, `internal/files/` |
| Canvas engine | C | Renderer, viewport, hit testing, geometry, text layout | `web/src/canvas/` |
| Editor | E | App shell, tools, layers and properties panels, file browser | `web/src/editor/`, `web/src/routes/` |
| Collaboration | K | Presence, cursors, comments, notifications | `web/src/collab/`, `internal/comments/` |
| Design systems | S | Components, variants, auto layout, styles, variables, libraries | `web/src/doc/systems/` |
| Output | O | Export, prototyping, inspect, MCP, assistant | `web/src/output/`, `internal/mcp/` |

### Waves

A wave starts when the tickets it depends on are merged. Within a wave every
line can run as a separate thread at the same time.

| Wave | Parallel threads | Starts after |
|---|---|---|
| 0 | One thread: F-01, D-01 (the contracts) | now |
| 1 | Platform: F-02 → F-03 → F-04 · Canvas: C-01 → C-02 → C-03 · Document: D-02 · Editor: E-01 | wave 0 |
| 2 | Platform: F-05 → F-06 → F-07 → F-08 · Sync: D-03 → D-04 · Canvas: C-04 → C-05 · Editor: E-03 | wave 1 |
| 3 | Editor: E-02 · Tools: E-04, E-05 (one thread each) · Canvas: C-06 → C-07 · Sync: D-05 · Platform: F-09, F-10 · Collaboration: K-01 | wave 2 |
| 4 | Tools: E-06, E-07 · Panels: E-08, E-09 · Sync: D-06 · Collaboration: K-02 · Output: O-01 → O-02 | wave 3 |
| 5 | Systems: S-01 → S-02, S-03, S-04, S-05 → S-06 · Sync: D-07 · Output: O-03 · Collaboration: K-03 | wave 4 |
| 6 | Output: O-04, O-05, O-06 | wave 5 |

Rule of thumb: never run two threads on tickets that touch the same folder,
except the editor tools, which each add one file under
`web/src/editor/tools/`. A wave does not have to wait for the whole previous
wave: a thread may start as soon as its own `Depends` are merged.

## M1 Foundation

| ID | Ticket | Done when | Depends |
|---|---|---|---|
| F-01 | Repo layout and tooling | `cmd/fidma`, `internal/...`, `web/` (Vite + React 19 + TS + Tailwind), Makefile, `go test`, `npm test`, oxlint, CI workflow, CLAUDE.md | |
| D-01 | Document schema contract | `web/src/doc/schema.ts` with node types, properties, fractional index helpers, schema version; Yjs layout documented in ADR 0003; unit tests | |
| F-02 | Config and server skeleton | Config from env, `net/http`, `slog`, `/healthz`, `/readyz`, graceful shutdown, frontend embedded with `go:embed`, dev proxy | F-01 |
| F-03 | Database and migrations | `pgx` pool, `goose` migrations embedded, `sqlc`, tables for users, teams, projects, files, file_updates, file_snapshots; works on Supabase | F-02 |
| F-04 | Container and Fly.io demo | Distroless image under 60 MB, docker-compose with Postgres, `fly.toml`, deploy workflow to a demo app | F-03 |
| C-01 | Renderer and scene contract | `Renderer` interface, scene graph built from schema nodes, world transforms, dirty flags; Canvas 2D renderer draws rectangles and ellipses | D-01 |
| C-02 | Viewport | Pan (space-drag, trackpad), zoom to cursor, zoom to fit, device pixel ratio, rulers | C-01 |
| C-03 | Hit testing and culling | `rbush` spatial index, point and box hit tests respecting rotation and clipping, viewport culling; benchmark 5 000 nodes | C-01 |
| D-02 | Yjs document binding | Create/load a file doc, typed read/write helpers over the schema, change events mapped to node ids for the scene, local persistence in IndexedDB for offline reload | D-01 |
| E-01 | Editor shell | Routes for file browser and editor, layout with toolbar, left and right panels, canvas host, keyboard shortcut registry | F-01 |
| F-05 | OpenAPI and client | OpenAPI spec for `/api/v1`, generated TS client, error format, request IDs | F-02 |
| F-06 | Authentication | Local accounts, OIDC with PKCE (Entra, Keycloak presets), Postgres sessions, CSRF, logout, bootstrap admin (port from ProWiki) | F-03 |
| F-07 | Teams, projects, files API | CRUD, move, duplicate, trash and restore, thumbnails upload, audit log entries | F-05, F-06 |
| F-08 | Permission engine | Roles on team/project/file with inheritance, share links (view/comment), checks in every handler and on room join, test matrix | F-07 |
| D-03 | Room relay | Websocket endpoint per file, protocol documented, ordering, replay on join, awareness relay (port `internal/collab` from ProWiki); access check is a hook that F-08 fills in | F-02, D-02 |
| D-04 | Persistence and compaction | Updates written to `file_updates` before ack; compaction to `file_snapshots`; load = snapshot + tail; restart test with no loss | D-03, F-03 |
| E-02 | File browser | Recent files, teams, projects, create/rename/move/delete, thumbnails | E-01, F-07 |
| E-03 | Selection and transform | Click and box select, move, resize with handles, rotate, shift/alt modifiers, multi-select bounds | E-01, C-03, D-02 |
| C-04 | Shape rendering | Fills (solid, linear/radial gradient, image), strokes (inside/center/outside, dashes), corner radius, opacity, blend modes, clipping by frames | C-01 |
| C-05 | Text layout and rendering | Font loading, line breaking, alignment, auto width/height/fixed, rich text runs, caret and selection geometry | C-01 |

## M2 Design core

| ID | Ticket | Done when | Depends |
|---|---|---|---|
| E-04 | Frame and shape tools | Frame, rectangle, ellipse, line, arrow, polygon, star tools; frame presets (phone, desktop) | E-03, C-04 |
| E-05 | Text tool | Create and edit text on canvas, font family/size/weight, line height, letter spacing, lists | E-03, C-05 |
| E-06 | Pen and vector editing | Pen tool with béziers, vector edit mode, path operations; vector network stored per D-01 | E-03, C-06 |
| E-07 | Images | Paste, drop and place images; upload to server storage; image fills with fit/fill/crop | E-03, C-04, F-09 |
| C-06 | Geometry library | Bézier math, path bounds, boolean operations (union, subtract, intersect, exclude), flatten | C-01 |
| C-07 | Effects | Drop and inner shadow, layer and background blur | C-04 |
| D-05 | Undo and redo | Per-user `UndoManager`, grouping of drags into one step, selection restored on undo | D-02 |
| D-06 | Clipboard | Copy, cut, paste and paste-in-place inside and between files; paste SVG as vectors | D-02, C-06 |
| F-09 | Asset storage | Images and fonts stored in Postgres or S3 (pluggable as ProWiki ADR 0009), content-addressed, size limits | F-07 |
| F-10 | Backups | Scheduled encrypted backups and restore command (port from ProWiki) | F-03 |
| F-11 | Settings in the app | Admins change SMTP, AI, MCP, backups, storage and sign-in in the app; saved in Postgres with secrets encrypted (FIDMA_SECRET_KEY); environment variables still win (as ProWiki sysconfig) | F-10 |
| E-08 | Layers panel | Tree of nodes, rename, drag to reorder and reparent, lock, hide, expand to selection | E-03, D-05 |
| E-09 | Properties panel | Position, size, rotation, fills, strokes, effects, corner radius, opacity, align and distribute, smart guides and snapping | E-03, C-04, C-07 |
| K-01 | Presence and cursors | Avatars of people in the file, live cursors with names, selection outlines of others, follow a person | D-03 |
| K-02 | Comments | Pins on canvas or node, threads, resolve, @mentions, comment mode, comments list | K-01, F-08 |
| K-03 | Notifications | Email and in-app notifications for mentions, replies and shares | K-02 |
| O-01 | Export | Export settings per node, PNG/JPG at 1x-4x, SVG, PDF, export of whole frames and selection | C-04, C-05 |
| O-02 | Thumbnails | File thumbnails rendered from the first frame and uploaded on save | O-01, E-02 |

## M3 Systems and handoff

| ID | Ticket | Done when | Depends |
|---|---|---|---|
| S-01 | Components and instances | Create component, insert instance, overrides, detach, go to main component, propagate edits | E-09, D-05 |
| S-02 | Variants | Component sets with properties, variant picker, boolean and text properties, instance swap | S-01 |
| S-03 | Auto layout | Horizontal/vertical stacks, gap, padding, alignment, hug/fill/fixed sizing, wrap, absolute children | E-09 |
| S-04 | Constraints | Left/right/center/scale constraints applied when a frame resizes | E-09 |
| S-05 | Styles and variables | Colour, text, effect, grid styles; variables with modes; apply and detach | E-09 |
| S-06 | Team libraries | Publish components/styles/variables from a file, enable a library in another file, update notifications | S-01, S-05, F-08 |
| D-07 | Version history | Automatic checkpoints, named versions, preview and restore a version, version list in the UI | D-04 |
| O-03 | Prototyping | Prototype tab, links between frames on click/hover, transitions, starting frame, overlays | E-09 |
| O-04 | Present mode | Full screen player, share link with view access, hotspot hints, device frames | O-03, F-08 |
| O-05 | Inspect (dev mode) | Measurements on hover, CSS for selection, asset list with export, copy colours and text styles | O-01, S-05 |
| O-06 | MCP server and assistant | MCP with OAuth: list files, read node tree, create and change nodes, comments; in-app assistant with your own model, changes proposed and confirmed (port from ProWiki ADR 0007) | D-04, F-08 |
