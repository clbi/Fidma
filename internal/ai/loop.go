package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
)

// Tool is a tool the loop may run.
type Tool struct {
	Spec  ToolSpec
	Title string
	Write bool
}

// Executor runs a tool and returns its result as text.
type Executor func(ctx context.Context, name string, input json.RawMessage) (content string, isError bool)

// ToolEvent tells the user what the loop is doing.
type ToolEvent struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Title  string `json:"title"`
	Status string `json:"status"` // running, done, error, proposed
}

// Sink receives progress while the loop runs.
type Sink interface {
	Text(delta string)
	Tool(ToolEvent)
}

// Proposal is a tool call that changes data and waits for the user.
type Proposal struct {
	ToolUseID string          `json:"toolUseId"`
	Name      string          `json:"name"`
	Title     string          `json:"title"`
	Input     json.RawMessage `json:"input"`
	Summary   string          `json:"summary"`
}

// Pending is a model turn stopped for confirmation: the results of the
// tools that already ran, and the proposals.
type Pending struct {
	Results   []ToolResult `json:"results"`
	Proposals []Proposal   `json:"proposals"`
}

// ToolCall is logged for every tool the model asked for.
type ToolCall struct {
	Name   string `json:"name"`
	Write  bool   `json:"write"`
	Status string `json:"status"` // done, error, proposed, approved, declined
}

// Result is the state after a run.
type Result struct {
	Messages []Message
	Pending  *Pending
	Usage    Usage
	Calls    []ToolCall
}

// Loop runs a conversation with tools.
type Loop struct {
	Provider Provider
	System   string
	Tools    []Tool
	Exec     Executor
	// Confirm reports whether a write tool must wait for the user.
	Confirm func(name string) bool
	// Summary describes a proposal in one line; nil uses Summarize.
	Summary   func(title, name string, input json.RawMessage) string
	MaxSteps  int
	MaxTokens int
}

// Declined is the tool result the model gets when the user says no.
const Declined = "The user declined this action. Do not try it again unless they ask."

// ErrBadResume is returned when decisions do not match the pending turn.
var ErrBadResume = errors.New("ai: the conversation does not end with the pending tool calls")

func (l *Loop) summary(title, name string, input json.RawMessage) string {
	if l.Summary != nil {
		return l.Summary(title, name, input)
	}
	return Summarize(title, input)
}

func (l *Loop) tool(name string) (Tool, bool) {
	for _, t := range l.Tools {
		if t.Spec.Name == name {
			return t, true
		}
	}
	return Tool{}, false
}

// Run continues msgs, which must end with a user message, until the model
// answers without tools, a write tool needs confirmation, or MaxSteps.
func (l *Loop) Run(ctx context.Context, msgs []Message, sink Sink) (Result, error) {
	res := Result{Messages: Repair(msgs)}
	if len(res.Messages) == 0 || res.Messages[len(res.Messages)-1].Role != RoleUser {
		return res, errors.New("ai: the conversation must end with a user message")
	}
	specs := make([]ToolSpec, 0, len(l.Tools))
	for _, t := range l.Tools {
		specs = append(specs, t.Spec)
	}
	steps := l.MaxSteps
	if steps <= 0 {
		steps = 10
	}
	for range steps {
		resp, err := l.Provider.Converse(ctx, Request{System: l.System, Messages: res.Messages, Tools: specs, MaxTokens: l.MaxTokens}, sink.Text)
		if err != nil {
			return res, err
		}
		res.Usage.InputTokens += resp.Usage.InputTokens
		res.Usage.OutputTokens += resp.Usage.OutputTokens
		if len(resp.Message.Content) == 0 {
			resp.Message.Content = []Block{{Text: "(no answer)"}}
		}
		resp.Message.Role = RoleAssistant
		res.Messages = append(res.Messages, resp.Message)

		var uses []*ToolUse
		for _, b := range resp.Message.Content {
			if b.ToolUse != nil {
				uses = append(uses, b.ToolUse)
			}
		}
		if len(uses) == 0 {
			return res, nil
		}
		var pending Pending
		for _, u := range uses {
			t, ok := l.tool(u.Name)
			if !ok {
				pending.Results = append(pending.Results, ToolResult{ToolUseID: u.ID, Content: "unknown tool " + u.Name, IsError: true})
				continue
			}
			if t.Write && l.Confirm != nil && l.Confirm(u.Name) {
				pending.Proposals = append(pending.Proposals, Proposal{ToolUseID: u.ID, Name: u.Name, Title: t.Title, Input: u.Input, Summary: l.summary(t.Title, u.Name, u.Input)})
				res.Calls = append(res.Calls, ToolCall{Name: u.Name, Write: true, Status: "proposed"})
				sink.Tool(ToolEvent{ID: u.ID, Name: u.Name, Title: t.Title, Status: "proposed"})
				continue
			}
			pending.Results = append(pending.Results, l.run(ctx, t, u, sink, &res))
		}
		if len(pending.Proposals) > 0 {
			res.Pending = &pending
			return res, nil
		}
		res.Messages = append(res.Messages, resultMessage(pending.Results))
	}
	res.Messages = append(res.Messages, Message{Role: RoleAssistant, Content: []Block{{Text: fmt.Sprintf("I stopped after %d steps. Ask me to continue if you want me to go on.", steps)}}})
	sink.Text("\n\n" + res.Messages[len(res.Messages)-1].Content[0].Text)
	return res, nil
}

// Resume applies the user's decisions to a pending turn and runs on.
// approved maps tool use ids to true (run it) or false (decline).
func (l *Loop) Resume(ctx context.Context, msgs []Message, p Pending, approved map[string]bool, sink Sink) (Result, error) {
	res := Result{Messages: msgs}
	if len(msgs) == 0 || msgs[len(msgs)-1].Role != RoleAssistant {
		return res, ErrBadResume
	}
	last := msgs[len(msgs)-1]
	uses := map[string]*ToolUse{}
	for _, b := range last.Content {
		if b.ToolUse != nil {
			uses[b.ToolUse.ID] = b.ToolUse
		}
	}
	done := map[string]ToolResult{}
	for _, r := range p.Results {
		if _, ok := uses[r.ToolUseID]; ok {
			done[r.ToolUseID] = r
		}
	}
	for _, prop := range p.Proposals {
		u, ok := uses[prop.ToolUseID]
		if !ok {
			return res, ErrBadResume
		}
		t, ok := l.tool(u.Name)
		switch {
		case !ok:
			done[u.ID] = ToolResult{ToolUseID: u.ID, Content: "unknown tool " + u.Name, IsError: true}
		case approved[u.ID]:
			r := l.run(ctx, t, u, sink, &res)
			if !r.IsError {
				res.Calls[len(res.Calls)-1].Status = "approved"
			}
			done[u.ID] = r
		default:
			res.Calls = append(res.Calls, ToolCall{Name: u.Name, Write: t.Write, Status: "declined"})
			done[u.ID] = ToolResult{ToolUseID: u.ID, Content: Declined}
		}
	}
	var results []ToolResult
	for _, b := range last.Content {
		if b.ToolUse == nil {
			continue
		}
		r, ok := done[b.ToolUse.ID]
		if !ok {
			r = ToolResult{ToolUseID: b.ToolUse.ID, Content: "not run", IsError: true}
		}
		results = append(results, r)
	}
	res.Messages = append(res.Messages, resultMessage(results))
	next, err := l.Run(ctx, res.Messages, sink)
	next.Calls = append(res.Calls, next.Calls...)
	return next, err
}

// NotRun is the tool result for a tool call whose answer was lost, for
// example when the browser dropped the connection mid-turn.
const NotRun = "This tool call was interrupted and did not run."

// Repair makes a stored conversation valid for the model APIs. A turn that
// was cut off (a phone that went to sleep, a lost connection, a failed model
// call) leaves the history broken: two user messages in a row, or a tool call
// without its result. The Claude API refuses such a history, so every later
// turn in that conversation failed. Repair starts the conversation with a user
// message, merges messages in a row from the same role, drops tool results
// that answer no tool call, and adds a NotRun result for each tool call that
// lost its answer. Tool results come first in their message, in the order of
// the calls.
func Repair(msgs []Message) []Message {
	var out []Message
	for _, m := range msgs {
		if m.Role != RoleUser && m.Role != RoleAssistant {
			continue
		}
		if len(out) == 0 && m.Role != RoleUser {
			continue
		}
		content := append([]Block(nil), m.Content...)
		if n := len(out); n > 0 && out[n-1].Role == m.Role {
			out[n-1].Content = append(out[n-1].Content, content...)
			continue
		}
		out = append(out, Message{Role: m.Role, Content: content})
	}
	// Pair tool calls with results. Merging above can leave a user message
	// holding only stray results; dropping it can make two assistant
	// messages meet, so merge again where that happens.
	var fixed []Message
	for i := 0; i < len(out); i++ {
		m := out[i]
		if m.Role == RoleUser {
			var calls []*ToolUse
			if n := len(fixed); n > 0 {
				calls = toolUses(fixed[n-1])
			}
			m.Content = pairResults(calls, m.Content)
			if len(m.Content) == 0 {
				continue
			}
		}
		if n := len(fixed); n > 0 && fixed[n-1].Role == m.Role {
			fixed[n-1].Content = append(fixed[n-1].Content, m.Content...)
			if m.Role == RoleUser && n > 1 {
				fixed[n-1].Content = pairResults(toolUses(fixed[n-2]), fixed[n-1].Content)
			}
			continue
		}
		fixed = append(fixed, m)
	}
	// An assistant tool call followed by a user message without its result.
	for i := 0; i+1 < len(fixed); i++ {
		if fixed[i].Role == RoleAssistant {
			fixed[i+1].Content = pairResults(toolUses(fixed[i]), fixed[i+1].Content)
		}
	}
	return fixed
}

func toolUses(m Message) []*ToolUse {
	if m.Role != RoleAssistant {
		return nil
	}
	var uses []*ToolUse
	for _, b := range m.Content {
		if b.ToolUse != nil {
			uses = append(uses, b.ToolUse)
		}
	}
	return uses
}

// pairResults returns content with one result per call first, in call
// order (NotRun where none was given), then the other blocks. Results for
// other calls are dropped.
func pairResults(calls []*ToolUse, content []Block) []Block {
	given := map[string]ToolResult{}
	var rest []Block
	for _, b := range content {
		if b.ToolResult == nil {
			rest = append(rest, b)
			continue
		}
		if _, ok := given[b.ToolResult.ToolUseID]; !ok {
			given[b.ToolResult.ToolUseID] = *b.ToolResult
		}
	}
	out := make([]Block, 0, len(calls)+len(rest))
	for _, c := range calls {
		r, ok := given[c.ID]
		if !ok {
			r = ToolResult{ToolUseID: c.ID, Content: NotRun, IsError: true}
		}
		out = append(out, Block{ToolResult: &r})
	}
	return append(out, rest...)
}

func (l *Loop) run(ctx context.Context, t Tool, u *ToolUse, sink Sink, res *Result) ToolResult {
	sink.Tool(ToolEvent{ID: u.ID, Name: u.Name, Title: t.Title, Status: "running"})
	content, isErr := l.Exec(ctx, u.Name, u.Input)
	status := "done"
	if isErr {
		status = "error"
	}
	sink.Tool(ToolEvent{ID: u.ID, Name: u.Name, Title: t.Title, Status: status})
	res.Calls = append(res.Calls, ToolCall{Name: u.Name, Write: t.Write, Status: status})
	return ToolResult{ToolUseID: u.ID, Content: content, IsError: isErr}
}

func resultMessage(results []ToolResult) Message {
	m := Message{Role: RoleUser}
	for i := range results {
		m.Content = append(m.Content, Block{ToolResult: &results[i]})
	}
	return m
}

// Summarize describes a tool call in one line, such as
// `Add comment: fileId "…", text "Make this bigger"`.
func Summarize(title string, input json.RawMessage) string {
	var args map[string]any
	if json.Unmarshal(input, &args) != nil || len(args) == 0 {
		return title
	}
	order := []string{"key", "pageId", "space", "type", "title", "status", "assignee", "priority", "dueDate"}
	rank := func(k string) int {
		for i, o := range order {
			if o == k {
				return i
			}
		}
		return len(order)
	}
	keys := make([]string, 0, len(args))
	for k := range args {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if rank(keys[i]) != rank(keys[j]) {
			return rank(keys[i]) < rank(keys[j])
		}
		return keys[i] < keys[j]
	})
	var parts []string
	for _, k := range keys {
		var v string
		switch x := args[k].(type) {
		case string:
			v = fmt.Sprintf("%q", truncate(x, 80))
		default:
			b, _ := json.Marshal(x)
			v = truncate(string(b), 80)
		}
		parts = append(parts, k+" "+v)
	}
	return title + ": " + strings.Join(parts, ", ")
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}
