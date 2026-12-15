# Architecture decision records

| ADR | Decision |
|---|---|
| [0001](0001-same-stack-as-prowiki.md) | Same stack as ProWiki: single Go binary, embedded React, Postgres only |
| [0002](0002-canvas-renderer.md) | Own canvas engine behind a renderer interface, Canvas 2D first |
| [0003](0003-yjs-document-model.md) | Each file is a Yjs document; the server relays and stores it |
| [0004](0004-encrypted-backups.md) | Encrypted backups made by Fidma itself, to a folder or S3 |
| [0005](0005-ai-mcp-and-server-edits.md) | MCP server and assistant; the server edits files through bundled Yjs code |

Format: context, decision, consequences. Status is `accepted` unless noted.
