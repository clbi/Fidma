package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
)

// DefaultAnthropicModel is used when no model is chosen.
const DefaultAnthropicModel = "claude-opus-5-5"

// minAnthropicTokens leaves room for thinking, which counts against
// max_tokens and is always on for current Claude models.
const minAnthropicTokens = 16000

// Anthropic calls Claude through the Claude API with the official SDK.
type Anthropic struct {
	client anthropic.Client
	model  string
}

// NewAnthropic returns a provider for model. baseURL is optional, for a
// gateway in front of the Claude API.
func NewAnthropic(apiKey, model, baseURL string) (*Anthropic, error) {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return nil, errors.New("ai: set FIDMA_AI_API_KEY to use the Claude API")
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = DefaultAnthropicModel
	}
	opts := []option.RequestOption{option.WithAPIKey(apiKey)}
	if baseURL = strings.TrimSpace(baseURL); baseURL != "" {
		opts = append(opts, option.WithBaseURL(baseURL))
	}
	return &Anthropic{client: anthropic.NewClient(opts...), model: model}, nil
}

// Name implements Provider.
func (a *Anthropic) Name() string { return "anthropic" }

// Model implements Provider.
func (a *Anthropic) Model() string { return a.model }

// Converse implements Provider with a streaming Messages request.
func (a *Anthropic) Converse(ctx context.Context, req Request, onText func(string)) (Response, error) {
	params, err := a.params(req)
	if err != nil {
		return Response{}, err
	}
	stream := a.client.Messages.NewStreaming(ctx, params)
	defer stream.Close()
	msg := anthropic.Message{}
	for stream.Next() {
		ev := stream.Current()
		if err := msg.Accumulate(ev); err != nil {
			return Response{}, fmt.Errorf("anthropic: %w", err)
		}
		if d, ok := ev.AsAny().(anthropic.ContentBlockDeltaEvent); ok && onText != nil {
			if t, ok := d.Delta.AsAny().(anthropic.TextDelta); ok {
				onText(t.Text)
			}
		}
	}
	if err := stream.Err(); err != nil {
		return Response{}, fmt.Errorf("anthropic: %w", err)
	}
	return fromAnthropicMessage(msg), nil
}

func (a *Anthropic) params(req Request) (anthropic.MessageNewParams, error) {
	maxTokens := max(req.MaxTokens, minAnthropicTokens)
	p := anthropic.MessageNewParams{Model: anthropic.Model(a.model), MaxTokens: int64(maxTokens)}
	if req.System != "" {
		p.System = []anthropic.TextBlockParam{{Text: req.System}}
	}
	for _, t := range req.Tools {
		tool := anthropic.ToolParam{Name: t.Name, Description: anthropic.String(t.Description), InputSchema: anthropicSchema(t.Schema)}
		p.Tools = append(p.Tools, anthropic.ToolUnionParam{OfTool: &tool})
	}
	for _, m := range req.Messages {
		var blocks []anthropic.ContentBlockParamUnion
		for _, b := range m.Content {
			switch {
			case b.Thinking != nil:
				if b.Thinking.Provider != "anthropic" {
					continue
				}
				if b.Thinking.Redacted != "" {
					blocks = append(blocks, anthropic.NewRedactedThinkingBlock(b.Thinking.Redacted))
				} else {
					blocks = append(blocks, anthropic.NewThinkingBlock(b.Thinking.Signature, b.Thinking.Text))
				}
			case b.ToolUse != nil:
				var input any = map[string]any{}
				if len(b.ToolUse.Input) > 0 {
					if err := json.Unmarshal(b.ToolUse.Input, &input); err != nil {
						return p, fmt.Errorf("ai: tool input: %w", err)
					}
				}
				blocks = append(blocks, anthropic.NewToolUseBlock(b.ToolUse.ID, input, b.ToolUse.Name))
			case b.ToolResult != nil:
				blocks = append(blocks, anthropic.NewToolResultBlock(b.ToolResult.ToolUseID, b.ToolResult.Content, b.ToolResult.IsError))
			case b.Text != "":
				blocks = append(blocks, anthropic.NewTextBlock(b.Text))
			}
		}
		if len(blocks) == 0 {
			return p, errors.New("ai: empty message")
		}
		if m.Role == RoleAssistant {
			p.Messages = append(p.Messages, anthropic.NewAssistantMessage(blocks...))
		} else {
			p.Messages = append(p.Messages, anthropic.NewUserMessage(blocks...))
		}
	}
	return p, nil
}

// anthropicSchema turns a JSON schema object into the SDK's input schema.
func anthropicSchema(s map[string]any) anthropic.ToolInputSchemaParam {
	out := anthropic.ToolInputSchemaParam{Properties: map[string]any{}}
	for k, v := range s {
		switch k {
		case "type":
		case "properties":
			out.Properties = v
		case "required":
			switch r := v.(type) {
			case []string:
				out.Required = r
			case []any:
				for _, x := range r {
					if s, ok := x.(string); ok {
						out.Required = append(out.Required, s)
					}
				}
			}
		default:
			if out.ExtraFields == nil {
				out.ExtraFields = map[string]any{}
			}
			out.ExtraFields[k] = v
		}
	}
	return out
}

func fromAnthropicMessage(msg anthropic.Message) Response {
	resp := Response{
		Message:    Message{Role: RoleAssistant},
		StopReason: string(msg.StopReason),
		Usage:      Usage{InputTokens: int(msg.Usage.InputTokens), OutputTokens: int(msg.Usage.OutputTokens)},
	}
	for _, block := range msg.Content {
		switch b := block.AsAny().(type) {
		case anthropic.TextBlock:
			if b.Text != "" {
				resp.Message.Content = append(resp.Message.Content, Block{Text: b.Text})
			}
		case anthropic.ThinkingBlock:
			resp.Message.Content = append(resp.Message.Content, Block{Thinking: &Thinking{Provider: "anthropic", Text: b.Thinking, Signature: b.Signature}})
		case anthropic.RedactedThinkingBlock:
			resp.Message.Content = append(resp.Message.Content, Block{Thinking: &Thinking{Provider: "anthropic", Redacted: b.Data}})
		case anthropic.ToolUseBlock:
			input := b.Input
			if len(input) == 0 || !json.Valid(input) {
				input = json.RawMessage("{}")
			}
			resp.Message.Content = append(resp.Message.Content, Block{ToolUse: &ToolUse{ID: b.ID, Name: b.Name, Input: input}})
		}
	}
	if msg.StopReason == anthropic.StopReasonRefusal && !hasText(resp.Message) {
		resp.Message.Content = append(resp.Message.Content, Block{Text: "The model declined to answer this request."})
	}
	return resp
}

func hasText(m Message) bool {
	for _, b := range m.Content {
		if b.Text != "" {
			return true
		}
	}
	return false
}
