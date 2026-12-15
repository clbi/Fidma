VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT ?= $(shell git rev-parse HEAD 2>/dev/null)
BUILD_TIME ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
PKG := github.com/clbi/fidma/internal/buildinfo
LDFLAGS := -s -w -X $(PKG).Version=$(VERSION) -X $(PKG).Commit=$(COMMIT) -X $(PKG).BuildTime=$(BUILD_TIME)

.PHONY: all web build test test-go test-web lint fmt dev run sqlc sqlc-check db image

all: build

web/node_modules: web/package-lock.json
	cd web && npm ci
	touch $@

web: web/node_modules
	cd web && npm run build

build: web
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o bin/fidma ./cmd/fidma

test: test-go test-web

test-go:
	go test -race ./...

test-web: web/node_modules
	cd web && npm test

lint: web/node_modules
	go vet ./...
	test -z "$$(gofmt -l .)" || (gofmt -l . && exit 1)
	cd web && npm run lint && npm run typecheck

fmt:
	gofmt -w .

# Postgres for local development and tests (docker compose).
DEV_DATABASE_URL ?= postgres://fidma:fidma@localhost:5432/fidma?sslmode=disable

db:
	docker compose up -d --wait postgres

# Go server on :8080 against the compose database. Run `make dev` in another
# terminal for the Vite dev server with hot reload; it proxies /api, /auth,
# /healthz, /readyz and /rooms to this server.
run: db
	FIDMA_DATABASE_URL="$(DEV_DATABASE_URL)" FIDMA_LOG_FORMAT=text FIDMA_DEV_MODE=true go run ./cmd/fidma

dev: web/node_modules
	cd web && npm run dev

# Integration tests need a database: `make db`, then
# FIDMA_TEST_DATABASE_URL=$(DEV_DATABASE_URL) make test-go

# sqlc compiles internal/db/queries/*.sql into internal/db/dbq.
SQLC_VERSION := 1.30.0
SQLC := go run github.com/sqlc-dev/sqlc/cmd/sqlc@v$(SQLC_VERSION)

sqlc:
	$(SQLC) generate

sqlc-check:
	$(SQLC) diff

image:
	docker build --build-arg VERSION=$(VERSION) --build-arg COMMIT=$(COMMIT) --build-arg BUILD_TIME=$(BUILD_TIME) -t fidma:dev .
