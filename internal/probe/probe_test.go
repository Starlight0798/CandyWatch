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

const key = "test-secret-value"

func config(protocol, base string) probe.Config {
	return probe.Config{Protocol: protocol, BaseURL: base, Key: key, Model: "m-1", MaxTokens: 64}
}

func TestProtocols(t *testing.T) {
	for _, tc := range []struct {
		protocol, version, path, effort string
		body, response                  string
	}{
		{
			"chat", "/v1", "/chat/completions", "low",
			`{"model":"m-1","messages":[{"role":"user","content":"hello"}],"stream":false,"max_completion_tokens":64,"reasoning_effort":"low"}`,
			`{"model":"actual","id":"chatcmpl-1","system_fingerprint":"fp_a1","service_tier":"default","choices":[{"message":{"content":"a b"},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens":9,"completion_tokens_details":{"reasoning_tokens":4}}}`,
		},
		{
			"responses", "/v1", "/responses", "high",
			`{"model":"m-1","input":"hello","stream":false,"max_output_tokens":64,"reasoning":{"effort":"high"}}`,
			`{"model":"actual","id":"resp_1","service_tier":"priority","status":"completed","error":null,"output":[{"type":"reasoning","content":[{"type":"reasoning_text","text":"private"}]},{"type":"message","content":[{"type":"output_text","text":"a "},{"type":"output_text","text":"b"}]}],"usage":{"input_tokens":7,"input_tokens_details":{"cached_tokens":3},"output_tokens":9,"output_tokens_details":{"reasoning_tokens":4}}}`,
		},
		{
			"anthropic", "/v1", "/messages", "",
			`{"model":"m-1","messages":[{"role":"user","content":"hello"}],"stream":false,"max_tokens":64}`,
			`{"model":"actual","id":"msg_1","stop_reason":"end_turn","content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"a "},{"type":"text","text":"b"}],"usage":{"input_tokens":2,"cache_read_input_tokens":3,"cache_creation_input_tokens":2,"output_tokens":9,"output_tokens_details":{"thinking_tokens":4}}}`,
		},
		{
			"gemini", "/v1beta", "/models/m-1:generateContent", "",
			`{"contents":[{"role":"user","parts":[{"text":"hello"}]}],"generationConfig":{"maxOutputTokens":64}}`,
			`{"responseId":"gen_1","modelVersion":"actual","candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"private","thought":true},{"text":"a "},{"text":"b"}]}}],"usageMetadata":{"promptTokenCount":7,"cachedContentTokenCount":3,"candidatesTokenCount":5,"thoughtsTokenCount":4}}`,
		},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Method != "POST" || r.RequestURI != "/proxy"+tc.version+tc.path || r.Header.Get("Content-Type") != "application/json" {
					t.Errorf("unexpected request: %s %s %s", r.Method, r.RequestURI, r.Header.Get("Content-Type"))
				}
				var auth, anthropic, version, gemini string
				switch tc.protocol {
				case "chat", "responses":
					auth = "Bearer " + key
				case "anthropic":
					anthropic, version = key, "2023-06-01"
				case "gemini":
					gemini = key
				}
				if r.Header.Get("Authorization") != auth || r.Header.Get("X-Api-Key") != anthropic ||
					r.Header.Get("Anthropic-Version") != version || r.Header.Get("X-Goog-Api-Key") != gemini {
					t.Error("incorrect authentication or version headers")
				}
				if r.Header.Get("X-Group") != "team-a" || r.Header.Get("X-Route") != "fast" {
					t.Error("missing routing headers")
				}
				var got, want map[string]any
				if err := json.Unmarshal([]byte(tc.body), &want); err != nil {
					t.Error(err)
					return
				}
				want["group"] = "team-a"
				want["route"] = map[string]any{"order": []any{"fast", "local"}, "strict": false}
				if json.NewDecoder(r.Body).Decode(&got) != nil || !reflect.DeepEqual(got, want) {
					t.Errorf("body = %#v, want %#v", got, want)
				}
				w.Header().Set("X-Request-ID", "req-123")
				io.WriteString(w, tc.response)
			}))
			defer s.Close()
			cfg := config(tc.protocol, s.URL+"/proxy"+tc.version+"/")
			cfg.Effort = tc.effort
			cfg.Headers = map[string]string{"x-group": "team-a", "X-Route": "fast"}
			cfg.ExtraBody = map[string]any{
				"group": "team-a",
				"route": map[string]any{"order": []string{"fast", "local"}, "strict": false},
			}
			got := probe.Run(t.Context(), s.Client(), cfg, "hello")
			want := probe.Result{Text: "a b", ReturnedModel: "actual", Status: "ok", HTTP: 200, Input: new(7), Cached: new(3), Output: new(9), Reasoning: new(4)}
			want.RequestID = "req-123"
			switch tc.protocol {
			case "chat":
				want.ResponseID, want.FinishReason = "chatcmpl-1", "stop"
				want.SystemFingerprint, want.ServiceTier = "fp_a1", "default"
			case "responses":
				want.ResponseID, want.FinishReason, want.ServiceTier = "resp_1", "completed", "priority"
			case "anthropic":
				want.ResponseID, want.FinishReason, want.CacheWrite = "msg_1", "end_turn", new(2)
			case "gemini":
				want.ResponseID, want.FinishReason, want.ModelVersion = "gen_1", "STOP", "actual"
			}
			if calls.Load() != 1 || !reflect.DeepEqual(got, want) {
				t.Errorf("calls = %d, result = %+v, want %+v", calls.Load(), got, want)
			}
		})
	}
}

func TestOmittedOptionsAndCounts(t *testing.T) {
	for _, tc := range []struct{ protocol, version, finish, response string }{
		{"chat", "/v1", "stop", `{"choices":[{"finish_reason":"stop","message":{"content":"answer"}}],"usage":{"prompt_tokens":0}}`},
		{"responses", "/v1", "completed", `{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"answer"}]}],"usage":{"input_tokens":0}}`},
		{"gemini", "/v1beta", "STOP", `{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"answer"}]}}],"usageMetadata":{"promptTokenCount":0}}`},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				for _, field := range []string{"reasoning_effort", "reasoning", "max_tokens", "max_completion_tokens", "max_output_tokens", "generationConfig", "tools"} {
					if _, present := body[field]; present {
						t.Errorf("unexpected %s", field)
					}
				}
				io.WriteString(w, tc.response)
			}))
			defer s.Close()
			cfg := config(tc.protocol, s.URL+tc.version)
			cfg.MaxTokens = 0
			got, err := json.Marshal(probe.Run(t.Context(), s.Client(), cfg, "hello"))
			if err != nil || string(got) != `{"text":"answer","returnedModel":"","error":"","status":"ok","input":0,"cached":null,"output":null,"reasoning":null,"http":200,"finishReason":"`+tc.finish+`"}` {
				t.Errorf("result: %s, %v", got, err)
			}
		})
	}
}

func TestPublicMetadata(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-ID", "req-"+key)
		w.Header().Set("Set-Cookie", "private-cookie")
		w.Header().Set("X-Debug", "private-debug")
		io.WriteString(w, `{"id":"`+r.Header.Get("X-Route")+`","model":"`+key+`",
			"service_tier":"not a tier","system_fingerprint":"`+strings.Repeat("a", 129)+`",
			"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`)
	}))
	defer s.Close()
	cfg := config("chat", s.URL+"/v1")
	cfg.Headers = map[string]string{"X-Route": "private-route"}
	got := probe.Run(t.Context(), s.Client(), cfg, "hello")
	if got != (probe.Result{Text: "ok", Status: "ok", HTTP: 200, FinishReason: "stop"}) {
		t.Error("unsafe metadata retained or completion changed")
	}
}

func TestRequestIDOnHTTPError(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-ID", "req-429")
		w.Header().Set("Set-Cookie", "private-cookie")
		w.WriteHeader(http.StatusTooManyRequests)
		io.WriteString(w, `{"id":"private","error":{"message":"`+key+`"}}`)
	}))
	defer s.Close()
	got := probe.Run(t.Context(), s.Client(), config("chat", s.URL+"/v1"), "hello")
	if got != (probe.Result{Status: "error", HTTP: 429, Error: "unsuccessful HTTP status", RequestID: "req-429"}) {
		t.Error("expected only the public request ID on HTTP error")
	}
}

func TestMetadataJSON(t *testing.T) {
	result := probe.Result{
		SystemFingerprint: "fp", ServiceTier: "default", FinishReason: "stop", RequestID: "req",
		ResponseID: "resp", CacheWrite: new(0), ModelVersion: "v1",
	}
	got, err := json.Marshal(result)
	if err != nil || !strings.HasSuffix(string(got), `"systemFingerprint":"fp","serviceTier":"default","finishReason":"stop","requestId":"req","responseId":"resp","cacheWrite":0,"modelVersion":"v1"}`) {
		t.Errorf("result: %s, %v", got, err)
	}
}

func TestGeminiBlockedMetadata(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Goog-Request-Id", "req-1")
		io.WriteString(w, `{"responseId":"gen-1","modelVersion":"`+key+`","promptFeedback":{"blockReason":"SAFETY"}}`)
	}))
	defer s.Close()
	got := probe.Run(t.Context(), s.Client(), config("gemini", s.URL+"/v1beta"), "hello")
	if got.Status != "incomplete" || got.FinishReason != "SAFETY" || got.RequestID != "req-1" || got.ResponseID != "gen-1" || got.ModelVersion != "" || got.ReturnedModel != "" {
		t.Error("unexpected blocked response metadata")
	}
}

func TestCachedCounts(t *testing.T) {
	for _, tc := range []struct {
		name, protocol, version, response string
		input, cached                     *int
	}{
		{"zero", "chat", "/v1", `{"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":0,"prompt_tokens_details":{"cached_tokens":0}}}`, new(0), new(0)},
		{"unknown total", "responses", "/v1", `{"status":"completed","usage":{"input_tokens_details":{"cached_tokens":3}}}`, nil, new(3)},
		{"creation only", "anthropic", "/v1", `{"stop_reason":"end_turn","usage":{"input_tokens":2,"cache_creation_input_tokens":4}}`, new(6), nil},
		{"all cached", "gemini", "/v1beta", `{"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":4,"cachedContentTokenCount":4}}`, new(4), new(4)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				io.WriteString(w, tc.response)
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), config(tc.protocol, s.URL+tc.version), "hello")
			if got.Status != "incomplete" || !reflect.DeepEqual(got.Input, tc.input) || !reflect.DeepEqual(got.Cached, tc.cached) {
				t.Errorf("result: %+v", got)
			}
		})
	}
}

func TestInvalidCachedCounts(t *testing.T) {
	for _, tc := range []struct{ name, protocol, version, response string }{
		{"negative", "chat", "/v1", `{"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens_details":{"cached_tokens":-1}}}`},
		{"fractional", "chat", "/v1", `{"choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens_details":{"cached_tokens":1.5}}}`},
		{"excess", "responses", "/v1", `{"status":"completed","usage":{"input_tokens":1,"input_tokens_details":{"cached_tokens":2}}}`},
		{"negative read", "anthropic", "/v1", `{"stop_reason":"end_turn","usage":{"input_tokens":5,"cache_read_input_tokens":-1}}`},
		{"negative creation", "anthropic", "/v1", `{"stop_reason":"end_turn","usage":{"cache_creation_input_tokens":-1}}`},
		{"overflow", "anthropic", "/v1", `{"stop_reason":"end_turn","usage":{"input_tokens":1,"cache_read_input_tokens":9223372036854775807}}`},
		{"zero total", "gemini", "/v1beta", `{"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":0,"cachedContentTokenCount":1}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				io.WriteString(w, tc.response)
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), config(tc.protocol, s.URL+tc.version), "hello")
			if got != (probe.Result{Status: "error", HTTP: 200, Error: "invalid API response"}) {
				t.Errorf("result: %+v", got)
			}
		})
	}
}

func TestIncomplete(t *testing.T) {
	for _, tc := range []struct{ protocol, version, response, text string }{
		{"chat", "/v1", `{"choices":[{"finish_reason":"length","message":{"content":"part"}}],"usage":{"completion_tokens":8}}`, "part"},
		{"responses", "/v1", `{"status":"incomplete","output":[],"usage":{"output_tokens":8}}`, ""},
		{"anthropic", "/v1", `{"stop_reason":"max_tokens","content":[{"type":"text","text":"part"}],"usage":{"output_tokens":8}}`, "part"},
		{"gemini", "/v1beta", `{"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"part"}]}}],"usageMetadata":{"candidatesTokenCount":8}}`, "part"},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				io.WriteString(w, tc.response)
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), config(tc.protocol, s.URL+tc.version), "hello")
			if got.Status != "incomplete" || got.Text != tc.text || got.Output == nil || *got.Output != 8 || got.HTTP != 200 {
				t.Errorf("result: %+v", got)
			}
		})
	}
}

func TestErrors(t *testing.T) {
	for _, tc := range []struct {
		name string
		code int
		body string
	}{
		{"redirect", 307, key},
		{"redirect GET", 302, key},
		{"rate limit", 429, key},
		{"server", 500, key},
		{"API", 200, `{"error":{"message":"` + key + `"}}`},
		{"malformed", 200, `{} ` + key},
		{"missing choices", 200, `{}`},
		{"negative usage", 200, `{"choices":[{"finish_reason":"stop","message":{"content":"x"}}],"usage":{"prompt_tokens":-1}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Location", "/"+key)
				w.WriteHeader(tc.code)
				io.WriteString(w, tc.body)
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), config("chat", s.URL+"/v1"), "hello")
			if got.Status != "error" || got.HTTP != tc.code || got.Error == "" || strings.Contains(got.Error, key) || calls.Load() != 1 {
				t.Errorf("calls = %d, result: %+v", calls.Load(), got)
			}
		})
	}
}

func TestSafeErrorDetails(t *testing.T) {
	const httpError = "unsuccessful HTTP status"
	const apiError = "API reported an error"
	for _, tc := range []struct {
		name       string
		code       int
		body, want string
	}{
		{"invalid request", 400, `{"error":{"type":"invalid_request_error","code":"unsupported_parameter","param":"max_tokens","message":"hello https://private.example/?key=` + key + `"}}`,
			httpError + ": type=invalid_request_error, code=unsupported_parameter, param=max_tokens, unsupported parameter"},
		{"failed response", 200, `{"status":"failed","error":{"code":"model_not_found","message":"private model"}}`,
			apiError + ": code=model_not_found, model not found or inaccessible"},
		{"authentication", 200, `{"error":{"type":"authentication_error","message":"Incorrect API key provided: ` + key + `\nAuthorization: Bearer abc"}}`,
			apiError + ": type=authentication_error, invalid API key"},
		{"gemini", 429, `{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota. https://private.example"}}`,
			httpError + ": code=429, status=RESOURCE_EXHAUSTED, quota exceeded"},
		{"untrusted labels", 403, `{"error":{"type":"secretidentifier","code":"` + key + `","param":"hello","status":"BEARER","message":"Rate limit exceeded for hello"}}`,
			httpError + ": rate limit exceeded"},
		{"injection", 200, `{"error":{"type":"api_error\nAuthorization: Bearer abc","param":"https://private.example","code":"sk-private","message":"<b>hello</b>"}}`, apiError},
		{"html", 502, `<html>Authorization: Bearer abc</html>`, httpError},
		{"truncated", 400, `{"error":{"code":"invalid_api_key"}`, httpError},
		{"oversized", 500, `{"error":{"code":"server_error","message":"` + strings.Repeat("x", 64<<10) + `"}}`, httpError},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.code)
				io.WriteString(w, tc.body)
			}))
			defer s.Close()
			got := probe.Run(t.Context(), s.Client(), config("chat", s.URL+"/v1"), "hello")
			if got != (probe.Result{Status: "error", HTTP: tc.code, Error: tc.want}) {
				t.Errorf("result: %+v, want error %q", got, tc.want)
			}
		})
	}
}

func TestTimeout(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer s.Close()
	cfg := config("chat", s.URL+"/v1")
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	if got := probe.Run(ctx, s.Client(), cfg, "hello"); got.Status != "timeout" || got.HTTP != 0 {
		t.Errorf("expired context: %+v", got)
	}
	client := s.Client()
	client.Timeout = 250 * time.Millisecond
	if got := probe.Run(t.Context(), client, cfg, "hello"); got.Status != "timeout" || got.HTTP != 200 {
		t.Errorf("body timeout: %+v", got)
	}
}

func TestValidate(t *testing.T) {
	for _, protocol := range []string{"chat", "responses"} {
		for _, effort := range []string{"", "low", "medium", "high"} {
			cfg := config(protocol, "http://localhost:8080/v1")
			cfg.Effort = effort
			if err := probe.Validate(cfg); err != nil {
				t.Fatal(err)
			}
		}
	}
	for name, change := range map[string]func(*probe.Config){
		"protocol":        func(c *probe.Config) { c.Protocol = "unknown" },
		"scheme":          func(c *probe.Config) { c.BaseURL = "ftp://example.org/v1" },
		"relative":        func(c *probe.Config) { c.BaseURL = "/v1" },
		"credentials":     func(c *probe.Config) { c.BaseURL = "https://user:" + key + "@example.org/v1" },
		"query":           func(c *probe.Config) { c.BaseURL += "?key=" + key },
		"fragment":        func(c *probe.Config) { c.BaseURL += "#" + key },
		"endpoint":        func(c *probe.Config) { c.BaseURL += "/chat/completions" },
		"missing version": func(c *probe.Config) { c.BaseURL = "https://example.org" },
		"model":           func(c *probe.Config) { c.Model = " " },
		"key":             func(c *probe.Config) { c.Key = "" },
		"header":          func(c *probe.Config) { c.Key += "\n" },
		"limit":           func(c *probe.Config) { c.MaxTokens = -1 },
		"anthropic limit": func(c *probe.Config) { c.Protocol, c.MaxTokens = "anthropic", 0 },
		"effort":          func(c *probe.Config) { c.Effort = "max" },
		"anthropic effort": func(c *probe.Config) {
			c.Protocol, c.Effort = "anthropic", "low"
		},
		"gemini version": func(c *probe.Config) { c.Protocol = "gemini" },
		"gemini model": func(c *probe.Config) {
			c.Protocol, c.BaseURL, c.Model = "gemini", "https://example.org/v1beta", "../m"
		},
		"gemini effort": func(c *probe.Config) {
			c.Protocol, c.BaseURL, c.Effort = "gemini", "https://example.org/v1beta", "medium"
		},
	} {
		t.Run(name, func(t *testing.T) {
			cfg := config("chat", "https://example.org/v1")
			change(&cfg)
			if err := probe.Validate(cfg); err == nil || strings.Contains(err.Error(), key) {
				t.Errorf("validation: %v", err)
			}
		})
	}
}

func TestInvalidRouting(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		calls.Add(1)
	}))
	defer s.Close()

	check := func(t *testing.T, headers map[string]string, extra map[string]any) {
		t.Helper()
		cfg := config("chat", s.URL+"/v1")
		cfg.MaxTokens = 0
		cfg.Headers, cfg.ExtraBody = headers, extra
		if err := probe.Validate(cfg); err == nil || strings.Contains(err.Error(), key) {
			t.Errorf("validation: %v", err)
		}
		got := probe.Run(t.Context(), s.Client(), cfg, "hello")
		if got.Status != "error" || got.HTTP != 0 || got.Error == "" || strings.Contains(got.Error, key) {
			t.Errorf("result: %+v", got)
		}
	}
	for _, name := range []string{
		"", " X-Group", "X Group", "X:Group", "X-组", "X-Group\n", "aUThOrIzAtIoN", "Proxy-Authorization",
		"X-Api-Key", "X_GOOG_API_KEY", "api-key", "Cookie", "Anthropic-Version", "Host", "Content-Type",
		"Content-Length", "Content-Encoding", "Accept-Encoding", "Connection", "Transfer-Encoding",
		"Trailer", "TE", "Upgrade", "Keep-Alive", "Expect", "Idempotency-Key",
	} {
		t.Run("header/"+name, func(t *testing.T) {
			check(t, map[string]string{name: key}, nil)
		})
	}
	for _, value := range []string{"", " " + key, key + "\r\nX-Group: injected", key + "\x00", key + "\x7f"} {
		check(t, map[string]string{"X-Group": value}, nil)
	}
	check(t, map[string]string{"X-Group": key, "x-group": key}, nil)
	for _, name := range []string{
		"", " group", "group\n", "MODEL", "models", "messages", "input", "prompt", "instructions", "system",
		"contents", "systemInstruction", "cached_content", "previous_response_id", "max_tokens", "maxCompletionTokens",
		"max_output_tokens", "generationConfig", "generation_config", "thinking", "thinkingConfig", "reasoning",
		"reasoning_effort", "thinkingLevel", "temperature", "top_p", "topK", "stop_sequences", "seed",
		"response_format", "safetySettings", "store", "enable_search", "functionCallingConfig",
		"tools", "tool_choice", "toolConfig", "parallel_tool_calls", "functions", "function_call", "web_search_options",
		"stream", "stream_options", "background", "n", "best_of", "candidateCount", "candidate_count", "batch", "max_retries",
	} {
		t.Run("body/"+name, func(t *testing.T) {
			check(t, nil, map[string]any{name: key})
		})
	}
	check(t, nil, map[string]any{"route": json.Number(key)})
	if calls.Load() != 0 {
		t.Errorf("invalid routing sent %d requests", calls.Load())
	}
}
