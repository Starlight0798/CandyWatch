package notify

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func mockResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}
}

func TestTelegramQueryAuthorization(t *testing.T) {
	menu := TelegramMenu()
	if err := validateButtons(menu); err != nil {
		t.Fatal(err)
	}
	for _, row := range menu {
		for _, b := range row {
			for _, payload := range []string{
				`{"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"COMMAND"}}`,
				`{"callback_query":{"id":"id","message":{"chat":{"id":42,"type":"private"}},"from":{"id":42},"data":"COMMAND"}}`,
			} {
				check := func(body, want string) {
					t.Helper()
					var u telegramUpdate
					if err := json.Unmarshal([]byte(body), &u); err != nil {
						t.Fatal(err)
					}
					if got := u.command(42); got != want {
						t.Fatalf("%s: got %q, want %q", body, got, want)
					}
				}
				body := strings.Replace(payload, "COMMAND", b.Data, 1)
				check(body, strings.TrimPrefix(b.Data, "/"))
				check(strings.Replace(body, "private", "group", 1), "")
				check(strings.Replace(body, `"from":{"id":42`, `"from":{"id":43`, 1), "")
				check(strings.Replace(body, `"from":{"id":42`, `"from":{"id":42,"is_bot":true`, 1), "")
				check(strings.Replace(body, b.Data, b.Data+" extra", 1), "")
				check(strings.Replace(body, b.Data, "/daily", 1), "")
			}
		}
	}
}

func TestSendMessage(t *testing.T) {
	msg := Message{Text: "plain", HTML: "<b>rich</b>", Buttons: [][]Button{
		{{Text: "Status", Data: "status"}},
		{{Text: "Site", URL: "https://example.org"}},
	}}
	for _, tc := range []struct {
		ch   Channel
		want string
		ack  string
	}{
		{Channel{"telegram", "42", "123:private"}, `{"chat_id":"42","text":"<b>rich</b>","parse_mode":"HTML","reply_markup":{"inline_keyboard":[[{"text":"Status","callback_data":"status"}],[{"text":"Site","url":"https://example.org"}]]}}`, `{"ok":true}`},
		{Channel{"webhook", "https://example.org/hook", ""}, `{"text":"plain"}`, ""},
		{Channel{"bark", "https://example.org/key", ""}, `{"body":"plain"}`, `{"code":200}`},
		{Channel{"dingtalk", "https://example.org/hook", ""}, `{"msgtype":"text","text":{"content":"plain"}}`, `{"errcode":0}`},
	} {
		client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			var got, want map[string]any
			if err := json.Unmarshal([]byte(tc.want), &want); err != nil {
				t.Fatal(err)
			}
			if err := json.NewDecoder(r.Body).Decode(&got); err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("%s payload = %v, err = %v", tc.ch.Kind, got, err)
			}
			return mockResponse(200, tc.ack), nil
		})}
		if err := SendMessage(t.Context(), client, tc.ch, msg); err != nil {
			t.Fatal(err)
		}
	}
}

func TestInvalidTelegramButtons(t *testing.T) {
	client := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected request")
		return nil, nil
	})}
	for _, b := range []Button{
		{Text: "empty"}, {Text: "both", URL: "https://example.org", Data: "help"},
		{Text: "long", Data: strings.Repeat("界", 22)}, {Text: "invalid", URL: "file:///private"},
	} {
		msg := Message{Text: "test", Buttons: [][]Button{{b}}}
		if err := SendMessage(t.Context(), client, Channel{"telegram", "42", "123:private"}, msg); err == nil {
			t.Errorf("accepted %+v", b)
		}
	}
}

func TestPollRequiresPrivateDestination(t *testing.T) {
	client := &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected request")
		return nil, nil
	})}
	for _, ch := range []Channel{
		{"telegram", "@channel", "123:private"}, {"telegram", "-42", "123:private"},
		{"telegram", "0", "123:private"}, {"telegram", "42", "private/invalid"},
		{"webhook", "https://example.org", ""},
	} {
		var reported error
		Poll(t.Context(), client, ch, func(string) (Message, error) {
			t.Fatal("unexpected command")
			return Message{}, nil
		}, func(err error) { reported = err })
		if reported == nil || strings.Contains(reported.Error(), "123:private") || strings.Contains(reported.Error(), "private/invalid") {
			t.Fatalf("expected safe configuration error, got %v", reported)
		}
	}
}

func TestPoll(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	const batch = `{"ok":true,"result":[
		{"update_id":10,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/start"}},
		{"update_id":11,"message":{"chat":{"id":42,"type":"group"},"from":{"id":42},"text":"/help"}},
		{"update_id":12,"message":{"chat":{"id":42,"type":"private"},"from":{"id":13},"text":"/status"}},
		{"update_id":13,"message":{"chat":{"id":13,"type":"private"},"from":{"id":42},"text":"/alerts"}},
		{"update_id":14,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"status"}},
		{"update_id":15,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/delete"}},
		{"update_id":16,"callback_query":{"id":"a","from":{"id":13},"message":{"chat":{"id":42,"type":"private"}},"data":"report"}},
		{"update_id":17,"callback_query":{"id":"b","from":{"id":42},"message":{"chat":{"id":13,"type":"private"}},"data":"report"}},
		{"update_id":18,"callback_query":{"id":"c","from":{"id":42},"message":{"chat":{"id":42,"type":"group"}},"data":"report"}},
		{"update_id":19,"callback_query":{"id":"d","from":{"id":42},"data":"status"}},
		{"update_id":20,"callback_query":{"id":"e","from":{"id":42},"message":{"chat":{"id":42,"type":"private"}},"data":"delete"}},
		{"update_id":21,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/start"}},
		{"update_id":22,"callback_query":{"id":"valid","from":{"id":42},"message":{"chat":{"id":42,"type":"private"},"from":{"id":123,"is_bot":true}},"data":"status"}},
		{"update_id":23,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/alerts"}},
		{"update_id":24,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/report"}},
		{"update_id":25,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/cost"}},
		{"update_id":26,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/help"}},
		{"update_id":27,"edited_message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/start"}}
	]}`
	var commands, sent []string
	var polls, reports int
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var p map[string]any
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			t.Fatal(err)
		}
		if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
			t.Fatal("expected JSON POST")
		}
		switch r.URL.String() {
		case "https://api.telegram.org/bot123:private/getUpdates":
			polls++
			if !reflect.DeepEqual(p["allowed_updates"], []any{"message", "callback_query"}) {
				t.Fatal(p)
			}
			switch polls {
			case 1:
				if p["offset"] != -1.0 || p["timeout"] != 0.0 {
					t.Fatal(p)
				}
				return mockResponse(200, `{"ok":true,"result":[{"update_id":10,"message":{"chat":{"id":42,"type":"private"},"from":{"id":42},"text":"/start"}}]}`), nil
			case 2:
				if p["offset"] != 11.0 || p["timeout"].(float64) <= 0 {
					t.Fatal(p)
				}
				return mockResponse(200, batch), nil
			case 3:
				if p["offset"] != 28.0 {
					t.Fatal(p)
				}
				cancel()
				return nil, r.Context().Err()
			}
		case "https://api.telegram.org/bot123:private/answerCallbackQuery":
			if p["callback_query_id"] != "valid" {
				t.Fatal(p)
			}
			sent = append(sent, "ack")
			return mockResponse(200, `{"ok":true,"result":true}`), nil
		case "https://api.telegram.org/bot123:private/sendMessage":
			if p["chat_id"] != "42" || p["parse_mode"] != "HTML" {
				t.Fatal(p)
			}
			sent = append(sent, p["text"].(string))
			if p["text"] == "report" {
				return mockResponse(500, "private"), nil
			}
			return mockResponse(200, `{"ok":true}`), nil
		}
		t.Fatal("unexpected request")
		return nil, nil
	})}
	Poll(ctx, client, Channel{"telegram", "42", "123:private"}, func(cmd string) (Message, error) {
		commands = append(commands, cmd)
		if cmd == "alerts" {
			return Message{}, errors.New("private")
		}
		return Message{HTML: cmd}, nil
	}, func(err error) {
		reports++
		if reports > 2 || strings.Contains(err.Error(), "private") {
			t.Fatalf("unexpected report: %v", err)
		}
	})
	if reports != 2 || polls != 3 || !slices.Equal(commands, []string{"start", "status", "alerts", "report", "cost", "help"}) ||
		!slices.Equal(sent, []string{"start", "ack", "status", "report", "cost", "help"}) {
		t.Fatalf("polls=%d reports=%d commands=%v sent=%v", polls, reports, commands, sent)
	}
}

func TestPollBackoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		start := time.Now()
		var calls, reports int
		client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			var p struct{ Offset int }
			if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
				t.Fatal(err)
			}
			calls++
			if (calls <= 4 && p.Offset != -1) || (calls > 4 && p.Offset != 0) {
				t.Fatalf("call %d offset %d", calls, p.Offset)
			}
			switch calls {
			case 1:
				return nil, errors.New("private transport error")
			case 2:
				return mockResponse(200, `{"ok":true,"result":null}`), nil
			case 3:
				return mockResponse(429, `{"ok":false,"description":"private","parameters":{"retry_after":7}}`), nil
			case 4:
				return mockResponse(200, `{"ok":true,"result":[]}`), nil
			case 5, 6:
				return mockResponse(200, `{"ok":false,"description":"private"}`), nil
			}
			t.Fatal("unexpected retry")
			return nil, nil
		})}
		Poll(ctx, client, Channel{"telegram", "42", "123:private"}, func(string) (Message, error) {
			t.Fatal("unexpected command")
			return Message{}, nil
		}, func(err error) {
			if strings.Contains(err.Error(), "private") {
				t.Fatal(err)
			}
			reports++
			if reports == 5 {
				cancel()
			}
		})
		if calls != 6 || time.Since(start) != 11*time.Second {
			t.Fatalf("%d calls in %v", calls, time.Since(start))
		}
	})
}
