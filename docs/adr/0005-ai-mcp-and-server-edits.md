# 0005: MCP server and in-app assistant; the server edits files through Yjs

Status: accepted (2026-12-15)

## Context
O-06 asks for an MCP server (so Claude and other assistants can read and
change designs) and an optional in-app assistant with the customer's own
model, ported from ProWiki ADR 0007. Both need to read a file's node tree
and to change nodes. ADR 0003 says the server does not parse documents: it
only relays and stores Yjs updates, and all document logic
(`web/src/doc/file.ts`, `web/src/doc/systems/`) is TypeScript.

## Decision
- **The server runs the document code itself.** `web/src/server/docjs.ts`
  wraps `FileDoc` and the design system layers and is bundled (rolldown,
  one IIFE) into `internal/docjs/docjs.js`, committed like the generated
  API types; CI checks that it is up to date. `internal/docjs` runs it in
  goja (a JavaScript engine in pure Go, so the binary stays single and
  cgo-free) with a small pool of VMs. A read loads the file's snapshot and
  updates and returns plain JSON; an edit loads them, applies operations
  through `FileDoc` (so layers such as auto layout and instances behave as
  in the editor) and returns one Yjs update.
- **Server edits go through the room.** `room.Hub.Edit` takes the room lock,
  hands the current log to the edit, stores the update with the next seq
  and broadcasts it to everyone in the room, exactly like an update from a
  client. Edits on a file that has never been seeded create the first page
  themselves. ADR 0003's "the server does not parse the document" now holds
  for the relay path only.
- **One tool registry** (`internal/tools`) defines what an assistant can do:
  list files, read a file's pages and node tree, read nodes, create,
  change, move and delete nodes, list and add comments. Each tool checks
  access as the calling user (F-08 roles: viewers read, editors write) and
  is marked read or write. The MCP server and the in-app assistant use the
  same registry.
- **MCP** is served at `/mcp` over Streamable HTTP with the official Go SDK
  (`github.com/modelcontextprotocol/go-sdk`), stateless with JSON
  responses. Clients authenticate with OAuth 2.1 (authorization code with
  PKCE, dynamic client registration, protected resource metadata, as in
  ProWiki): the user approves the client on a consent page in Fidma.
  Scope `mcp:read` gives the read tools, `mcp:write` the write tools.
- **Assistant**: `internal/ai` has a `Provider` interface (chat with tool
  use, streamed) with Anthropic (Claude API) and OpenAI-compatible
  providers. The server keeps no conversation: the client sends the
  transcript each turn; write tools are not run until the user confirms
  them (a turn ends with `pending`, the client sends decisions back).
- **Settings** come from the environment (`FIDMA_AI_*`, `FIDMA_MCP_*`), like
  backups. Nothing is sent to a model unless an admin configures one.
  Write tools over MCP can be turned off.

## Consequences
- The goja bundle is about 100 KB and a VM starts in about 20 ms; reading
  a file means replaying its log, which is fine for assistant traffic but
  not for hot paths. The editor never uses it.
- Document logic stays in one language; a change in `web/src/doc/` that
  affects the server shows up as a diff in the committed bundle.
- Edits by an assistant are ordinary updates: they show up live for people
  in the file, can be undone only as a version restore (they are not in
  anyone's local undo stack), and are stored with the calling user's id.
