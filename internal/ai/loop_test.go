package ai

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// script is a fake provider that answers with the next scripted message.
type script struct {
	turns []Message
	seen  []Request
}

func (s *script) Name() string  { return "fake" }
func (s *script) Model() string { return "fake-1" }
func (s *script) Converse(_ context.Context, req Request, onText func(string)) (Response, error) {
	s.seen = append(s.seen, req)
	m := s.turns[0]
	s.turns = s.turns[1:]
	for _, b := range m.Content {
		if b.Text != "" && onText != nil {
			onText(b.Text)
		}
	}
	stop := "end_turn"
	for _, b := range m.Content {
		if b.ToolUse != nil {
			stop = "tool_use"
		}
	}
	return Response{Message: m, StopReason: stop, Usage: Usage{InputTokens: 10, OutputTokens: 5}}, nil
}

type recorder struct {
	text  strings.Builder
	tools []ToolEvent
}

func (r *recorder) Text(d string)    { r.text.WriteString(d) }
func (r *recorder) Tool(e ToolEvent) { r.tools = append(r.tools, e) }

func use(id, name, input string) Block {
	return Block{ToolUse: &ToolUse{ID: id, Name: name, Input: json.RawMessage(input)}}
}

func TestLoopRunsReadToolsAndProposesWrites(t *testing.T) {
	p := &script{turns: []Message{
		{Role: RoleAssistant, Content: []Block{{Text: "Looking."}, use("1", "get_item", `{"key":"P-1"}`)}},
		{Role: RoleAssistant, Content: []Block{use("2", "get_item", `{"key":"P-2"}`), use("3", "create_item", `{"space":"P","title":"Fix it"}`)}},
		{Role: RoleAssistant, Content: []Block{{Text: "Created P-3."}}},
	}}
	var ran []string
	l := &Loop{
		Provider: p,
		Tools: []Tool{
			{Spec: ToolSpec{Name: "get_item"}, Title: "Get item"},
			{Spec: ToolSpec{Name: "create_item"}, Title: "Create item", Write: true},
		},
		Exec: func(_ context.Context, name string, input json.RawMessage) (string, bool) {
			ran = append(ran, name+string(input))
			return `{"ok":true}`, false
		},
		Confirm: func(string) bool { return true },
	}
	rec := &recorder{}
	res, err := l.Run(context.Background(), []Message{{Role: RoleUser, Content: []Block{{Text: "Make a bug"}}}}, rec)
	if err != nil || res.Pending == nil || len(res.Pending.Proposals) != 1 || len(res.Pending.Results) != 1 || len(ran) != 2 {
		t.Fatalf("run: %v %+v %v", err, res.Pending, ran)
	}
	if s := res.Pending.Proposals[0].Summary; s != `Create item: space "P", title "Fix it"` {
		t.Fatalf("summary: %s", s)
	}
	if res.Usage.InputTokens != 20 || len(res.Messages) != 4 {
		t.Fatalf("usage %+v, %d messages", res.Usage, len(res.Messages))
	}

	// Approving runs the write and continues; results keep the order of the tool uses.
	res, err = l.Resume(context.Background(), res.Messages, *res.Pending, map[string]bool{"3": true}, rec)
	if err != nil || res.Pending != nil || len(ran) != 3 || rec.text.String() != "Looking.Created P-3." {
		t.Fatalf("resume: %v %v %q", err, ran, rec.text.String())
	}
	results := res.Messages[4].Content
	if len(results) != 2 || results[0].ToolResult.ToolUseID != "2" || results[1].ToolResult.ToolUseID != "3" {
		t.Fatalf("results: %+v", results)
	}
	if len(res.Calls) != 1 || res.Calls[0].Status != "approved" {
		t.Fatalf("calls: %+v", res.Calls)
	}
}

func TestLoopDecline(t *testing.T) {
	p := &script{turns: []Message{
		{Role: RoleAssistant, Content: []Block{use("1", "create_item", `{}`)}},
		{Role: RoleAssistant, Content: []Block{{Text: "OK, I won't."}}},
	}}
	l := &Loop{Provider: p, Tools: []Tool{{Spec: ToolSpec{Name: "create_item"}, Write: true}},
		Exec: func(context.Context, string, json.RawMessage) (string, bool) {
			t.Fatal("ran a declined tool")
			return "", false
		},
		Confirm: func(string) bool { return true }}
	res, _ := l.Run(context.Background(), []Message{{Role: RoleUser, Content: []Block{{Text: "x"}}}}, &recorder{})
	res, err := l.Resume(context.Background(), res.Messages, *res.Pending, nil, &recorder{})
	if err != nil || res.Messages[2].Content[0].ToolResult.Content != Declined || res.Calls[0].Status != "declined" {
		t.Fatalf("decline: %v %+v", err, res.Messages)
	}
	// Resuming with a proposal the conversation does not contain fails.
	if _, err := l.Resume(context.Background(), res.Messages, Pending{Proposals: []Proposal{{ToolUseID: "9"}}}, nil, &recorder{}); err != ErrBadResume {
		t.Fatalf("bad resume: %v", err)
	}
}

func TestLoopAutoApplyAndStepLimit(t *testing.T) {
	var turns []Message
	for range 3 {
		turns = append(turns, Message{Role: RoleAssistant, Content: []Block{use("x", "create_item", `{}`)}})
	}
	p := &script{turns: turns}
	n := 0
	l := &Loop{Provider: p, MaxSteps: 2, Tools: []Tool{{Spec: ToolSpec{Name: "create_item"}, Write: true}},
		Exec:    func(context.Context, string, json.RawMessage) (string, bool) { n++; return "ok", false },
		Confirm: func(string) bool { return false }}
	res, err := l.Run(context.Background(), []Message{{Role: RoleUser, Content: []Block{{Text: "x"}}}}, &recorder{})
	last := res.Messages[len(res.Messages)-1]
	if err != nil || n != 2 || res.Pending != nil || last.Role != RoleAssistant || !strings.Contains(last.Content[0].Text, "stopped after 2 steps") {
		t.Fatalf("limit: %v %d %+v", err, n, last)
	}
}

func text(role, s string) Message { return Message{Role: role, Content: []Block{{Text: s}}} }

// A turn cut off on a phone left two user messages in a row, and every
// later turn in that chat failed (2026-12-15).
func TestRunRepairsInterruptedHistory(t *testing.T) {
	p := &script{turns: []Message{{Role: RoleAssistant, Content: []Block{{Text: "PROD-7 is the worst."}}}}}
	l := &Loop{Provider: p, Tools: []Tool{{Spec: ToolSpec{Name: "list_risks"}}}}
	res, err := l.Run(context.Background(), []Message{
		text(RoleUser, "Hi"),
		{Role: RoleAssistant, Content: []Block{{Text: "Looking."}, use("1", "list_risks", `{}`)}},
		text(RoleUser, "Tell me about the christmas party risk"),
		text(RoleUser, "Ge mig den allvarligaste risken"),
	}, &recorder{})
	if err != nil {
		t.Fatal(err)
	}
	sent := p.seen[0].Messages
	if len(sent) != 3 || sent[0].Role != RoleUser || sent[1].Role != RoleAssistant || sent[2].Role != RoleUser {
		t.Fatalf("sent %+v", sent)
	}
	c := sent[2].Content
	if len(c) != 3 || c[0].ToolResult == nil || c[0].ToolResult.ToolUseID != "1" || !c[0].ToolResult.IsError ||
		c[1].Text != "Tell me about the christmas party risk" || c[2].Text != "Ge mig den allvarligaste risken" {
		t.Fatalf("last user message %+v", c)
	}
	if len(res.Messages) != 4 {
		t.Fatalf("history returned to the client: %d messages", len(res.Messages))
	}
}

func TestRepair(t *testing.T) {
	result := func(id string) Block { return Block{ToolResult: &ToolResult{ToolUseID: id, Content: "ok"}} }
	got := Repair([]Message{
		text(RoleAssistant, "stray start"),
		text(RoleUser, "a"),
		{Role: RoleAssistant, Content: []Block{use("1", "x", `{}`), use("2", "x", `{}`)}},
		{Role: RoleUser, Content: []Block{result("2"), result("9")}},
		{Role: RoleUser, Content: []Block{result("1")}},
		text(RoleAssistant, "done"),
		{Role: RoleUser, Content: []Block{result("7")}},
		text(RoleAssistant, "more"),
		text(RoleUser, "b"),
	})
	if len(got) != 5 {
		t.Fatalf("got %d messages: %+v", len(got), got)
	}
	c := got[2].Content
	if len(c) != 2 || c[0].ToolResult.ToolUseID != "1" || c[0].ToolResult.Content != "ok" || c[1].ToolResult.ToolUseID != "2" {
		t.Fatalf("results %+v", c)
	}
	if a := got[3]; a.Role != RoleAssistant || len(a.Content) != 2 || a.Content[1].Text != "more" {
		t.Fatalf("merged assistant %+v", a)
	}
	if got[4].Content[0].Text != "b" {
		t.Fatalf("last %+v", got[4])
	}
	// A valid conversation is unchanged.
	ok := []Message{text(RoleUser, "a"), {Role: RoleAssistant, Content: []Block{use("1", "x", `{}`)}}, {Role: RoleUser, Content: []Block{result("1")}}, text(RoleAssistant, "b")}
	if b1, b2 := mustJSON(t, Repair(ok)), mustJSON(t, ok); b1 != b2 {
		t.Fatalf("changed valid history:\n%s\n%s", b1, b2)
	}
}

func mustJSON(t *testing.T, v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
