// Package probe sends a single prompt to a model API.
package probe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Config struct {
	Protocol  string // chat, responses, anthropic, or gemini
	BaseURL   string // Includes /v1 (/v1beta for Gemini), without the endpoint.
	Key       string
	Model     string // Bare model ID for Gemini.
	Effort    string // Optional low, medium, or high for chat and responses.
	MaxTokens int    // Zero omits the limit; Anthropic requires a positive limit.
	Stream    bool

	Headers   map[string]string // Optional routing headers.
	ExtraBody map[string]any    // Optional top-level JSON routing fields.
}

// Result preserves missing token counts as nil. Input includes Cached reads
// and Anthropic CacheWrite tokens; Output includes Reasoning.
type Result struct {
	Text          string `json:"text"`
	ReturnedModel string `json:"returnedModel"`
	Error         string `json:"error"`
	Status        string `json:"status"`
	Input         *int   `json:"input"`
	Cached        *int   `json:"cached"`
	Output        *int   `json:"output"`
	Reasoning     *int   `json:"reasoning"`
	HTTP          int    `json:"http"`
	TTFTMS        *int64 `json:"ttftMs,omitempty"` // HTTP start to first visible stream delta.

	SystemFingerprint string `json:"systemFingerprint,omitempty"`
	ServiceTier       string `json:"serviceTier,omitempty"`
	FinishReason      string `json:"finishReason,omitempty"`
	RequestID         string `json:"requestId,omitempty"`
	ResponseID        string `json:"responseId,omitempty"`
	CacheWrite        *int   `json:"cacheWrite,omitempty"`
	ModelVersion      string `json:"modelVersion,omitempty"`
}

func Validate(cfg Config) error {
	version := "/v1"
	switch cfg.Protocol {
	case "chat", "responses", "anthropic":
	case "gemini":
		version = "/v1beta"
		if strings.ContainsAny(cfg.Model, "/\\:?#%") || cfg.Model == "." || cfg.Model == ".." {
			return errors.New("expected a bare Gemini model ID")
		}
	default:
		return errors.New("unsupported protocol")
	}
	u, err := url.Parse(cfg.BaseURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" ||
		u.User != nil || strings.ContainsAny(cfg.BaseURL, "?# ") ||
		!strings.HasSuffix(strings.TrimSuffix(u.EscapedPath(), "/"), version) {
		return errors.New("expected an absolute HTTP(S) base URL ending in " + version + " without credentials, query, or fragment")
	}
	if cfg.Key == "" || strings.IndexFunc(cfg.Key, func(r rune) bool { return r < '!' || r > '~' }) >= 0 {
		return errors.New("missing or invalid API key")
	}
	if cfg.Model == "" || strings.TrimSpace(cfg.Model) != cfg.Model || strings.IndexFunc(cfg.Model, unicode.IsControl) >= 0 {
		return errors.New("missing or invalid model")
	}
	if cfg.MaxTokens < 0 || (cfg.Protocol == "anthropic" && cfg.MaxTokens == 0) {
		return errors.New("max tokens must be nonnegative and positive for Anthropic")
	}
	if cfg.Effort != "" {
		if cfg.Protocol != "chat" && cfg.Protocol != "responses" {
			return errors.New("effort is supported only for chat and responses")
		}
		switch cfg.Effort {
		case "low", "medium", "high":
		default:
			return errors.New("effort must be low, medium, or high")
		}
	}
	return validateRouting(cfg.Headers, cfg.ExtraBody)
}

func validateRouting(headers map[string]string, extraBody map[string]any) error {
	seen := make(map[string]bool, len(headers))
	for name, value := range headers {
		if !headerName.MatchString(name) || value == "" || !utf8.ValidString(value) ||
			strings.TrimSpace(value) != value || strings.IndexFunc(value, unicode.IsControl) >= 0 {
			return errors.New("invalid custom header name or value")
		}
		// Some proxies treat underscores and hyphens as equivalent.
		canonical := http.CanonicalHeaderKey(strings.ReplaceAll(name, "_", "-"))
		switch canonical {
		case "Authorization", "Proxy-Authorization", "Proxy-Authenticate", "Cookie", "Set-Cookie",
			"Api-Key", "X-Api-Key", "X-Goog-Api-Key", "X-Auth-Token", "Anthropic-Version", "Host",
			"Content-Type", "Content-Length", "Content-Encoding", "Accept", "Accept-Encoding",
			"Connection", "Proxy-Connection", "Keep-Alive", "Transfer-Encoding", "Te", "Trailer",
			"Upgrade", "Expect", "Idempotency-Key", "X-Idempotency-Key":
			return errors.New("reserved custom header")
		}
		if seen[canonical] {
			return errors.New("duplicate custom header")
		}
		seen[canonical] = true
	}
	for name := range extraBody {
		if name == "" || !utf8.ValidString(name) || strings.TrimSpace(name) != name || strings.IndexFunc(name, unicode.IsControl) >= 0 {
			return errors.New("invalid extra body field name")
		}
		if reservedBodyField(name) {
			return errors.New("reserved extra body field")
		}
	}
	if len(extraBody) > 0 {
		if _, err := json.Marshal(extraBody); err != nil {
			return errors.New("extra body must be JSON encodable")
		}
	}
	return nil
}

// RFC 9110 field names are nonempty ASCII tokens.
var headerName = regexp.MustCompile("^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")

// Reserve fields across all protocols, even when an option is omitted. Match
// camelCase and snake_case aliases without changing extension keys on the wire.
func reservedBodyField(name string) bool {
	name = strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(name, "_", ""), "-", ""))
	switch name {
	case "model", "models", "modelid", "messages", "input", "prompt", "system", "instructions",
		"content", "contents", "parts", "systemprompt", "systeminstruction", "cachedcontent",
		"conversation", "previousresponseid", "generationconfig", "maxtokens", "maxcompletiontokens",
		"maxoutputtokens", "maxnewtokens", "reasoning", "reasoningeffort", "thinking", "thinkingconfig",
		"enablethinking", "thinkingbudget", "thinkinglevel", "effort", "budgettokens", "reasoningbudget",
		"chattemplate", "chattemplatekwargs", "contextmanagement", "truncation", "safetysettings",
		"temperature", "topp", "topk", "minp", "seed", "stop", "stopsequences", "presencepenalty",
		"frequencypenalty", "repetitionpenalty", "logitbias", "logprobs", "toplogprobs", "prediction",
		"responseformat", "text", "outputconfig", "outputformat", "modalities", "audio", "verbosity",
		"responsemimetype", "responseschema", "responsemodalities", "store", "include",
		"tools", "toolchoice", "toolconfig", "toolcalls", "paralleltoolcalls", "maxtoolcalls",
		"functions", "functioncall", "functiondeclarations", "functioncallingconfig", "mcpservers",
		"plugins", "websearchoptions", "websearch", "enablesearch", "searchparameters",
		"stream", "streamoptions", "background", "n", "bestof", "candidatecount", "numreturnsequences",
		"batch", "batchsize", "requests", "numgenerations", "fallbacks", "retries", "numretries",
		"maxretries", "extrabody", "apikey", "authorization":
		return true
	}
	return false
}

const maxResponse = 2 << 20

// Run reports protocol completion, leaving evaluation of the text to the caller.
// The context and client control the timeout.
func Run(ctx context.Context, client *http.Client, cfg Config, prompt string) Result {
	if err := Validate(cfg); err != nil {
		return Result{Status: "error", Error: err.Error()}
	}
	if client == nil {
		return Result{Status: "error", Error: "missing HTTP client"}
	}
	req, err := request(ctx, cfg, prompt)
	if err != nil {
		return Result{Status: "error", Error: "cannot build request"}
	}
	// Do not follow redirects or change the caller's client policy.
	one := *client
	one.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	start := time.Now()
	resp, err := one.Do(req)
	if err != nil {
		return transportError(err, 0)
	}
	defer resp.Body.Close()
	r := readResponse(ctx, resp, cfg, start)
	for _, name := range []string{"X-Request-Id", "Request-Id", "X-Goog-Request-Id"} {
		if id := resp.Header.Get(name); id != "" {
			r.RequestID = id
			break
		}
	}
	// Providers can echo credentials even in otherwise valid identifiers.
	for _, field := range []*string{&r.RequestID, &r.ResponseID, &r.SystemFingerprint, &r.ServiceTier, &r.FinishReason, &r.ModelVersion} {
		if !publicID.MatchString(*field) || cfg.echoesCredential(*field) {
			*field = ""
		}
	}
	if cfg.Protocol == "gemini" && r.ModelVersion == "" || cfg.echoesCredential(r.ReturnedModel) {
		r.ReturnedModel = ""
	}
	return r
}

var publicID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

func (cfg Config) echoesCredential(value string) bool {
	if strings.Contains(value, cfg.Key) {
		return true
	}
	for _, header := range cfg.Headers {
		if strings.Contains(value, header) {
			return true
		}
	}
	return false
}

func readResponse(ctx context.Context, resp *http.Response, cfg Config, start time.Time) Result {
	const maxError = 64 << 10
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		data, err := io.ReadAll(io.LimitReader(resp.Body, maxError+1))
		if err != nil {
			return transportError(err, resp.StatusCode)
		}
		msg := "unsuccessful HTTP status"
		var envelope struct {
			Error *json.RawMessage `json:"error"`
		}
		if len(data) <= maxError && json.Unmarshal(data, &envelope) == nil {
			msg = describeError(msg, envelope.Error)
		}
		return Result{Status: "error", HTTP: resp.StatusCode, Error: msg}
	}
	if cfg.Stream {
		result := readStream(ctx, cfg.Protocol, resp.Body, start)
		result.HTTP = resp.StatusCode
		return result
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if len(data) > maxResponse {
		return Result{Status: "error", HTTP: resp.StatusCode, Error: "model response exceeds 2 MiB"}
	}
	if err != nil {
		return transportError(err, resp.StatusCode)
	}
	result := decode(cfg.Protocol, data)
	result.HTTP = resp.StatusCode
	return result
}

// Transport errors can contain URLs, headers or server-supplied text.
func transportError(err error, code int) Result {
	var networkErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &networkErr) && networkErr.Timeout()) {
		return Result{HTTP: code, Status: "timeout", Error: "request timed out"}
	}
	if errors.Is(err, context.Canceled) {
		return Result{HTTP: code, Status: "error", Error: "request canceled"}
	}
	return Result{HTTP: code, Status: "error", Error: "HTTP transport failure"}
}

func request(ctx context.Context, cfg Config, prompt string) (*http.Request, error) {
	var endpoint string
	body := make(map[string]any)
	headers := make(http.Header)
	maps.Copy(body, cfg.ExtraBody)
	for name, value := range cfg.Headers {
		headers.Set(name, value)
	}
	headers.Set("Content-Type", "application/json")
	if cfg.Stream {
		headers.Set("Accept", "text/event-stream")
	}
	if cfg.Protocol != "gemini" {
		body["model"] = cfg.Model
		body["stream"] = cfg.Stream
	}
	if cfg.Protocol == "chat" || cfg.Protocol == "anthropic" {
		body["messages"] = []map[string]string{{"role": "user", "content": prompt}}
	}
	switch cfg.Protocol {
	case "chat":
		endpoint = "/chat/completions"
		if cfg.Stream {
			body["stream_options"] = map[string]bool{"include_usage": true}
		}
		headers.Set("Authorization", "Bearer "+cfg.Key)
		if cfg.MaxTokens > 0 {
			body["max_completion_tokens"] = cfg.MaxTokens
		}
		if cfg.Effort != "" {
			body["reasoning_effort"] = cfg.Effort
		}
	case "responses":
		endpoint = "/responses"
		headers.Set("Authorization", "Bearer "+cfg.Key)
		body["input"] = prompt
		if cfg.MaxTokens > 0 {
			body["max_output_tokens"] = cfg.MaxTokens
		}
		if cfg.Effort != "" {
			body["reasoning"] = map[string]string{"effort": cfg.Effort}
		}
	case "anthropic":
		endpoint = "/messages"
		headers.Set("X-Api-Key", cfg.Key)
		headers.Set("Anthropic-Version", "2023-06-01")
		body["max_tokens"] = cfg.MaxTokens
	case "gemini":
		endpoint = "/models/" + url.PathEscape(cfg.Model)
		if cfg.Stream {
			endpoint += ":streamGenerateContent?alt=sse"
		} else {
			endpoint += ":generateContent"
		}
		headers.Set("X-Goog-Api-Key", cfg.Key)
		body["contents"] = []map[string]any{{"role": "user", "parts": []map[string]string{{"text": prompt}}}}
		if cfg.MaxTokens > 0 {
			body["generationConfig"] = map[string]int{"maxOutputTokens": cfg.MaxTokens}
		}
	}
	data, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(cfg.BaseURL, "/")+endpoint, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	req.Header = headers
	req.GetBody = nil // Keep the POST body non-replayable.
	return req, nil
}
