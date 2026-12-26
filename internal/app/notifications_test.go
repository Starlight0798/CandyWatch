package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func notificationApp(t *testing.T, ch Channel) *App {
	t.Helper()
	s, err := open(filepath.Join(t.TempDir(), "test.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	key := rand.Text()
	ch.ID = "alerts"
	ch.Name = "alerts"
	cfg := Config{Providers: []Provider{{ID: "p", Name: "site", Enabled: true}}, Connections: []Connection{{ID: "g", Name: "group", Provider: "p", BaseURL: "http://127.0.0.1/v1", Key: &key, Enabled: true, Multiplier: 1, Protocol: "chat"}}, Channels: []Channel{ch}, Monitors: []Monitor{{ID: "m", Name: "model <&>", Connection: "g", Model: "foo", Interval: 120, Timeout: 10, Consecutive: 1, Recovery: 1, Failures: 1, Window: 1, Channels: []string{ch.ID}}}}
	cfg.initPricing()
	if err = a.update(cfg); err != nil {
		t.Fatal(err)
	}
	return a
}
func sample(t *testing.T, a *App, now int64, status string, httpCode int, ms int64) {
	t.Helper()
	m := a.cfg.Monitors[0]
	st := a.states[m.ID]
	st.Last = &Run{At: now, Result: probe.Result{Status: status, HTTP: httpCode, Text: "<b>42</b>"}, Question: &candy.Question{Answer: 23}, MS: ms}
	st.observe(m, status)
	if err := a.store.transaction(func(tx *sql.Tx) error {
		if err := a.observeAlerts(tx, m, st, now); err != nil {
			return err
		}
		return saveState(tx, m.ID, st)
	}); err != nil {
		t.Fatal(err)
	}
}
func pending(t *testing.T, a *App, want int) {
	t.Helper()
	var n int
	if err := a.store.QueryRow(`SELECT count(*) FROM outbox`).Scan(&n); err != nil || n != want {
		t.Fatalf("pending %d want %d: %v", n, want, err)
	}
}
func TestV2ProgressMigration(t *testing.T) {
	a := notificationApp(t, Channel{Kind: "webhook", URL: new("https://example.org/")})
	s := a.store
	st := a.states["m"]
	st.CandyVersion, st.Used, st.Previous = 2, 7, 21
	st.Spent, st.SpentCNY, st.ResetAt = 2, 12, time.Now().Add(time.Hour).Unix()
	st.Inputs, st.InputHigh, st.Quality = []int{150}, true, true
	st.Recent, st.Window, st.Bad, st.Offline = "-", "-", 1, true
	st.Incidents = map[string]incident{"offline": {}, "quality": {}, "drift": {}, "peer": {}, "fingerprint": {}}
	storageExec(t, s, `UPDATE states SET data=? WHERE id='m'`, encoded(st.Progress))
	storageExec(t, s, `INSERT INTO context_notify VALUES('m','{"High":true,"Inputs":[150]}')`)
	for _, topic := range []string{"quality", "reminder:input", "drift", "peer", "fingerprint", "context:baseline", "offline"} {
		storageExec(t, s, `INSERT INTO outbox(channel,monitor,topic,due,attempt,data) VALUES('alerts','m',?,1,0,'{}')`, topic)
	}
	restarted, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	got := restarted.states["m"]
	if got.CandyVersion != candy.Version || got.Usage != st.Usage || !got.Offline || len(got.Incidents) != 1 ||
		got.InputHigh || len(got.Inputs) != 0 || got.Quality || got.Recent != "" || got.Window != "" || got.Bad != 0 {
		t.Fatalf("migrated progress: %+v", got.Progress)
	}
	storageCount(t, s, candy.Version, `SELECT data->>'candyVersion' FROM states WHERE id='m'`)
	storageCount(t, s, 0, `SELECT count(*) FROM context_notify`)
	pending(t, restarted, 1)
	storageCount(t, s, 1, `SELECT count(*) FROM outbox WHERE topic='offline'`)
}

func TestNotificationRetryAcrossRestart(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(503) }))
	defer server.Close()
	a := notificationApp(t, Channel{Kind: "webhook", URL: &server.URL})
	now := time.Now().Unix()
	sample(t, a, now, "wrong", 200, 50)
	pump := func(at int64) {
		a.Lock()
		err := a.pump(at)
		a.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		a.wg.Wait()
	}
	for i, delay := range []int64{10, 60, 300} {
		pump(now)
		var due int64
		var attempt int
		if err := a.store.QueryRow(`SELECT attempt,due FROM outbox`).Scan(&attempt, &due); err != nil {
			t.Fatal(err)
		}
		events, err := a.store.events()
		if err != nil {
			t.Fatal(err)
		}
		if attempt != i+1 || due != events[0].At+delay || !strings.Contains(events[0].Error, "后重试") {
			t.Fatal(attempt, due, events)
		}
		a, err = newApp(a.store)
		if err != nil {
			t.Fatal(err)
		}
		pump(due - 1)
		if calls.Load() != int32(attempt) {
			t.Fatal("early send")
		}
		now = due
	}
	pump(now)
	pending(t, a, 0)
	if calls.Load() != 4 {
		t.Fatal(calls.Load())
	}
	events, err := a.store.events()
	if err != nil || !strings.Contains(events[0].Error, "重试已用完") {
		t.Fatal(err, events)
	}
}

func TestTelegramAlertButtons(t *testing.T) {
	owner, token := "123", rand.Text()
	a := notificationApp(t, Channel{Kind: "telegram", URL: &owner, Secret: &token, SiteURL: "https://example.org/", Bot: true})
	sample(t, a, time.Now().Unix(), "wrong", 200, 40)
	var raw []byte
	if err := a.store.QueryRow(`SELECT data FROM outbox`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var env envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	buttons := env.Message.Buttons
	if len(buttons) != 2 || buttons[0][0].URL != "https://example.org/?monitor=m" || buttons[1][0].Data != "/incidents" || buttons[1][1].Data != "/health" || buttons[1][2].Data != "/start" {
		t.Fatal(buttons)
	}
}

func TestReminderRecoveryAndScope(t *testing.T) {
	owner, token := "123", rand.Text()
	a := notificationApp(t, Channel{Kind: "telegram", URL: &owner, Secret: &token, SiteURL: "https://example.org/", RemindAfter: 30, RemindEvery: 120})
	now := time.Now().Unix()
	sample(t, a, now, "wrong", 200, 40)
	var raw []byte
	var env envelope
	if err := a.store.QueryRow(`SELECT data FROM outbox`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(env.Message.HTML, "&lt;b&gt;42&lt;/b&gt;") || !strings.Contains(env.Message.Text, "正确答案：23") || env.Message.Buttons[0][1].URL != "https://example.org/?monitor=m&tab=history" {
		t.Fatal(env.Message)
	}
	for _, tc := range []struct {
		minutes int64
		want    int
	}{{29, 1}, {30, 2}, {149, 2}, {150, 3}} {
		if err := a.checkIncidents(now + tc.minutes*60); err != nil {
			t.Fatal(err)
		}
		pending(t, a, tc.want)
		var err error
		a, err = newApp(a.store)
		if err != nil {
			t.Fatal(err)
		}
	}
	sample(t, a, now+151*60, "pass", 200, 70)
	pending(t, a, 1)
	if err := a.checkIncidents(now + 400*60); err != nil {
		t.Fatal(err)
	}
	pending(t, a, 1)
	events, err := a.store.events()
	if err != nil || !strings.Contains(events[0].Message, "异常持续 2h31m0s") {
		t.Fatal(err, events)
	}
	if err := a.queueSummary(a.cfg.Channels[0], "/daily", time.Now()); err != nil {
		t.Fatal(err)
	}
	pending(t, a, 2)
	c := a.cfg.public()
	c.Monitors = []Monitor{a.cfg.Monitors[0]}
	c.Monitors[0].Channels = []string{}
	if err := a.update(c); err != nil {
		t.Fatal(err)
	}
	pending(t, a, 0)
}
func TestNotificationRules(t *testing.T) {
	addr := "http://127.0.0.1/hook"
	a := notificationApp(t, Channel{Kind: "webhook", URL: &addr, AuthFailed: true, LatencyMS: 100, BudgetWarning: true, BudgetExhausted: true, RunsExhausted: true})
	limit, price := 1, 1.
	c := a.cfg.public()
	c.Monitors = []Monitor{a.cfg.Monitors[0]}
	c.Monitors[0].RunLimit = &limit
	c.Monitors[0].InputPrice = &price
	c.Monitors[0].OutputPrice = &price
	c.Connections[0].DailyBudget = &price
	if err := a.update(c); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	sample(t, a, now, "error", 401, 101)
	sample(t, a, now, "error", 403, 120)
	pending(t, a, 3)
	sample(t, a, now, "timeout", 0, 120)
	pending(t, a, 3)
	sample(t, a, now, "pass", 200, 100)
	pending(t, a, 3)
	if got := a.additionalAlerts("alerts", "m"); len(got) != 0 {
		t.Fatal(got)
	}
	st := a.states["m"]
	st.Spent = 0.8
	st.Used = 1
	for range 2 {
		if err := a.checkIncidents(now); err != nil {
			t.Fatal(err)
		}
	}
	if got := a.additionalAlerts("alerts", "m"); len(got) != 2 || !strings.Contains(strings.Join(got, ""), "分组每日预算预警") {
		t.Fatal(got)
	}
	if err := a.resetRuns("m"); err != nil {
		t.Fatal(err)
	}
	st.Spent = 1
	if err := a.checkIncidents(now); err != nil {
		t.Fatal(err)
	}
	if got := a.additionalAlerts("alerts", "m"); len(got) != 1 || got[0] != "分组每日预算耗尽" {
		t.Fatal(got)
	}
	if err := a.checkIncidents(st.ResetAt); err != nil {
		t.Fatal(err)
	}
	if got := a.additionalAlerts("alerts", "m"); len(got) != 0 {
		t.Fatal(got)
	}
}
func TestScheduleDailyOnce(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(204) }))
	defer s.Close()
	a := notificationApp(t, Channel{Kind: "webhook", URL: &s.URL, Startup: true, ReportTime: "09:00"})
	tick := func(hour, want int, start bool) {
		t.Helper()
		now := time.Date(2026, 5, 19, hour, 0, 0, 0, time.Local)
		if err := a.notifications(t.Context(), now, start); err != nil {
			t.Fatal(err)
		}
		a.wg.Wait()
		if int(calls.Load()) != want {
			t.Fatal(hour, calls.Load())
		}
	}
	tick(8, 1, true)
	tick(9, 2, false)
	tick(10, 2, false)
	var err error
	a, err = newApp(a.store)
	if err != nil {
		t.Fatal(err)
	}
	tick(11, 3, true)
	tick(12, 3, false)
}

type botTransport func(*http.Request) (*http.Response, error)

func (fn botTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }
func TestBotQueryIntegration(t *testing.T) {
	owner, token := "123", rand.Text()
	a := notificationApp(t, Channel{Kind: "telegram", URL: &owner, Secret: &token, Bot: true})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var reply string
	var count int
	a.client.Transport = botTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		body := `{"ok":true,"result":[]}`
		switch {
		case strings.HasSuffix(r.URL.Path, "/getUpdates"):
			count++
			if count == 2 {
				body = `{"ok":true,"result":[{"update_id":7,"message":{"chat":{"type":"private","id":123},"from":{"id":123},"text":"/status"}}]}`
			} else if count > 2 {
				<-ctx.Done()
				return nil, ctx.Err()
			}
		case strings.HasSuffix(r.URL.Path, "/sendMessage"):
			var payload struct{ Text string }
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				return nil, err
			}
			reply = payload.Text
			cancel()
		default:
			return nil, fmt.Errorf("unexpected operation")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	if err := a.notifications(ctx, time.Now(), true); err != nil {
		t.Fatal(err)
	}
	a.wg.Wait()
	if !strings.Contains(reply, "当前状态") || !strings.Contains(reply, "model <&>") {
		t.Fatal(reply)
	}
}
func TestInvalidNotificationSettings(t *testing.T) {
	owner, token := "123", rand.Text()
	a := notificationApp(t, Channel{Kind: "telegram", URL: &owner, Secret: &token, Bot: true})
	for _, change := range []func(*Channel){func(ch *Channel) { ch.ReportTime = "9:00" }, func(ch *Channel) { ch.RemindAfter = 1 }, func(ch *Channel) { ch.LatencyMS = -1 }, func(ch *Channel) { ch.SiteURL = "https://example.com/path" }, func(ch *Channel) { group := "-123"; ch.URL = &group }} {
		c := a.cfg.public()
		change(&c.Channels[0])
		if err := a.update(c); err == nil {
			t.Fatal("invalid settings accepted")
		}
	}
	c := a.cfg.public()
	dup := a.cfg.Channels[0]
	dup.ID = "dup"
	c.Channels = append(c.Channels, dup)
	if err := a.update(c); err == nil {
		t.Fatal("duplicate poller accepted")
	}
}
