// Package assistant is the in-app assistant (O-06, ADR 0005): a chat about
// the open file that uses the tool registry as the signed-in user, streams
// its answer as server-sent events, and turns tool calls that change data
// into proposals the user confirms.
package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/clbi/fidma/internal/access"
	"github.com/clbi/fidma/internal/ai"
	"github.com/clbi/fidma/internal/auth"
	"github.com/clbi/fidma/internal/httpx"
	"github.com/clbi/fidma/internal/tools"
	"github.com/clbi/fidma/internal/workspace"
)

const (
	maxToolResultChars = 24000
	maxChatMessages    = 200
	maxSelection       = 200
)

// MCP is what the info endpoint says about the MCP server.
type MCP struct {
	Enabled bool
	Write   bool
	URL     string
}

// Service serves the assistant endpoints.
type Service struct {
	Pool *pgxpool.Pool
	Log  *slog.Logger
	Env  tools.Env
	// Provider is the model; nil turns the assistant off.
	Provider ai.Provider
	MCP      MCP
	// Now is the clock for the system prompt (tests).
	Now func() time.Time
}

// NewProvider builds the model provider from the configured provider name.
// An empty name means the assistant is off (nil, nil).
func NewProvider(provider, model, apiKey, baseURL string) (ai.Provider, error) {
	switch provider {
	case "":
		return nil, nil
	case "anthropic":
		return ai.NewAnthropic(apiKey, model, baseURL)
	case "openai":
		return ai.NewOpenAI(apiKey, model, baseURL)
	}
	return nil, fmt.Errorf("assistant: unknown provider %q", provider)
}

// Router is where the service registers its routes (server.Server).
type Router interface {
	HandleAPI(pattern string, h http.HandlerFunc)
}

// Register adds the service's routes.
func (s *Service) Register(r Router) {
	r.HandleAPI("GET /api/v1/assistant", s.handleInfo)
	r.HandleAPI("POST /api/v1/files/{fileId}/assistant", s.handleChat)
}

type toolInfo struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Write       bool   `json:"write"`
}

func (s *Service) handleInfo(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.Require(w, r); !ok {
		return
	}
	info := map[string]any{
		"enabled": s.Provider != nil,
		"mcp":     map[string]any{"enabled": s.MCP.Enabled, "write": s.MCP.Write, "url": s.MCP.URL},
	}
	if s.Provider != nil {
		info["model"] = s.Provider.Model()
	}
	list := []toolInfo{}
	for _, t := range tools.All() {
		list = append(list, toolInfo{Name: t.Name, Title: t.Title, Description: t.Description, Write: t.Write})
	}
	info["tools"] = list
	httpx.WriteJSON(w, http.StatusOK, info)
}

type chatRequest struct {
	Messages  []ai.Message    `json:"messages"`
	Selection []string        `json:"selection"`
	PageID    string          `json:"pageId"`
	Pending   *ai.Pending     `json:"pending"`
	Decisions map[string]bool `json:"decisions"`
}

// sseSink writes loop progress as server-sent events.
type sseSink struct {
	mu sync.Mutex
	w  http.ResponseWriter
	rc *http.ResponseController
}

func (s *sseSink) send(event string, data any) {
	b, err := json.Marshal(data)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = fmt.Fprintf(s.w, "event: %s\ndata: %s\n\n", event, b)
	_ = s.rc.Flush()
}

func (s *sseSink) Text(d string)       { s.send("text", map[string]string{"delta": d}) }
func (s *sseSink) Tool(e ai.ToolEvent) { s.send("tool", e) }

func (s *Service) handleChat(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.Require(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	fileID, err := uuid.Parse(r.PathValue("fileId"))
	if err != nil {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "no such file")
		return
	}
	role, err := workspace.FileRole(ctx, s.Pool, p.User.ID, p.User.IsAdmin, fileID)
	if err != nil {
		s.Log.ErrorContext(ctx, "assistant file role", "error", err)
		httpx.WriteInternal(w, r)
		return
	}
	if role == access.None {
		httpx.WriteError(w, r, http.StatusNotFound, "not_found", "no such file")
		return
	}
	if s.Provider == nil {
		httpx.WriteError(w, r, http.StatusForbidden, "assistant_disabled", "the assistant is not turned on")
		return
	}
	var req chatRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	if len(req.Messages) == 0 || len(req.Messages) > maxChatMessages {
		httpx.WriteInvalid(w, r, "messages", fmt.Sprintf("send 1 to %d messages", maxChatMessages))
		return
	}
	for _, m := range req.Messages {
		if (m.Role != ai.RoleUser && m.Role != ai.RoleAssistant) || len(m.Content) == 0 {
			httpx.WriteInvalid(w, r, "messages", "each message needs a role (user or assistant) and content")
			return
		}
	}
	if (req.Pending == nil) != (req.Decisions == nil) {
		httpx.WriteInvalid(w, r, "pending", "pending and decisions go together")
		return
	}
	if len(req.Selection) > maxSelection {
		req.Selection = req.Selection[:maxSelection]
	}

	asUser := auth.WithPrincipal(ctx, p)
	var loopTools []ai.Tool
	for _, t := range tools.ForRole(role) {
		loopTools = append(loopTools, ai.Tool{Spec: ai.ToolSpec{Name: t.Name, Description: t.Description, Schema: t.Schema}, Title: t.Title, Write: t.Write})
	}
	loop := &ai.Loop{
		Provider:  s.Provider,
		System:    s.prompt(p, fileID.String(), role, req),
		Tools:     loopTools,
		MaxSteps:  12,
		MaxTokens: 8192,
		Confirm:   func(string) bool { return true },
		Summary:   Summarize,
		Exec: func(ctx context.Context, name string, input json.RawMessage) (string, bool) {
			t, ok := tools.Get(name)
			if !ok {
				return "unknown tool", true
			}
			out, err := t.Run(auth.WithPrincipal(ctx, p), s.Env, input)
			if err != nil {
				msg, internal := tools.Message(err)
				if internal {
					s.Log.ErrorContext(ctx, "assistant tool failed", "tool", name, "error", err)
				}
				return msg, true
			}
			if t.Write {
				s.Log.InfoContext(ctx, "assistant change", "tool", name, "user", p.User.ID, "file", fileID)
			}
			b, err := json.Marshal(out)
			if err != nil {
				return "internal error", true
			}
			if len(b) > maxToolResultChars {
				return strings.ToValidUTF8(string(b[:maxToolResultChars]), "") + "\n[truncated: ask for something narrower]", false
			}
			return string(b), false
		},
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(w)
	// Answers can stream for minutes; lift the server's write deadline.
	_ = rc.SetWriteDeadline(time.Time{})
	sink := &sseSink{w: w, rc: rc}

	var res ai.Result
	if req.Pending != nil {
		res, err = loop.Resume(asUser, req.Messages, *req.Pending, req.Decisions, sink)
	} else {
		res, err = loop.Run(asUser, req.Messages, sink)
	}
	if err != nil {
		msg := "The AI model call failed."
		if errors.Is(err, ai.ErrBadResume) {
			msg = "This conversation cannot continue. Start a new one."
		}
		s.Log.WarnContext(ctx, "assistant run failed", "error", err, "provider", s.Provider.Name(), "model", s.Provider.Model())
		sink.send("error", map[string]string{"message": msg})
		return
	}
	s.Log.InfoContext(ctx, "assistant run", "user", p.User.ID, "file", fileID, "provider", s.Provider.Name(), "model", s.Provider.Model(),
		"input_tokens", res.Usage.InputTokens, "output_tokens", res.Usage.OutputTokens, "tool_calls", len(res.Calls), "pending", res.Pending != nil)
	sink.send("done", map[string]any{"messages": res.Messages, "pending": res.Pending, "usage": res.Usage})
}

func (s *Service) prompt(p auth.Principal, fileID string, role access.Role, req chatRequest) string {
	now := time.Now
	if s.Now != nil {
		now = s.Now
	}
	who := p.User.Name
	if who == "" {
		who = "a user"
	}
	var b strings.Builder
	fmt.Fprintf(&b, `You are the assistant in Fidma, a collaborative design tool like Figma.
You help %s, who has this file open. Today is %s.
- The open file has id %s; the user is %s of it. Use the tools to look at the file instead of guessing, and pass this fileId.
- Tools that change the file or add comments are shown to the user as proposals to confirm. Propose a change only when the user asked for it or clearly wants it, and put everything for one request in a single change_nodes call. If the user declines, do not try again.
- Other people may be editing the file at the same time; read nodes again before changing them if time has passed.
- Answer in the language the user writes in. Be brief and use Markdown.
`, who, now().Format("Monday 2 January 2006"), fileID, role.String())
	if role < access.Commenter {
		b.WriteString("- The user can only view this file, so you can only read it. If they ask for changes, explain how to do them or that they need edit access.\n")
	} else if role < access.Editor {
		b.WriteString("- The user can comment on this file but not change it, so you can read it and propose comments.\n")
	}
	if req.PageID != "" {
		fmt.Fprintf(&b, "The user is looking at the page with id %s.\n", req.PageID)
	}
	if len(req.Selection) > 0 {
		fmt.Fprintf(&b, "The user has selected the nodes %s. \"This\" or \"these\" probably means them.\n", strings.Join(req.Selection, ", "))
	}
	return b.String()
}

// Summarize describes a proposed tool call in one line for the
// confirmation card.
func Summarize(title, name string, input json.RawMessage) string {
	switch name {
	case "change_nodes":
		var a struct {
			Operations []struct {
				Op     string         `json:"op"`
				Type   string         `json:"type"`
				Name   string         `json:"name"`
				Fields map[string]any `json:"fields"`
			} `json:"operations"`
		}
		if json.Unmarshal(input, &a) != nil || len(a.Operations) == 0 {
			break
		}
		var parts []string
		counts := map[string]int{}
		for _, op := range a.Operations {
			switch op.Op {
			case "create":
				label := op.Type
				if n, ok := op.Fields["name"].(string); ok && n != "" {
					label += fmt.Sprintf(" %q", n)
				}
				parts = append(parts, "create "+strings.TrimSpace(label))
			case "createPage":
				parts = append(parts, fmt.Sprintf("create page %q", op.Name))
			default:
				counts[op.Op]++
			}
		}
		for _, op := range []string{"update", "move", "delete"} {
			if n := counts[op]; n > 0 {
				parts = append(parts, fmt.Sprintf("%s %d %s", op, n, plural(n, "node")))
			}
		}
		if len(parts) > 6 {
			parts = append(parts[:6], fmt.Sprintf("and %d more", len(parts)-6))
		}
		return title + ": " + strings.Join(parts, ", ")
	case "add_comment", "reply_comment":
		var a struct {
			Text string `json:"text"`
		}
		if json.Unmarshal(input, &a) == nil && a.Text != "" {
			return fmt.Sprintf("%s: %q", title, truncate(a.Text, 120))
		}
	}
	return ai.Summarize(title, input)
}

func plural(n int, word string) string {
	if n == 1 {
		return word
	}
	return word + "s"
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}
