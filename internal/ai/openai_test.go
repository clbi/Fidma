package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestToOpenAIMessages(t *testing.T) {
	got := toOpenAIMessages("sys", []Message{
		{Role: RoleUser, Content: []Block{{Text: "find P-1"}}},
		{Role: RoleAssistant, Content: []Block{
			{Thinking: &Thinking{Provider: "anthropic", Text: "hmm"}},
			{Text: "Looking"},
			{ToolUse: &ToolUse{ID: "c1", Name: "get_item", Input: json.RawMessage(`{"key":"P-1"}`)}},
		}},
		{Role: RoleUser, Content: []Block{{ToolResult: &ToolResult{ToolUseID: "c1", Content: "nope", IsError: true}}, {Text: "and?"}}},
	})
	b, _ := json.Marshal(got)
	want := `[{"role":"system","content":"sys"},{"role":"user","content":"find P-1"},` +
		`{"role":"assistant","content":"Looking","tool_calls":[{"id":"c1","type":"function","function":{"name":"get_item","arguments":"{\"key\":\"P-1\"}"}}]},` +
		`{"role":"tool","content":"Error: nope","tool_call_id":"c1"},{"role":"user","content":"and?"}]`
	if string(b) != want {
		t.Fatalf("got  %s\nwant %s", b, want)
	}
}

func sse(w http.ResponseWriter, chunks ...string) {
	w.Header().Set("Content-Type", "text/event-stream")
	for _, c := range chunks {
		fmt.Fprintf(w, "data: %s\n\n", c)
	}
	fmt.Fprint(w, "data: [DONE]\n\n")
}

func TestOpenAIConverse(t *testing.T) {
	var body map[string]any
	var auth, apiKey, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, auth, apiKey = r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("api-key")
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &body)
		sse(w,
			`{"choices":[{"delta":{"role":"assistant","content":"Let me "}}]}`,
			`{"choices":[{"delta":{"content":"check."}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"get_item","arguments":""}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"key\":"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"P-1\"}"}}]}}]}`,
			`{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`,
			`{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":7}}`,
		)
	}))
	defer srv.Close()

	p, err := NewAzureOpenAI("secret", "gpt-dep", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	var streamed strings.Builder
	resp, err := p.Converse(context.Background(), Request{
		System: "sys", MaxTokens: 100,
		Messages: []Message{{Role: RoleUser, Content: []Block{{Text: "hi"}}}},
		Tools:    []ToolSpec{{Name: "get_item", Description: "Get", Schema: map[string]any{"type": "object"}}},
	}, func(s string) { streamed.WriteString(s) })
	if err != nil {
		t.Fatal(err)
	}
	if path != "/openai/v1/chat/completions" || auth != "Bearer secret" || apiKey != "secret" {
		t.Fatalf("request: %s %q %q", path, auth, apiKey)
	}
	if body["model"] != "gpt-dep" || body["max_completion_tokens"] != float64(100) || body["stream"] != true {
		t.Fatalf("body: %v", body)
	}
	if streamed.String() != "Let me check." || resp.StopReason != "tool_use" || resp.Usage.InputTokens != 12 || resp.Usage.OutputTokens != 7 {
		t.Fatalf("resp: %q %+v", streamed.String(), resp)
	}
	c := resp.Message.Content
	if len(c) != 2 || c[0].Text != "Let me check." || c[1].ToolUse == nil || c[1].ToolUse.ID != "call_a" || string(c[1].ToolUse.Input) != `{"key":"P-1"}` {
		t.Fatalf("content: %+v", c)
	}
}

func TestOpenAICompatibleAndErrors(t *testing.T) {
	var body map[string]any
	fail := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":{"message":"model not found"}}`)
			return
		}
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &body)
		if r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected auth header")
		}
		sse(w, `{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}`)
	}))
	defer srv.Close()

	p, err := NewOpenAI("", "llama3", srv.URL+"/v1/")
	if err != nil {
		t.Fatal(err)
	}
	resp, err := p.Converse(context.Background(), Request{MaxTokens: 50, Messages: []Message{{Role: RoleUser, Content: []Block{{Text: "hi"}}}}}, nil)
	if err != nil || resp.StopReason != "end_turn" || resp.Message.Content[0].Text != "ok" || body["max_tokens"] != float64(50) {
		t.Fatalf("%v %+v %v", err, resp, body)
	}
	fail = true
	if _, err := p.Converse(context.Background(), Request{Messages: []Message{{Role: RoleUser, Content: []Block{{Text: "hi"}}}}}, nil); err == nil || !strings.Contains(err.Error(), "model not found") {
		t.Fatalf("error: %v", err)
	}
	if _, err := NewOpenAI("", "gpt", ""); err == nil {
		t.Fatal("OpenAI without a key accepted")
	}
	if _, err := NewAzureOpenAI("k", "", "https://x.openai.azure.com"); err == nil {
		t.Fatal("Azure without a deployment accepted")
	}
}
