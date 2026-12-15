package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

// OpenAI endpoints.
const (
	OpenAIBaseURL = "https://api.openai.com/v1"
	// azureV1Path is the OpenAI-compatible path of an Azure OpenAI resource.
	azureV1Path = "/openai/v1"
)

// OpenAI calls a model through the Chat Completions API. It serves OpenAI,
// Azure OpenAI (the v1 API, where the model is the deployment name) and
// OpenAI-compatible servers such as vLLM, Ollama or LiteLLM.
type OpenAI struct {
	name    string
	baseURL string
	apiKey  string
	model   string
	azure   bool
	// legacyMaxTokens sends max_tokens, which compatible servers know,
	// instead of max_completion_tokens.
	legacyMaxTokens bool
	http            *http.Client
}

// NewOpenAI returns a provider for OpenAI or, with baseURL, an
// OpenAI-compatible server. The key may be empty for servers without one.
func NewOpenAI(apiKey, model, baseURL string) (*OpenAI, error) {
	model = strings.TrimSpace(model)
	if model == "" {
		return nil, errors.New("ai: choose a model")
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	compatible := baseURL != "" && baseURL != OpenAIBaseURL
	if baseURL == "" {
		baseURL = OpenAIBaseURL
	}
	apiKey = strings.TrimSpace(apiKey)
	if !compatible && apiKey == "" {
		return nil, errors.New("ai: set FIDMA_AI_API_KEY to use OpenAI")
	}
	return &OpenAI{name: "openai", baseURL: baseURL, apiKey: apiKey, model: model, legacyMaxTokens: compatible, http: newModelHTTPClient()}, nil
}

// NewAzureOpenAI returns a provider for an Azure OpenAI deployment through
// the v1 API. endpoint is the resource URL, such as
// https://my-resource.openai.azure.com.
func NewAzureOpenAI(apiKey, deployment, endpoint string) (*OpenAI, error) {
	deployment, endpoint = strings.TrimSpace(deployment), strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if deployment == "" || endpoint == "" {
		return nil, errors.New("ai: choose an Azure OpenAI endpoint and deployment")
	}
	if apiKey = strings.TrimSpace(apiKey); apiKey == "" {
		return nil, errors.New("ai: set FIDMA_AI_API_KEY to use Azure OpenAI")
	}
	if !strings.HasSuffix(endpoint, azureV1Path) {
		endpoint += azureV1Path
	}
	return &OpenAI{name: "azure-openai", baseURL: endpoint, apiKey: apiKey, model: deployment, azure: true, http: newModelHTTPClient()}, nil
}

func newModelHTTPClient() *http.Client {
	// No overall timeout: answers stream for as long as the model writes.
	// The request context bounds the call.
	return &http.Client{Transport: &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 2 * time.Minute,
		IdleConnTimeout:       90 * time.Second,
	}}
}

// Name implements Provider.
func (o *OpenAI) Name() string { return o.name }

// Model implements Provider.
func (o *OpenAI) Model() string { return o.model }

type oaMessage struct {
	Role       string       `json:"role"`
	Content    *string      `json:"content"`
	ToolCalls  []oaToolCall `json:"tool_calls,omitempty"`
	ToolCallID string       `json:"tool_call_id,omitempty"`
}

type oaToolCall struct {
	Index    *int   `json:"index,omitempty"`
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string `json:"name,omitempty"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type oaTool struct {
	Type     string `json:"type"`
	Function struct {
		Name        string         `json:"name"`
		Description string         `json:"description,omitempty"`
		Parameters  map[string]any `json:"parameters"`
	} `json:"function"`
}

type oaRequest struct {
	Model               string         `json:"model"`
	Messages            []oaMessage    `json:"messages"`
	Tools               []oaTool       `json:"tools,omitempty"`
	Stream              bool           `json:"stream"`
	StreamOptions       map[string]any `json:"stream_options,omitempty"`
	MaxTokens           int            `json:"max_tokens,omitempty"`
	MaxCompletionTokens int            `json:"max_completion_tokens,omitempty"`
}

type oaChunk struct {
	Choices []struct {
		Delta struct {
			Content   string       `json:"content"`
			ToolCalls []oaToolCall `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func strPtr(s string) *string { return &s }

// toOpenAIMessages maps the conversation to chat messages. Tool results
// become "tool" messages, which must follow the assistant's tool calls.
func toOpenAIMessages(system string, msgs []Message) []oaMessage {
	var out []oaMessage
	if system != "" {
		out = append(out, oaMessage{Role: "system", Content: strPtr(system)})
	}
	for _, m := range msgs {
		var text []string
		if m.Role == RoleAssistant {
			am := oaMessage{Role: "assistant"}
			for _, b := range m.Content {
				switch {
				case b.ToolUse != nil:
					tc := oaToolCall{ID: b.ToolUse.ID, Type: "function"}
					tc.Function.Name = b.ToolUse.Name
					tc.Function.Arguments = string(b.ToolUse.Input)
					if tc.Function.Arguments == "" {
						tc.Function.Arguments = "{}"
					}
					am.ToolCalls = append(am.ToolCalls, tc)
				case b.Text != "":
					text = append(text, b.Text)
				}
			}
			if len(text) > 0 || len(am.ToolCalls) == 0 {
				am.Content = strPtr(strings.Join(text, "\n\n"))
			}
			out = append(out, am)
			continue
		}
		for _, b := range m.Content {
			switch {
			case b.ToolResult != nil:
				content := b.ToolResult.Content
				if b.ToolResult.IsError {
					content = "Error: " + content
				}
				out = append(out, oaMessage{Role: "tool", ToolCallID: b.ToolResult.ToolUseID, Content: strPtr(content)})
			case b.Text != "":
				text = append(text, b.Text)
			}
		}
		if len(text) > 0 {
			out = append(out, oaMessage{Role: "user", Content: strPtr(strings.Join(text, "\n\n"))})
		}
	}
	return out
}

// Converse implements Provider with a streaming chat completion.
func (o *OpenAI) Converse(ctx context.Context, req Request, onText func(string)) (Response, error) {
	body := oaRequest{Model: o.model, Messages: toOpenAIMessages(req.System, req.Messages), Stream: true,
		StreamOptions: map[string]any{"include_usage": true}}
	if req.MaxTokens > 0 {
		if o.legacyMaxTokens {
			body.MaxTokens = req.MaxTokens
		} else {
			body.MaxCompletionTokens = req.MaxTokens
		}
	}
	for _, t := range req.Tools {
		var tool oaTool
		tool.Type = "function"
		tool.Function.Name, tool.Function.Description, tool.Function.Parameters = t.Name, t.Description, t.Schema
		body.Tools = append(body.Tools, tool)
	}
	b, err := json.Marshal(body)
	if err != nil {
		return Response{}, err
	}
	hr, err := http.NewRequestWithContext(ctx, http.MethodPost, o.baseURL+"/chat/completions", bytes.NewReader(b))
	if err != nil {
		return Response{}, err
	}
	hr.Header.Set("Content-Type", "application/json")
	hr.Header.Set("Accept", "text/event-stream")
	if o.apiKey != "" {
		hr.Header.Set("Authorization", "Bearer "+o.apiKey)
		if o.azure {
			hr.Header.Set("api-key", o.apiKey)
		}
	}
	res, err := o.http.Do(hr)
	if err != nil {
		return Response{}, fmt.Errorf("%s: %w", o.name, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return Response{}, fmt.Errorf("%s: %s: %s", o.name, res.Status, apiErrorMessage(msg))
	}
	return o.read(res.Body, onText)
}

func apiErrorMessage(body []byte) string {
	var e struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &e) == nil && e.Error.Message != "" {
		return e.Error.Message
	}
	return strings.TrimSpace(string(body))
}

// read collects a server-sent event stream of chat completion chunks.
func (o *OpenAI) read(r io.Reader, onText func(string)) (Response, error) {
	resp := Response{Message: Message{Role: RoleAssistant}}
	var text strings.Builder
	type call struct {
		id, name string
		args     strings.Builder
	}
	calls := map[int]*call{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := sc.Text()
		data, ok := strings.CutPrefix(line, "data:")
		if !ok {
			continue
		}
		data = strings.TrimSpace(data)
		if data == "[DONE]" {
			break
		}
		var ch oaChunk
		if err := json.Unmarshal([]byte(data), &ch); err != nil {
			return Response{}, fmt.Errorf("%s: bad stream chunk: %w", o.name, err)
		}
		if ch.Error != nil {
			return Response{}, fmt.Errorf("%s: %s", o.name, ch.Error.Message)
		}
		if ch.Usage != nil {
			resp.Usage = Usage{InputTokens: ch.Usage.PromptTokens, OutputTokens: ch.Usage.CompletionTokens}
		}
		for _, c := range ch.Choices {
			if c.Delta.Content != "" {
				text.WriteString(c.Delta.Content)
				if onText != nil {
					onText(c.Delta.Content)
				}
			}
			for i, tc := range c.Delta.ToolCalls {
				idx := i
				if tc.Index != nil {
					idx = *tc.Index
				}
				cur, ok := calls[idx]
				if !ok {
					cur = &call{}
					calls[idx] = cur
				}
				if tc.ID != "" {
					cur.id = tc.ID
				}
				if tc.Function.Name != "" {
					cur.name = tc.Function.Name
				}
				cur.args.WriteString(tc.Function.Arguments)
			}
			if c.FinishReason != "" {
				resp.StopReason = openAIStopReason(c.FinishReason)
			}
		}
	}
	if err := sc.Err(); err != nil {
		return Response{}, fmt.Errorf("%s: %w", o.name, err)
	}
	if text.Len() > 0 {
		resp.Message.Content = append(resp.Message.Content, Block{Text: text.String()})
	}
	idxs := make([]int, 0, len(calls))
	for i := range calls {
		idxs = append(idxs, i)
	}
	sort.Ints(idxs)
	for n, i := range idxs {
		c := calls[i]
		input := json.RawMessage(c.args.String())
		if len(input) == 0 || !json.Valid(input) {
			input = json.RawMessage("{}")
		}
		if c.id == "" {
			c.id = fmt.Sprintf("call_%d", n)
		}
		resp.Message.Content = append(resp.Message.Content, Block{ToolUse: &ToolUse{ID: c.id, Name: c.name, Input: input}})
	}
	if len(calls) > 0 && resp.StopReason == "end_turn" {
		resp.StopReason = "tool_use"
	}
	return resp, nil
}

func openAIStopReason(r string) string {
	switch r {
	case "stop":
		return "end_turn"
	case "tool_calls", "function_call":
		return "tool_use"
	case "length":
		return "max_tokens"
	}
	return r
}
