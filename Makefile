VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT ?= $(shell git rev-parse HEAD 2>/dev/null)
BUILD_TIME ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
PKG := github.com/clbi/fidma/internal/buildinfo
LDFLAGS := -s -w -X $(PKG).Version=$(VERSION) -X $(PKG).Commit=$(COMMIT) -X $(PKG).BuildTime=$(BUILD_TIME)

.PHONY: all web build test test-go test-web lint fmt dev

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

# Vite dev server with hot reload; it proxies /api, /auth and /rooms to the
# Go server on :8080 (F-02).
dev: web/node_modules
	cd web && npm run dev
