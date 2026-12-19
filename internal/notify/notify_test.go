package notify

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestValidate(t *testing.T) {
	for _, ch := range []Channel{
		{"dingtalk", "https://example.com/robot/send?access_token=abc", ""},
		{"bark", "https://example.com/base/key", ""},
		{"telegram", "@my_channel", "123:abc-DEF_1"},
		{"webhook", "http://localhost:8080", ""},
	} {
		if err := Validate(ch); err != nil {
			t.Errorf("%s: %v", ch.Kind, err)
		}
	}
	for _, ch := range []Channel{
		{"private", "https://example.com", ""},
		{"dingtalk", "", "private"},
		{"dingtalk", "https://example.com/?token=%private", ""},
		{"dingtalk", "https://example.com", " "},
		{"bark", "https://example.com/", ""},
		{"bark", "https://example.com/key", "private"},
		{"telegram", "", "private"},
		{"telegram", "123", ""},
		{"telegram", "https://private", "123:abc"},
		{"telegram", "123", "private/other"},
		{"webhook", "https://example.com", "private"},
		{"webhook", "ftp://private", ""},
		{"webhook", "https:///private", ""},
		{"webhook", "https://private@example.com", ""},
		{"webhook", "https://example.com/#private", ""},
	} {
		if err := Validate(ch); err == nil || strings.Contains(err.Error(), "private") {
			t.Errorf("%+v: expected safe validation error, got %v", ch, err)
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Intercept the fixed Telegram endpoint before any network I/O.
func localClient(t *testing.T, server *httptest.Server) *http.Client {
	t.Helper()
	target, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host == "api.telegram.org" {
			if r.URL.Scheme != "https" || r.URL.Path != "/bot123:private/sendMessage" {
				t.Errorf("wrong Telegram endpoint: %s", r.URL)
			}
			r = r.Clone(r.Context())
			r.URL.Scheme, r.URL.Host = target.Scheme, target.Host
		}
		if r.URL.Host != target.Host {
			return nil, errors.New("unexpected external endpoint")
		}
		return server.Client().Transport.RoundTrip(r)
	})}
}

func TestSend(t *testing.T) {
	const text = "提醒\n\"&?/+"
	for _, tc := range []struct {
		name, kind, path, secret string
		payload                  map[string]any
		response                 string
	}{
		{"signed", "dingtalk", "/robot/send?access_token=a%2Bb", "SECprivate",
			map[string]any{"msgtype": "text", "text": map[string]any{"content": text}}, `{"errcode":0,"errmsg":"ok"}`},
		{"unsigned", "dingtalk", "/robot/send?access_token=a%2Bb", "",
			map[string]any{"msgtype": "text", "text": map[string]any{"content": text}}, `{"errcode":0}`},
		{"bark", "bark", "/base/private", "", map[string]any{"body": text}, `{"code":200}`},
		{"telegram", "telegram", "-100123", "123:private", map[string]any{"chat_id": "-100123", "text": text}, `{"ok":true,"result":{}}`},
		{"webhook", "webhook", "/hook?token=private", "", map[string]any{"text": text}, "accepted"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" {
					t.Errorf("unexpected request: %s %v", r.Method, r.Header)
				}
				var got map[string]any
				if err := json.NewDecoder(r.Body).Decode(&got); err != nil || !reflect.DeepEqual(got, tc.payload) {
					t.Errorf("payload = %v, error = %v", got, err)
				}
				if tc.name == "signed" {
					q := r.URL.Query()
					ts := q.Get("timestamp")
					ms, err := strconv.ParseInt(ts, 10, 64)
					if err != nil || time.Since(time.UnixMilli(ms)).Abs() > time.Minute {
						t.Errorf("invalid millisecond timestamp %q", ts)
					}
					mac := hmac.New(sha256.New, []byte(tc.secret))
					mac.Write([]byte(ts + "\n" + tc.secret))
					if r.URL.Path != "/robot/send" || q.Get("access_token") != "a+b" || q.Get("sign") != base64.StdEncoding.EncodeToString(mac.Sum(nil)) {
						t.Error("incorrect signed URL")
					}
				} else if tc.kind != "telegram" && r.RequestURI != tc.path {
					t.Errorf("request URI = %s, want %s", r.RequestURI, tc.path)
				}
				if _, err := io.WriteString(w, tc.response); err != nil {
					t.Error(err)
				}
			}))
			defer server.Close()
			ch := Channel{tc.kind, server.URL + tc.path, tc.secret}
			if tc.kind == "telegram" {
				ch.URL = tc.path
			}
			if err := Send(t.Context(), localClient(t, server), ch, text); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestSendFailures(t *testing.T) {
	for _, tc := range []struct {
		kind   string
		status int
		body   string
	}{
		{"dingtalk", 200, `{"errcode":310000,"errmsg":"private"}`},
		{"dingtalk", 200, `{}`},
		{"dingtalk", 200, `{"errcode":null}`},
		{"dingtalk", 200, `{"errcode":0}private`},
		{"bark", 200, `{"code":400,"message":"private"}`},
		{"bark", 200, `{"code":"200"}`},
		{"telegram", 200, `{"ok":false,"description":"private"}`},
		{"telegram", 200, ""},
		{"telegram", 401, `{"ok":true}`},
		{"webhook", 500, "private"},
		{"webhook", 302, "private"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/private" && tc.kind != "telegram" {
					t.Error("unexpected redirect")
				}
				w.Header().Set("Location", "/redirect")
				w.WriteHeader(tc.status)
				if _, err := io.WriteString(w, tc.body); err != nil {
					t.Error(err)
				}
			}))
			defer server.Close()
			ch := Channel{Kind: tc.kind, URL: server.URL + "/private"}
			if tc.kind == "telegram" {
				ch.URL, ch.Secret = "-100123", "123:private"
			}
			err := Send(t.Context(), localClient(t, server), ch, "private")
			if err == nil || strings.Contains(err.Error(), "private") {
				t.Fatalf("expected safe delivery error, got %v", err)
			}
		})
	}
}

func TestTransportErrorAndCancellation(t *testing.T) {
	ch := Channel{"telegram", "123", "123:private"}
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		return nil, errors.New("private transport error")
	})}
	if err := Send(t.Context(), client, ch, "message"); err == nil || strings.Contains(err.Error(), "private") {
		t.Fatalf("expected safe transport error, got %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := Send(ctx, client, ch, "message"); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
}
