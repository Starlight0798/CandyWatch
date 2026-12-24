package probe_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func data(json string) string { return "data: " + json + "\n\n" }

const (
	chatText   = `{"choices":[{"delta":{"content":"12"}}]}`
	chatStop   = `{"choices":[{"delta":{},"finish_reason":"stop"}]}`
	respText   = `{"type":"response.output_text.delta","delta":"12"}`
	claudeText = `{"type":"content_block_delta","delta":{"type":"text_delta","text":"12"}}`
	claudeStop = `{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`
	geminiText = `{"candidates":[{"content":{"parts":[{"text":"12"}]}}]}`
)

func streamConfig(protocol, base string) probe.Config {
	version := "/v1"
	if protocol == "gemini" {
		version = "/v1beta"
	}
	cfg := config(protocol, base+version)
	cfg.Stream = true
	return cfg
}

func TestStreamProtocols(t *testing.T) {
	for _, tc := range []struct {
		protocol, path, prelude, text, tail string
	}{
		{
			"chat", "/v1/chat/completions",
			data(`{"model":"actual","id":"chat-1","system_fingerprint":"fp_1","choices":[{"delta":{"role":"assistant","content":"","reasoning_content":"private"}}],"usage":null}`) +
				data(`{"choices":[{"index":1,"delta":{"content":"other"}}]}`),
			"data:{\"choices\":[\r\ndata: {\"delta\":{\"content\":\"a \"}}]}\r\n\r\n" + data(`{"choices":[{"delta":{"content":"字"}}]}`),
			data(chatStop) + data(`{"service_tier":"default","choices":[],"usage":{"prompt_tokens":7,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens":9,"completion_tokens_details":{"reasoning_tokens":4}}}`) + data("[DONE]"),
		},
		{
			"responses", "/v1/responses",
			data(`{"type":"response.created","response":{"id":"resp-1","system_fingerprint":"fp_2","service_tier":"flex","model":"actual","status":"in_progress"}}`) +
				data(`{"type":"response.reasoning_summary_text.delta","delta":"private"}`) + data(`{"type":"response.output_text.delta","delta":""}`),
			"event: response.output_text.delta\n" + data(`{"delta":"a "}`) + data(`{"type":"response.output_text.delta","delta":"字"}`),
			data(`{"type":"response.output_text.done","id":"event-1","text":"a 字"}`) +
				data(`{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"a 字"}]}],"usage":{"input_tokens":7,"input_tokens_details":{"cached_tokens":3},"output_tokens":9,"output_tokens_details":{"reasoning_tokens":4}}}}`),
		},
		{
			"anthropic", "/v1/messages",
			data(`{"type":"message_start","message":{"id":"msg-1","model":"actual","usage":{"service_tier":"standard","input_tokens":2,"cache_read_input_tokens":3,"cache_creation_input_tokens":2,"output_tokens":1}}}`) +
				data(`{"type":"ping"}`) + data(`{"type":"content_block_delta","delta":{"type":"thinking_delta","text":"private"}}`),
			data(`{"type":"content_block_delta","delta":{"type":"text_delta","text":"a "}}`) + data(`{"type":"content_block_delta","delta":{"type":"text_delta","text":"字"}}`),
			data(`{"type":"content_block_stop"}`) + data(`{"type":"message_delta","delta":{"stop_reason":"stop_sequence"},"usage":{"output_tokens":9,"output_tokens_details":{"thinking_tokens":4}}}`) + "event: message_stop\rdata: {}\r\r",
		},
		{
			"gemini", "/v1beta/models/m-1:streamGenerateContent?alt=sse",
			data(`{"responseId":"gen-1","modelVersion":"actual","candidates":[{"content":{"parts":[{"thought":true,"text":"private"}]}}],"usageMetadata":{"promptTokenCount":7,"cachedContentTokenCount":3,"candidatesTokenCount":1}}`),
			data(`{"candidates":[{"content":{"parts":[{"text":"a "},{"thought":true,"text":"private"}]}},{"index":1,"content":{"parts":[{"text":"other"}]}}]}`),
			data(`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"字"}]}}]}`) + data(`{"usageMetadata":{"candidatesTokenCount":5,"thoughtsTokenCount":4}}`),
		},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			const delay = 40 * time.Millisecond
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Method != "POST" || r.RequestURI != tc.path || r.Header.Get("Accept") != "text/event-stream" {
					t.Errorf("unexpected request: %s %s %s", r.Method, r.RequestURI, r.Header.Get("Accept"))
				}
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				stream, sent := body["stream"]
				options, hasOptions := body["stream_options"]
				if sent != (tc.protocol != "gemini") || sent && stream != true || hasOptions != (tc.protocol == "chat") ||
					hasOptions && !reflect.DeepEqual(options, map[string]any{"include_usage": true}) {
					t.Errorf("unexpected body: %v", body)
				}
				w.Header().Set("Request-ID", "req-1")
				w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
				io.WriteString(w, "\uFEFF: keepalive\r\nid: 123\r\nretry: 200\r\n\r\n"+tc.prelude)
				w.(http.Flusher).Flush()
				time.Sleep(delay)
				io.WriteString(w, tc.text)
				w.(http.Flusher).Flush()
				time.Sleep(delay)
				io.WriteString(w, tc.tail)
			}))
			defer s.Close()
			start := time.Now()
			got := probe.Run(t.Context(), s.Client(), streamConfig(tc.protocol, s.URL), "hello")
			elapsed := time.Since(start)
			want := probe.Result{Text: "a 字", ReturnedModel: "actual", Status: "ok", HTTP: 200, Input: new(7), Cached: new(3), Output: new(9), Reasoning: new(4), TTFTMS: got.TTFTMS}
			want.RequestID = "req-1"
			switch tc.protocol {
			case "chat":
				want.ResponseID, want.FinishReason = "chat-1", "stop"
				want.SystemFingerprint, want.ServiceTier = "fp_1", "default"
			case "responses":
				want.ResponseID, want.FinishReason = "resp-1", "completed"
				want.SystemFingerprint, want.ServiceTier = "fp_2", "flex"
			case "anthropic":
				want.ResponseID, want.FinishReason = "msg-1", "stop_sequence"
				want.ServiceTier, want.CacheWrite = "standard", new(2)
			case "gemini":
				want.ResponseID, want.FinishReason, want.ModelVersion = "gen-1", "STOP", "actual"
			}
			if calls.Load() != 1 || !reflect.DeepEqual(got, want) {
				t.Fatalf("calls = %d, result = %+v, want %+v", calls.Load(), got, want)
			}
			if got.TTFTMS == nil || *got.TTFTMS < delay.Milliseconds() || *got.TTFTMS > (elapsed-delay/2).Milliseconds() {
				t.Fatalf("TTFT = %v, elapsed = %v", got.TTFTMS, elapsed)
			}
		})
	}
}

func TestStreamCompletion(t *testing.T) {
	for _, tc := range []struct {
		name, protocol, body, status string
		visible                      bool
	}{
		{"chat EOF", "chat", data(chatText) + data(chatStop), "incomplete", true},
		{"chat no stop", "chat", data(chatText) + data("[DONE]"), "incomplete", true},
		{"chat length", "chat", data(chatText) + data(`{"choices":[{"finish_reason":"length"}]}`) + data("[DONE]"), "incomplete", true},
		{"responses EOF", "responses", data(respText) + data(`{"type":"response.output_text.done","text":"12"}`), "incomplete", true},
		{"responses limit", "responses", data(respText) + data(`{"type":"response.incomplete","response":{"status":"incomplete"}}`), "incomplete", true},
		{"responses snapshot", "responses", data(`{"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"12"}]}]}}`), "incomplete", false},
		{"anthropic EOF", "anthropic", data(claudeText) + data(claudeStop), "incomplete", true},
		{"anthropic no reason", "anthropic", data(claudeText) + data(`{"type":"message_stop"}`), "incomplete", true},
		{"anthropic limit", "anthropic", data(claudeText) + data(`{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}`) + data(`{"type":"message_stop"}`), "incomplete", true},
		{"gemini EOF", "gemini", data(geminiText), "incomplete", true},
		{"gemini blocked", "gemini", data(`{"promptFeedback":{"blockReason":"SAFETY"}}`), "incomplete", false},
		{"gemini limit", "gemini", data(geminiText) + data(`{"candidates":[{"finishReason":"MAX_TOKENS"}]}`), "incomplete", true},
		{"error event", "chat", data(chatText) + "event: error\n" + data(`{"message":"`+key+`"}`), "error", true},
		{"failed", "responses", data(respText) + data(`{"type":"response.failed","response":{"status":"failed","error":{"message":"`+key+`"}}}`), "error", true},
		{"overloaded", "anthropic", data(`{"type":"error","error":{"type":"overloaded_error","message":"` + key + `"}}`), "error", false},
		{"api error", "gemini", data(`{"error":{"code":429,"message":"` + key + `"}}`), "error", false},
		{"invalid usage", "gemini", data(geminiText) + data(`{"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1,"cachedContentTokenCount":2}}`), "error", true},
		{"malformed", "chat", data(chatText) + data(key) + data(chatStop) + data("[DONE]"), "error", true},
		{"unterminated", "chat", data(chatText) + data(chatStop) + "data: [DONE]\n", "error", true},
		{"not SSE", "chat", `{"choices":[{"message":{"content":"12"},"finish_reason":"stop"}]}`, "error", false},
		{"large event", "chat", data(`{"ignored":"`+strings.Repeat("x", 80<<10)+`"}`) + data(chatText) + data(chatStop) + data("[DONE]"), "ok", true},
		{"oversize", "chat", data(chatText) + strings.Repeat(": heartbeat\n\n", 180000) + data(chatStop) + data("[DONE]"), "error", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, tc.body)
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), streamConfig(tc.protocol, s.URL), "hello")
			if calls.Load() != 1 || got.HTTP != 200 || got.Status != tc.status || (got.TTFTMS != nil) != tc.visible ||
				got.Status != "error" && tc.visible && got.Text != "12" || (got.Error == "") != (tc.status == "ok") || strings.Contains(got.Error, key) {
				t.Errorf("calls = %d, result = %+v", calls.Load(), got)
			}
		})
	}
}

func TestStreamMetadataWithoutEndEvent(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, data(`{"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":5,"cache_creation_input_tokens":0}}}`)+
			data(claudeText)+data(claudeStop))
	}))
	defer s.Close()
	got := probe.Run(t.Context(), s.Client(), streamConfig("anthropic", s.URL), "hello")
	if got.Status != "incomplete" || got.FinishReason != "end_turn" || got.ResponseID != "msg_1" || got.CacheWrite == nil || *got.CacheWrite != 0 {
		t.Errorf("result = %+v", got)
	}
}

func TestStreamInterimUsage(t *testing.T) {
	const start = `{"type":"message_start","message":{"usage":{"input_tokens":7,"output_tokens":1}}}`
	for _, tc := range []struct{ name, protocol, body, status string }{
		{"chat error", "chat", data(chatText) + data(`{"error":{"code":"server_error"},"usage":{"prompt_tokens":7,"completion_tokens":3,"completion_tokens_details":{"reasoning_tokens":2}}}`), "error"},
		{"responses failed", "responses", data(respText) + data(`{"type":"response.failed","response":{"status":"failed","usage":{"input_tokens":7,"output_tokens":3,"output_tokens_details":{"reasoning_tokens":2}}}}`), "error"},
		{"responses inconsistent finish", "responses", data(`{"type":"response.completed","response":{"status":"in_progress","usage":{"input_tokens":7,"output_tokens":3}}}`), "error"},
		{"anthropic malformed delta", "anthropic", data(`{"type":"message_delta","delta":1,"usage":{"input_tokens":7,"output_tokens":3,"output_tokens_details":{"thinking_tokens":2}}}`), "error"},
		{"gemini error", "gemini", data(`{"error":{"code":429},"usageMetadata":{"promptTokenCount":7,"candidatesTokenCount":3,"thoughtsTokenCount":2}}`), "error"},
		{"anthropic interrupted", "anthropic", data(start) + data(claudeText), "incomplete"},
		{"anthropic missing final usage", "anthropic", data(start) + data(claudeText) + data(claudeStop) + data(`{"type":"message_stop"}`), "ok"},
		{"gemini interrupted", "gemini", data(`{"usageMetadata":{"promptTokenCount":7,"candidatesTokenCount":1}}`) + data(geminiText), "incomplete"},
		{"responses interrupted", "responses", data(`{"type":"response.in_progress","response":{"usage":{"input_tokens":7,"output_tokens":1}}}`) + data(respText), "incomplete"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				if _, err := io.WriteString(w, tc.body); err != nil {
					t.Error(err)
				}
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), streamConfig(tc.protocol, s.URL), "hello")
			if got.Status != tc.status || got.Input == nil || *got.Input != 7 || got.Output != nil || got.Reasoning != nil {
				t.Fatalf("expected input only, got %+v", got)
			}
		})
	}
}

func TestStreamFinalUsage(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, data(`{"type":"response.created","response":{"usage":{"input_tokens":5,"output_tokens":1}}}`)+
			data(respText)+data(`{"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"usage":{"output_tokens":0}}}`))
	}))
	defer s.Close()
	got := probe.Run(t.Context(), s.Client(), streamConfig("responses", s.URL), "hello")
	if got.Status != "incomplete" || got.FinishReason != "max_output_tokens" || got.Input == nil || *got.Input != 5 || got.Output == nil || *got.Output != 0 || got.Cached != nil || got.Reasoning != nil {
		t.Errorf("result = %+v", got)
	}
}

func TestStreamInterrupted(t *testing.T) {
	for _, status := range []string{"timeout", "error"} {
		t.Run(status, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, data(chatText)+data(chatStop)+data(`{"choices":[],"usage":{"completion_tokens":0}}`))
				w.(http.Flusher).Flush()
				if status == "error" {
					time.Sleep(50 * time.Millisecond)
					cancel()
				}
				<-r.Context().Done()
			}))
			defer s.Close()
			client := s.Client()
			client.Timeout = 250 * time.Millisecond
			got := probe.Run(ctx, client, streamConfig("chat", s.URL), "hello")
			if got.Status != status || got.HTTP != 200 || got.TTFTMS == nil || got.Output == nil || *got.Output != 0 || got.Input != nil {
				t.Errorf("result = %+v", got)
			}
		})
	}
}

func TestStreamFields(t *testing.T) {
	cfg := streamConfig("chat", "https://example.invalid")
	cfg.Headers = map[string]string{"aCcEpT": "application/json"}
	if probe.Validate(cfg) == nil {
		t.Error("accepted custom Accept")
	}
	cfg.Headers = nil
	cfg.ExtraBody = map[string]any{"streamOptions": nil}
	if probe.Validate(cfg) == nil {
		t.Error("accepted custom stream options")
	}
	for _, ttft := range []*int64{nil, new(int64)} {
		got, err := json.Marshal(probe.Result{TTFTMS: ttft})
		if err != nil || strings.Contains(string(got), `"ttftMs":0`) != (ttft != nil) || strings.Contains(string(got), `"ttftMs":null`) {
			t.Errorf("TTFT JSON: %s, %v", got, err)
		}
	}
}
