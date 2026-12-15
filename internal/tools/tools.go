// Package tools is the registry of what AI clients can do in Fidma (O-06,
// ADR 0005). The MCP server and the in-app assistant both use it, so they
// offer the same tools with the same checks.
//
// Tools act as the user in the context (auth.PrincipalFrom). File and
// comment listings go through the REST API in-process (Caller), so they get
// its permission checks; reading and changing a file's nodes goes through
// Files, which checks the user's role on the file first.
package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/httpx"
)

// Caller performs a REST API request as the user in ctx and returns the
// JSON response. path is relative to /api/v1. A non-2xx answer is an *Error.
type Caller interface {
	Call(ctx context.Context, method, path string, body any) (json.RawMessage, error)
}

// Error is a failed API call or a refused tool call.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("request failed with status %d", e.Status)
}

// Env is what a tool runs with.
type Env struct {
	API   Caller
	Files *Files
	// BaseURL is Fidma's public URL, for links in results.
	BaseURL string
}

// Tool is one action.
type Tool struct {
	Name        string
	Title       string
	Description string
	// Write is true for tools that change data. They can be turned off for
	// MCP, need the mcp:write scope, and the assistant asks before running them.
	Write bool
	// Needs is the role on the file a write tool needs: the in-app
	// assistant offers it only to users with that role on the open file.
	Needs access.Role
	// Schema is the JSON Schema of the arguments object.
	Schema map[string]any
	// Run executes the tool with the raw arguments object.
	Run func(ctx context.Context, env Env, args json.RawMessage) (any, error)
}

// ArgumentError reports invalid tool arguments.
type ArgumentError struct{ Msg string }

func (e *ArgumentError) Error() string { return e.Msg }

func argErr(format string, a ...any) error { return &ArgumentError{Msg: fmt.Sprintf(format, a...)} }

// All returns every tool, read tools first.
func All() []Tool { return registry }

// Get returns the tool with the given name.
func Get(name string) (Tool, bool) {
	i := slices.IndexFunc(registry, func(t Tool) bool { return t.Name == name })
	if i < 0 {
		return Tool{}, false
	}
	return registry[i], true
}

// Available returns the tools a caller may use: only read tools without writes.
func Available(writes bool) []Tool {
	var out []Tool
	for _, t := range registry {
		if !t.Write || writes {
			out = append(out, t)
		}
	}
	return out
}

// ForRole returns the tools for a user with role on the file at hand: read
// tools, and write tools whose Needs the role meets.
func ForRole(role access.Role) []Tool {
	var out []Tool
	for _, t := range registry {
		if !t.Write || (role.Valid() && role.Can(t.Needs)) {
			out = append(out, t)
		}
	}
	return out
}

// Message explains a failed tool call to a model without revealing
// internals. internal is false for errors that come from the request
// (bad arguments, no access, invalid edits); log the others.
func Message(err error) (msg string, internal bool) {
	var te *Error
	var ae *ArgumentError
	switch {
	case asErr(err, &te):
		if te.Status == http.StatusNotFound {
			return "not found, or you do not have access", false
		}
		return te.Error(), false
	case asErr(err, &ae):
		return ae.Error(), false
	}
	return "internal error", true
}

// decode parses args into v, treating empty args as an empty object.
func decode(args json.RawMessage, v any) error {
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(args))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return argErr("invalid arguments: %v", err)
	}
	return nil
}

func required(name, value string) error {
	if strings.TrimSpace(value) == "" {
		return argErr("%s is required", name)
	}
	return nil
}

// object builds a JSON Schema object with the given properties.
func object(props map[string]any, req ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(req) > 0 {
		s["required"] = req
	}
	return s
}

func str(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }

func integer(desc string, minimum, maximum int) map[string]any {
	return map[string]any{"type": "integer", "description": desc, "minimum": minimum, "maximum": maximum}
}

func number(desc string) map[string]any { return map[string]any{"type": "number", "description": desc} }

func strList(desc string) map[string]any {
	return map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": desc}
}

func enum(desc string, values ...string) map[string]any {
	return map[string]any{"type": "string", "enum": values, "description": desc}
}

// APICaller runs REST API requests in-process through handler (the
// server), as the principal in the request context.
type APICaller struct {
	Handler http.Handler
}

// Call implements Caller.
func (c APICaller) Call(ctx context.Context, method, path string, body any) (out json.RawMessage, err error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "/api/v1"+path, rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	rec := &bufferWriter{header: http.Header{}, status: http.StatusOK}
	defer func() {
		if v := recover(); v != nil {
			err = fmt.Errorf("panic in %s %s: %v", method, path, v)
		}
	}()
	c.Handler.ServeHTTP(rec, req)
	if rec.status >= 300 {
		var e struct {
			Error httpx.Error `json:"error"`
		}
		_ = json.Unmarshal(rec.body.Bytes(), &e)
		return nil, &Error{Status: rec.status, Code: e.Error.Code, Message: e.Error.Message}
	}
	return rec.body.Bytes(), nil
}

type bufferWriter struct {
	header      http.Header
	status      int
	wroteHeader bool
	body        bytes.Buffer
}

func (b *bufferWriter) Header() http.Header { return b.header }

func (b *bufferWriter) WriteHeader(code int) {
	if !b.wroteHeader {
		b.status, b.wroteHeader = code, true
	}
}

func (b *bufferWriter) Write(p []byte) (int, error) {
	b.wroteHeader = true
	return b.body.Write(p)
}
