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

func TestAnthropicConverse(t *testing.T) {
	var body map[string]any
	var key string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key = strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ") + r.Header.Get("X-Api-Key")
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &body)
		w.Header().Set("Content-Type", "text/event-stream")
		events := []string{
			`{"type":"message_start","message":{"id":"m1","type":"message","role":"assistant","model":"claude-opus-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":20,"output_tokens":1}}}`,
			`{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Need the item."}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig1"}}`,
			`{"type":"content_block_stop","index":0}`,
			`{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`,
			`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Checking "}}`,
			`{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"now."}}`,
			`{"type":"content_block_stop","index":1}`,
			`{"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu1","name":"get_item","input":{}}}`,
			`{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"key\":\"P-1\"}"}}`,
			`{"type":"content_block_stop","index":2}`,
			`{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":30}}`,
			`{"type":"message_stop"}`,
		}
		for _, e := range events {
			var head struct{ Type string }
			_ = json.Unmarshal([]byte(e), &head)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", head.Type, e)
		}
	}))
	defer srv.Close()

	p, err := NewAnthropic("sk-test", "", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	if p.Model() != DefaultAnthropicModel {
		t.Fatalf("model %q", p.Model())
	}
	var streamed strings.Builder
	resp, err := p.Converse(context.Background(), Request{
		System:    "sys",
		MaxTokens: 1000,
		Messages: []Message{
			{Role: RoleUser, Content: []Block{{Text: "hi"}}},
			{Role: RoleAssistant, Content: []Block{
				{Thinking: &Thinking{Provider: "anthropic", Text: "t", Signature: "s"}},
				{Thinking: &Thinking{Provider: "bedrock", Text: "skip me"}},
				{ToolUse: &ToolUse{ID: "a", Name: "search", Input: json.RawMessage(`{"q":"x"}`)}},
			}},
			{Role: RoleUser, Content: []Block{{ToolResult: &ToolResult{ToolUseID: "a", Content: "none"}}}},
		},
		Tools: []ToolSpec{{Name: "get_item", Description: "Get an item", Schema: map[string]any{
			"type": "object", "properties": map[string]any{"key": map[string]any{"type": "string"}}, "required": []string{"key"}, "additionalProperties": false,
		}}},
	}, func(s string) { streamed.WriteString(s) })
	if err != nil {
		t.Fatal(err)
	}
	if key != "sk-test" || body["model"] != DefaultAnthropicModel || body["max_tokens"] != float64(minAnthropicTokens) || body["stream"] != true {
		t.Fatalf("request: %q %v", key, body)
	}
	msgs := body["messages"].([]any)
	asst := msgs[1].(map[string]any)["content"].([]any)
	if len(asst) != 2 || asst[0].(map[string]any)["type"] != "thinking" || asst[0].(map[string]any)["signature"] != "s" {
		t.Fatalf("assistant blocks: %v", asst)
	}
	tool := body["tools"].([]any)[0].(map[string]any)["input_schema"].(map[string]any)
	if tool["type"] != "object" || tool["additionalProperties"] != false || len(tool["required"].([]any)) != 1 {
		t.Fatalf("schema: %v", tool)
	}
	if streamed.String() != "Checking now." || resp.StopReason != "tool_use" || resp.Usage.InputTokens != 20 || resp.Usage.OutputTokens != 30 {
		t.Fatalf("resp: %q %+v", streamed.String(), resp)
	}
	c := resp.Message.Content
	if len(c) != 3 || c[0].Thinking == nil || c[0].Thinking.Signature != "sig1" || c[0].Thinking.Provider != "anthropic" ||
		c[1].Text != "Checking now." || c[2].ToolUse == nil || string(c[2].ToolUse.Input) != `{"key":"P-1"}` {
		t.Fatalf("content: %+v", c)
	}
	if _, err := NewAnthropic("", "", ""); err == nil {
		t.Fatal("missing key accepted")
	}
}
