# Fidma specification

Status: draft v0.1 (2026-12-15)

## 1. Purpose

Fidma is a collaborative design tool in the browser, comparable to Figma.
Designers draw interfaces on an infinite canvas, build reusable components,
and work in the same file at the same time. Developers inspect the designs
and export assets. Fidma is built the same way as ProWiki: one Go binary with
an embedded React frontend, Postgres as the only dependency, and you run it
yourself.

## 2. Goals and non-goals

### Goals

- Infinite canvas with pan and zoom, smooth at a few thousand layers.
- Vector design tools: frames, shapes, text, images, pen tool, boolean
  operations, groups, masks.
- Properties: fills, strokes, effects (shadow, blur), corner radius, opacity,
  blend modes, constraints and auto layout.
- Components and instances with overrides and variants; shared styles and
  variables; team libraries.
- Real-time multiplayer: live cursors, selections and edits, with no lost
  work when two people edit at the same time.
- Comments pinned to the canvas, with @mentions and threads.
- Version history with named versions and restore.
- Prototyping: links between frames and a present mode.
- Dev mode: inspect measurements, CSS and assets; export PNG, JPG, SVG, PDF.
- AI: MCP server so Claude and other assistants can read and change designs,
  plus an optional in-app assistant (bring your own model, as in ProWiki).
- Operations: single container, Postgres (Supabase works), OIDC (Entra ID,
  Keycloak) and local accounts, demo on Fly.io.

### Non-goals (for now)

- Opening or saving Figma's `.fig` files. Import from SVG and images only.
- Multiple organizations (tenants) in one installation. One install serves
  one organization, as in ProWiki.
- Third-party plugin runtime inside the editor (MCP covers automation first).
- Native desktop or mobile apps. Viewing and commenting must work on a tablet.
- A pixel-perfect copy of Figma's look; Fidma has its own UI and naming.

## 3. Users and roles

| Persona | Main use |
|---|---|
| Designer | Draws, builds components, publishes libraries |
| Developer | Inspects designs, copies CSS, exports assets |
| Product manager / stakeholder | Views, comments, presents prototypes |
| Administrator | Users, groups, identity providers, AI settings |

File roles: **viewer** (view, present, export), **commenter**, **editor**,
**owner**. Roles are given on team, project or file level and inherit
downwards. A share link can grant view or comment access.

## 4. Core concepts

See [CONTEXT.md](../CONTEXT.md) for the glossary.

- **Team** holds **projects**; a project holds **files**.
- A **file** has one or more **pages**; a page is one canvas.
- Everything on a canvas is a **node** in a tree: frame, group, rectangle,
  ellipse, line, vector, text, image, component, instance.
- A **component** is a node others can copy as **instances**; instances keep
  a link and accept overrides.
- **Styles** and **variables** are named values (colour, text, effect,
  number) shared within a file or published in a **library**.

## 5. Document model and sync

- Each file is one Yjs document (ADR 0003). Nodes live in a `Y.Map` keyed by
  node id. Each node stores `parentId` and a fractional `index` string for
  order, so moves and reorders never conflict structurally.
- Node properties are plain fields on the node map; complex values (paths,
  fills) are replaced whole.
- The browser is the only place that understands the document. The server
  relays updates, stores them in Postgres and compacts them into snapshots.
- Undo and redo are per user (Yjs `UndoManager` scoped to local changes).
- Version history: automatic checkpoints every N minutes of activity, and
  named versions. Restoring a version applies it as a new change.
- The schema is versioned; the client migrates older documents on load.

## 6. Canvas engine

- Rendering through a `Renderer` interface. First implementation uses
  Canvas 2D; a WebGL implementation can replace it without touching the
  editor (ADR 0002).
- Scene: world transforms cached per node, dirty flags, an R-tree (`rbush`)
  for hit testing and viewport culling.
- Text layout with the browser's font metrics; fonts loaded from the server
  (bundled open fonts plus uploaded fonts).
- Target: 60 fps panning with 5 000 nodes on a mid-range laptop.

## 7. Editor UI

- Top toolbar: move, frame, shape, pen, text, hand, comment.
- Left panel: pages and layers tree (rename, reorder by drag, lock, hide).
- Right panel: design properties, prototype tab, inspect tab.
- Keyboard shortcuts for all tools; multi-select, align and distribute,
  smart guides and snapping, rulers.
- File browser: recent files, teams, projects, thumbnails.

## 8. Collaboration

- Presence: who is in the file, live cursors with names, followed viewports.
- Comments: pins on canvas positions or nodes, threads, resolve, @mentions,
  notifications by email.

## 9. Output

- Export selection or frames to PNG, JPG (1x to 4x), SVG and PDF; export
  rendering runs in the browser, PDF optionally on the server.
- Prototype: on-click and on-hover links between frames, transitions
  (instant, dissolve, slide), present mode with a share link.
- Inspect: sizes, spacing, colours, typography and generated CSS.

## 10. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | 60 fps pan/zoom at 5 000 nodes; file opens under 2 s at 1 MB snapshot |
| Collaboration | 20 editors in one file; updates seen by others under 200 ms on the same region |
| Durability | No accepted update is lost on server restart (written to Postgres before ack) |
| Security | Permission checked on every API call and when joining a room; audit log for sharing and permission changes |
| Operations | One container under 60 MB; Postgres 15+; horizontal scale later (rooms pinned to one server first) |

## 11. Architecture

Same as ProWiki: Go 1.26 `net/http`, `pgx` + `goose` + `sqlc`, React 19 +
Vite + TypeScript + Tailwind + TanStack Query/Router, `go:embed`,
distroless image, GitHub Actions. Fidma reuses patterns from ProWiki where
they fit (auth, audit, collab relay, MCP, backups) by copying the code, not
by sharing a module (ADR 0001).

## 12. Delivery plan

| Milestone | Content |
|---|---|
| M1 Foundation | Repo, server, database, auth, teams/projects/files, document schema, canvas engine core, editor shell, sync relay, CI, Fly.io demo |
| M2 Design core | All drawing tools, properties panel, layers, text, images, snapping, undo, multiplayer presence, comments, export |
| M3 Systems and handoff | Components and variants, auto layout, constraints, styles and variables, libraries, version history, prototyping, inspect, MCP and assistant |

The detailed backlog, with the parallel work tracks, is in
[docs/backlog.md](backlog.md).

## 13. Open questions

1. Name and visual identity: keep "Fidma"?
2. Single organization per install (like ProWiki), or a hosted multi-tenant
   SaaS? The plan assumes single organization first; multi-tenancy would
   change the data model in F-03 and should be decided before it.
3. Is Canvas 2D good enough, or should WebGL come in M2 already?
4. UI language: English only, as in ProWiki?
