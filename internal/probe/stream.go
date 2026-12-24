package probe

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"time"
	"unicode/utf8"
)

const invalidStream = "invalid API stream"

type stream struct {
	accounting
	protocol string
	start    time.Time
	ttft     *int64
	text     strings.Builder
	finish   string
	done     bool
}

func readStream(ctx context.Context, protocol string, body io.Reader, start time.Time) Result {
	s := stream{protocol: protocol, start: start}
	failure := s.read(ctx, body)
	// A stop reason alone does not complete a stream that requires an end event.
	r := s.result(protocol, s.text.String(), s.finish, s.done || protocol == "gemini")
	r.TTFTMS = s.ttft
	if failure.Error != "" {
		r.Status, r.Error = failure.Status, failure.Error
		// Only retain accounting and timing on stream errors.
		r.Text, r.ReturnedModel, r.ModelVersion = "", "", ""
		r.ResponseID, r.SystemFingerprint, r.ServiceTier, r.FinishReason = "", "", "", ""
	}
	return r
}

// Count the entire SSE framing, including comments, against the response limit.
// Process CR immediately: a lone CR can terminate an event on an open connection.
func (s *stream) read(ctx context.Context, body io.Reader) Result {
	r := bufio.NewReader(io.LimitReader(body, maxResponse+1))
	var line, data []byte
	var name string
	var cr, seen bool
	invalid := Result{Status: "error", Error: invalidStream}
	for n := 0; ; n++ {
		b, err := r.ReadByte()
		if err == io.EOF {
			if !seen || len(line) != 0 || len(data) != 0 || name != "" {
				return invalid
			}
			return Result{}
		}
		if err != nil {
			return transportError(err, 0)
		}
		if n == maxResponse {
			return Result{Status: "error", Error: "model response exceeds 2 MiB"}
		}
		if cr && b == '\n' {
			cr = false
			continue
		}
		cr = b == '\r'
		if !cr && b != '\n' {
			line = append(line, b)
			continue
		}
		if err := ctx.Err(); err != nil {
			return transportError(err, 0)
		}
		if n == len(line) {
			line = bytes.TrimPrefix(line, []byte("\uFEFF"))
		}
		if !utf8.Valid(line) {
			return invalid
		}
		if len(line) != 0 {
			field, value, _ := bytes.Cut(line, []byte(":"))
			value = bytes.TrimPrefix(value, []byte(" "))
			switch string(field) {
			case "event":
				name = string(value)
			case "data":
				data = append(data, value...)
				data = append(data, '\n')
			}
			line = line[:0]
			continue
		}
		if len(data) != 0 || name == "error" {
			if msg := s.event(name, bytes.TrimSpace(data)); msg != "" {
				return Result{Status: "error", Error: msg}
			}
			seen = true
			if s.done {
				return Result{}
			}
		}
		name, data = "", data[:0]
	}
}

func (s *stream) appendText(text string) {
	if text != "" && s.ttft == nil {
		s.ttft = new(time.Since(s.start).Milliseconds())
	}
	s.text.WriteString(text)
}

// Allow usage-only updates after a stop, but never more text or a changed reason.
func (s *stream) acceptFinish(reason string, hasContent bool) bool {
	if s.finish != "" {
		return !hasContent && (reason == "" || reason == s.finish)
	}
	s.finish = reason
	return true
}

// Return only locally authored errors; neither SSE fields nor JSON errors are safe to log.
func (s *stream) event(name string, data []byte) string {
	// Error events can carry usage too. Discard prefix counts on every exit,
	// before they can reach the bill or be inherited by a later event.
	defer func() {
		if s.finish == "" {
			s.Usage.Completion, s.Usage.Details.Reasoning = nil, nil
			s.Usage.Output, s.Usage.Breakdown.Reasoning, s.Usage.Breakdown.Thinking = nil, nil, nil
			s.Metadata.Candidates, s.Metadata.Thoughts = nil, nil
		}
	}()
	if s.protocol == "chat" && name != "error" && bytes.Equal(data, []byte("[DONE]")) {
		s.done = true
		return ""
	}
	var e struct {
		wireResponse
		Type     string          `json:"type"`
		Response json.RawMessage `json:"response"`
		Message  json.RawMessage `json:"message"`
		Delta    json.RawMessage `json:"delta"`
	}
	// Usage and identifiers are often sparse. Carry them across events so
	// omitted fields survive and explicit zero counts replace prior values.
	e.accounting = s.accounting
	if len(data) == 0 || data[0] != '{' || json.Unmarshal(data, &e) != nil {
		return invalidStream
	}
	// Only the nested response/message ID identifies the generation here.
	if s.protocol == "responses" || s.protocol == "anthropic" {
		e.ID = s.ID
	}
	if e.Type == "" {
		e.Type = name
	}
	if name == "error" || e.Type == "error" || e.Type == "response.error" || e.Error != nil {
		s.accounting = e.accounting
		if e.Error == nil {
			raw := json.RawMessage(data)
			e.Error = &raw
		}
		return describeError("API reported an error", e.Error)
	}
	if name != "" && name != "message" && name != e.Type {
		return invalidStream
	}
	if s.protocol == "responses" && e.Response != nil {
		if json.Unmarshal(e.Response, &e.wireResponse) != nil {
			return invalidStream
		}
	}
	if s.protocol == "anthropic" && e.Type == "message_start" {
		if json.Unmarshal(e.Message, &e.wireResponse) != nil {
			return invalidStream
		}
	}
	s.accounting = e.accounting
	if e.Error != nil || e.Status == "failed" || e.Type == "response.failed" {
		return describeError("API reported an error", e.Error)
	}
	switch s.protocol {
	case "chat":
		for _, c := range e.Choices {
			if c.Index != 0 {
				continue
			}
			if !s.acceptFinish(c.FinishReason, c.Delta.Content != "") {
				return invalidStream
			}
			s.appendText(c.Delta.Content)
			break
		}
	case "responses":
		switch e.Type {
		case "response.output_text.delta":
			var text string
			if json.Unmarshal(e.Delta, &text) != nil {
				return invalidStream
			}
			s.appendText(text)
		case "response.completed", "response.incomplete", "response.cancelled":
			finish := strings.TrimPrefix(e.Type, "response.")
			if e.Status != "" && e.Status != finish {
				return invalidStream
			}
			s.done, s.finish = true, finish
		}
	case "anthropic":
		switch e.Type {
		case "content_block_delta", "message_delta":
			var delta struct {
				Type       string `json:"type"`
				Text       string `json:"text"`
				StopReason string `json:"stop_reason"`
			}
			if json.Unmarshal(e.Delta, &delta) != nil {
				return invalidStream
			}
			if e.Type == "message_delta" {
				if !s.acceptFinish(delta.StopReason, false) {
					return invalidStream
				}
			} else if s.finish != "" {
				return invalidStream
			} else if delta.Type == "text_delta" {
				s.appendText(delta.Text)
			}
		case "message_stop":
			s.done = true
		}
	case "gemini":
		// Gemini has no separate end marker. Read through EOF for trailing usage.
		if e.PromptFeedback.BlockReason != "" {
			s.finish = "blocked"
		}
		for _, c := range e.Candidates {
			if c.Index != 0 {
				continue
			}
			if !s.acceptFinish(c.FinishReason, len(c.Content.Parts) != 0) {
				return invalidStream
			}
			for _, p := range c.Content.Parts {
				if !p.Thought {
					s.appendText(p.Text)
				}
			}
			break
		}
	}
	return ""
}
