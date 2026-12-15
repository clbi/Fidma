// Package mcpserver serves Fidma's MCP server at /mcp (O-06, ADR 0005):
// Streamable HTTP with the official Go SDK, stateless with JSON responses,
// authenticated with OAuth access tokens (internal/oauth). Its tools come
// from internal/tools and act as the token's user.
package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/db/dbq"
	"github.com/clbi/fidma/internal/httpx"
	"github.com/clbi/fidma/internal/oauth"
	"github.com/clbi/fidma/internal/tools"
)

const instructions = `Fidma is a collaborative design tool, like Figma. Designs live in files (list_files), grouped in teams and projects. ` +
	`A file has pages with trees of nodes: frames, shapes, text, components and instances (get_file, get_node_tree, find_nodes, get_nodes). ` +
	`change_nodes creates, changes, moves and deletes nodes; people who have the file open see the change live. ` +
	`Comments: list_comments, add_comment, reply_comment. You see and change only what the user whose access you use may.`

// Server is the MCP endpoint.
type Server struct {
	Pool    *pgxpool.Pool
	OAuth   *oauth.Service
	Env     tools.Env
	Log     *slog.Logger
	Version string
	// Enabled serves the endpoint; Write offers the tools that change data.
	Enabled bool
	Write   bool
}

type ctxKey struct{}

type request struct {
	principal auth.Principal
	writes    bool
}

// Handler returns the /mcp endpoint.
func (s *Server) Handler() http.Handler {
	h := mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		req, _ := r.Context().Value(ctxKey{}).(request)
		return s.newServer(req)
	}, &mcp.StreamableHTTPOptions{
		Stateless:    true,
		JSONResponse: true,
		// Every request needs a bearer token, which a browser tricked by DNS
		// rebinding cannot send.
		DisableLocalhostProtection: true,
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version")
			w.Header().Set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if !s.Enabled {
			httpx.WriteError(w, r, http.StatusNotFound, httpx.CodeNotFound, "the MCP server is off")
			return
		}
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || token == "" {
			w.Header().Set("WWW-Authenticate", s.OAuth.Challenge(""))
			httpx.WriteError(w, r, http.StatusUnauthorized, httpx.CodeUnauthorized, "connect with OAuth")
			return
		}
		p, scope, err := s.principal(r.Context(), token)
		if errors.Is(err, oauth.ErrInvalidToken) {
			w.Header().Set("WWW-Authenticate", s.OAuth.Challenge(`error="invalid_token"`))
			httpx.WriteError(w, r, http.StatusUnauthorized, httpx.CodeUnauthorized, "the access token is invalid or has expired")
			return
		}
		if err != nil {
			s.Log.ErrorContext(r.Context(), "mcp auth", "error", err)
			httpx.WriteInternal(w, r)
			return
		}
		req := request{principal: p, writes: s.Write && oauth.ScopeAllowsWrite(scope)}
		h.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, req)))
	})
}

func (s *Server) principal(ctx context.Context, token string) (auth.Principal, string, error) {
	userID, scope, err := s.OAuth.Lookup(ctx, token)
	if err != nil {
		return auth.Principal{}, "", err
	}
	u, err := dbq.New(s.Pool).GetUser(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && u.DisabledAt != nil {
		return auth.Principal{}, "", oauth.ErrInvalidToken
	}
	if err != nil {
		return auth.Principal{}, "", err
	}
	return auth.Principal{User: u}, scope, nil
}

func (s *Server) newServer(req request) *mcp.Server {
	srv := mcp.NewServer(&mcp.Implementation{Name: "fidma", Title: "Fidma", Version: s.Version}, &mcp.ServerOptions{
		Instructions: instructions,
	})
	for _, t := range tools.Available(req.writes) {
		destructive := t.Write
		srv.AddTool(&mcp.Tool{
			Name:        t.Name,
			Title:       t.Title,
			Description: t.Description,
			InputSchema: t.Schema,
			Annotations: &mcp.ToolAnnotations{Title: t.Title, ReadOnlyHint: !t.Write, DestructiveHint: &destructive, OpenWorldHint: new(false)},
		}, func(ctx context.Context, r *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			ctx = auth.WithPrincipal(ctx, req.principal)
			out, err := t.Run(ctx, s.Env, r.Params.Arguments)
			if err != nil {
				msg, internal := tools.Message(err)
				if internal {
					s.Log.ErrorContext(ctx, "mcp tool failed", "tool", t.Name, "error", err)
				}
				return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: msg}}}, nil
			}
			if t.Write {
				s.Log.InfoContext(ctx, "mcp change", "tool", t.Name, "user", req.principal.User.ID)
			}
			text, err := json.MarshalIndent(out, "", " ")
			if err != nil {
				return nil, err
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(text)}}}, nil
		})
	}
	return srv
}
