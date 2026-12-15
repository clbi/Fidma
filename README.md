# Fidma

**Design together in the browser.** Fidma is a collaborative interface design
tool: an infinite canvas, vector tools, components and auto layout, live
multiplayer editing, comments, prototypes and developer handoff. It ships as a
single Go binary with a Postgres database, the same way as ProWiki. You run it
yourself and your designs stay yours.

Status: early development. The repository layout, tooling and the document
schema are in place; the server and editor come next.

## Development

Needs Go 1.26 and Node 22.

```sh
make build   # frontend and bin/fidma
make test    # go test and vitest
make lint    # go vet, gofmt, oxlint and tsc
make dev     # Vite dev server
```

## Documentation

- [Specification](docs/spec.md)
- [Backlog and parallel work plan](docs/backlog.md)
- [Architecture decisions](docs/adr/README.md)
- [Glossary](CONTEXT.md)
