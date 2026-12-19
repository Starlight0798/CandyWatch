package probe

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
)

// Accounting and public response metadata may arrive in separate stream events.
type accounting struct {
	Model             string `json:"model"`
	ID                string `json:"id"`
	SystemFingerprint string `json:"system_fingerprint"`
	ServiceTier       string `json:"service_tier"`
	IncompleteDetails struct {
		Reason string `json:"reason"`
	} `json:"incomplete_details"`
	Usage struct {
		Prompt     *int `json:"prompt_tokens"`
		Completion *int `json:"completion_tokens"`
		Details    struct {
			Reasoning *int `json:"reasoning_tokens"`
		} `json:"completion_tokens_details"`
		PromptDetails tokenDetails `json:"prompt_tokens_details"`
		InputDetails  tokenDetails `json:"input_tokens_details"`

		ServiceTier string `json:"service_tier"`
		Input       *int   `json:"input_tokens"`
		CacheRead   *int   `json:"cache_read_input_tokens"`
		CacheCreate *int   `json:"cache_creation_input_tokens"`
		Output      *int   `json:"output_tokens"`
		Breakdown   struct {
			Reasoning *int `json:"reasoning_tokens"`
			Thinking  *int `json:"thinking_tokens"`
		} `json:"output_tokens_details"`
	} `json:"usage"`
	ResponseID   string `json:"responseId"`
	ModelVersion string `json:"modelVersion"`
	Metadata     struct {
		Prompt     *int `json:"promptTokenCount"`
		Cached     *int `json:"cachedContentTokenCount"`
		Candidates *int `json:"candidatesTokenCount"`
		Thoughts   *int `json:"thoughtsTokenCount"`
	} `json:"usageMetadata"`
	PromptFeedback struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
}

type wireResponse struct {
	accounting
	Error   *json.RawMessage `json:"error"`
	Choices []struct {
		Index int `json:"index"`
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
		Message      struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`

	Status string `json:"status"`
	Output []struct {
		Type    string `json:"type"`
		Content []part `json:"content"`
	} `json:"output"`

	StopReason string `json:"stop_reason"`
	Content    []part `json:"content"`

	Candidates []struct {
		Index        int    `json:"index"`
		FinishReason string `json:"finishReason"`
		Content      struct {
			Parts []part `json:"parts"`
		} `json:"content"`
	} `json:"candidates"`
}

type tokenDetails struct {
	Cached *int `json:"cached_tokens"`
}

type part struct {
	Type    string `json:"type"`
	Text    string `json:"text"`
	Thought bool   `json:"thought"`
}

func decode(protocol string, data []byte) Result {
	invalid := Result{Status: "error", Error: "invalid API response"}
	var w wireResponse
	if json.Unmarshal(data, &w) != nil {
		return invalid
	}
	if w.Error != nil || w.Status == "failed" {
		return Result{Status: "error", Error: describeError("API reported an error", w.Error)}
	}
	var text strings.Builder
	var finish string
	switch protocol {
	case "chat":
		if len(w.Choices) == 0 || w.Choices[0].FinishReason == "" {
			return invalid
		}
		choice := w.Choices[0]
		finish = choice.FinishReason
		text.WriteString(choice.Message.Content)
	case "responses":
		if w.Status != "completed" && w.Status != "incomplete" {
			return invalid
		}
		finish = w.Status
		for _, item := range w.Output {
			if item.Type == "message" {
				for _, p := range item.Content {
					if p.Type == "output_text" {
						text.WriteString(p.Text)
					}
				}
			}
		}
	case "anthropic":
		if w.StopReason == "" {
			return invalid
		}
		finish = w.StopReason
		for _, p := range w.Content {
			if p.Type == "text" {
				text.WriteString(p.Text)
			}
		}
	case "gemini":
		if len(w.Candidates) == 0 {
			if w.PromptFeedback.BlockReason == "" {
				return invalid
			}
			break
		}
		candidate := w.Candidates[0]
		finish = candidate.FinishReason
		for _, p := range candidate.Content.Parts {
			if !p.Thought {
				text.WriteString(p.Text)
			}
		}
	}
	return w.result(protocol, text.String(), finish, true)
}

func (w *accounting) result(protocol, text, finish string, ended bool) Result {
	var complete bool
	invalid := Result{Status: "error", Error: "invalid API response"}
	r := Result{
		ReturnedModel: w.Model, Text: text, FinishReason: finish,
		ResponseID: w.ID, SystemFingerprint: w.SystemFingerprint, ServiceTier: w.ServiceTier,
	}
	switch protocol {
	case "chat":
		complete = finish == "stop"
		r.Input, r.Output, r.Reasoning = w.Usage.Prompt, w.Usage.Completion, w.Usage.Details.Reasoning
		r.Cached = w.Usage.PromptDetails.Cached
	case "responses":
		complete = finish == "completed"
		if finish == "incomplete" && w.IncompleteDetails.Reason != "" {
			r.FinishReason = w.IncompleteDetails.Reason
		}
		r.Input, r.Output, r.Reasoning = w.Usage.Input, w.Usage.Output, w.Usage.Breakdown.Reasoning
		r.Cached = w.Usage.InputDetails.Cached
	case "anthropic":
		complete = finish == "end_turn" || finish == "stop_sequence"
		r.Input = sumTokens(w.Usage.Input, w.Usage.CacheRead, w.Usage.CacheCreate)
		r.Cached = w.Usage.CacheRead
		r.CacheWrite = w.Usage.CacheCreate
		if w.Usage.ServiceTier != "" {
			r.ServiceTier = w.Usage.ServiceTier
		}
		r.Output, r.Reasoning = w.Usage.Output, w.Usage.Breakdown.Thinking
	case "gemini":
		complete = finish == "STOP"
		r.ResponseID, r.ModelVersion = w.ResponseID, w.ModelVersion
		r.ReturnedModel = w.ModelVersion
		if w.PromptFeedback.BlockReason != "" && (finish == "" || finish == "blocked") {
			r.FinishReason = w.PromptFeedback.BlockReason
		}
		r.Input, r.Reasoning = w.Metadata.Prompt, w.Metadata.Thoughts
		r.Cached = w.Metadata.Cached
		r.Output = sumTokens(w.Metadata.Candidates, w.Metadata.Thoughts)
	}
	for _, count := range []*int{r.Input, r.Cached, r.CacheWrite, r.Output, r.Reasoning} {
		if count != nil && *count < 0 {
			return invalid
		}
	}
	if r.Input != nil && r.Cached != nil && *r.Cached > *r.Input {
		return invalid
	}
	if r.Output != nil && r.Reasoning != nil && *r.Reasoning > *r.Output {
		return invalid
	}
	if ended && complete && r.Text != "" {
		r.Status = "ok"
	} else {
		r.Status, r.Error = "incomplete", "generation stopped early or returned no text"
	}
	return r
}

// An absent primary count is unknown. Negative totals are rejected by decode.
func sumTokens(primary *int, extras ...*int) *int {
	var total int
	if primary != nil {
		total = *primary
	}
	for _, n := range extras {
		if n != nil {
			if *n < 0 || total < 0 || total > math.MaxInt-*n {
				return new(-1)
			}
			total += *n
		}
	}
	if primary == nil {
		return nil
	}
	return &total
}

// Even short identifiers can contain credentials or echoed prompt text. Only
// expose known protocol labels and locally authored diagnoses.
var diagnoses = map[string]string{
	"invalid_request_error":      "invalid request",
	"invalid_value":              "invalid parameter value",
	"invalid_parameter":          "invalid parameter",
	"unsupported_parameter":      "unsupported parameter",
	"unsupported_value":          "unsupported parameter value",
	"missing_required_parameter": "missing required parameter",
	"context_length_exceeded":    "context length exceeded",
	"request_too_large":          "request too large",
	"model_not_found":            "model not found or inaccessible",
	"not_found_error":            "resource not found",
	"authentication_error":       "authentication failed",
	"invalid_api_key":            "invalid API key",
	"permission_error":           "permission denied",
	"permission_denied":          "permission denied",
	"rate_limit_error":           "rate limit exceeded",
	"rate_limit_exceeded":        "rate limit exceeded",
	"insufficient_quota":         "insufficient quota",
	"billing_error":              "billing issue",
	"billing_hard_limit_reached": "billing limit reached",
	"content_filter":             "content filtered",
	"content_policy_violation":   "content policy violation",
	"overloaded_error":           "server overloaded",
	"server_error":               "server error",
	"api_error":                  "provider error",
	"INVALID_ARGUMENT":           "invalid request",
	"UNAUTHENTICATED":            "authentication failed",
	"PERMISSION_DENIED":          "permission denied",
	"NOT_FOUND":                  "resource not found",
	"RESOURCE_EXHAUSTED":         "resource exhausted",
	"UNAVAILABLE":                "service unavailable",
	"INTERNAL":                   "server error",
	"DEADLINE_EXCEEDED":          "request timed out",
}

func describeError(summary string, raw *json.RawMessage) string {
	var e struct {
		Type    string `json:"type"`
		Code    any    `json:"code"`
		Status  string `json:"status"`
		Param   string `json:"param"`
		Message string `json:"message"`
	}
	if raw == nil || json.Unmarshal(*raw, &e) != nil {
		return summary
	}
	var details []string
	if _, ok := diagnoses[e.Type]; ok {
		details = append(details, "type="+e.Type)
	}
	var reason string
	switch code := e.Code.(type) {
	case string:
		if diagnosis, ok := diagnoses[code]; ok {
			details = append(details, "code="+code)
			reason = diagnosis
		}
	case float64: // Gemini uses numeric HTTP codes and a symbolic status.
		if code >= 400 && code < 600 && code == math.Trunc(code) {
			details = append(details, "code="+strconv.Itoa(int(code)))
		}
	}
	if _, ok := diagnoses[e.Status]; ok {
		details = append(details, "status="+e.Status)
	}
	switch e.Param {
	case "model", "messages", "input", "contents", "max_tokens", "max_completion_tokens", "max_output_tokens",
		"reasoning_effort", "reasoning.effort", "temperature", "top_p", "stream", "tools", "response_format":
		details = append(details, "param="+e.Param)
	}
	if reason == "" {
		reason = messageDiagnosis(e.Message)
	}
	if reason == "" {
		reason = diagnoses[e.Status]
	}
	if reason == "" {
		reason = diagnoses[e.Type]
	}
	if reason != "" {
		details = append(details, reason)
	}
	if len(details) == 0 {
		return summary
	}
	return summary + ": " + strings.Join(details, ", ")
}

func messageDiagnosis(message string) string {
	message = strings.ToLower(message)
	has := func(s string) bool { return strings.Contains(message, s) }
	switch {
	case has("invalid api key"), has("incorrect api key"), has("api key not valid"):
		return "invalid API key"
	case has("quota exceeded"), has("exceeded your current quota"), has("insufficient quota"):
		return "quota exceeded"
	case has("credit balance is too low"), has("insufficient balance"):
		return "insufficient balance"
	case has("rate limit"), has("too many requests"):
		return "rate limit exceeded"
	case has("context length"), has("prompt is too long"):
		return "context length exceeded"
	case has("model") && (has("not found") || has("does not exist")):
		return "model not found or inaccessible"
	case has("unsupported parameter"), has("not supported"):
		return "unsupported option"
	case has("permission denied"):
		return "permission denied"
	case has("overloaded"):
		return "server overloaded"
	}
	return ""
}
