package app

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
)

func TestAppLifecycle(t *testing.T) {
	key, secret := rand.Text(), rand.Text()
	var mu sync.Mutex
	prompts := map[string][]string{}
	var messages []string
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/chat/completions", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+key {
			t.Error("missing or incorrect chat key")
		}
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) != 1 || req.Messages[0].Role != "user" {
			t.Errorf("invalid chat request: %+v, %v", req, err)
			return
		}
		prompt := req.Messages[0].Content
		mu.Lock()
		prompts[req.Model] = append(prompts[req.Model], prompt)
		fail := req.Model == "alpha" && len(prompts[req.Model]) == 1
		mu.Unlock()

		// Solve from the actual request, independently of the stored answer.
		body, _, _ := strings.Cut(prompt, "ASCII")
		counts := regexp.MustCompile(`[0-9]+`).FindAllString(body, -1)
		var a, b, c, d, e, f int
		if _, err := fmt.Sscan(strings.Join(counts, " "), &a, &b, &c, &d, &e, &f); len(counts) != 6 || err != nil {
			t.Errorf("invalid inventory %v: %v", counts, err)
			return
		}
		answer := c + f + 2 + min(max(a, b), max(d, e), b+d, a+e)
		if fail {
			answer++
		}
		if _, err := fmt.Fprintf(w, `{"choices":[{"finish_reason":"stop","message":{"content":"%d"}}],"usage":{"prompt_tokens":7,"completion_tokens":2}}`, answer); err != nil {
			t.Error(err)
		}
	})
	mux.HandleFunc("POST /hook", func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Text string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			return
		}
		mu.Lock()
		messages = append(messages, body.Text)
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	hook := server.URL + "/hook"
	monitor := func(id string) Monitor {
		return Monitor{ID: id, Name: id, Model: id, Connection: "chat", Enabled: true,
			Interval: 60, Timeout: 5, Consecutive: 1, Window: 4, Failures: 3, Recovery: 1, Channels: []string{"alerts"}}
	}
	cfg := Config{
		Providers:   []Provider{{ID: "test", Name: "test", Enabled: true, BaseURL: server.URL + "/v1"}},
		Connections: []Connection{{ID: "chat", Name: "local", Provider: "test", Protocol: "chat", Enabled: true, Multiplier: 1, Key: &key}},
		Channels: []Channel{
			{ID: "alerts", Name: "alerts", Kind: "webhook", URL: &hook},
			{ID: "signed", Name: "signed", Kind: "dingtalk", URL: &hook, Secret: &secret},
		},
		Monitors: []Monitor{monitor("alpha"), monitor("beta")},
	}
	limit := 2
	cfg.Monitors[0].RunLimit = &limit
	cfg.initPricing()

	path := filepath.Join(t.TempDir(), "app.db")
	dbKey := make([]byte, 32)
	rand.Read(dbKey)
	password := rand.Text()
	start := func() *App {
		t.Helper()
		s, err := open(path, dbKey)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := s.Close(); err != nil {
				t.Error(err)
			}
		})
		app, err := newApp(s)
		if err != nil {
			t.Fatal(err)
		}
		return app
	}
	app := start()
	api := app.routes(password, http.NotFoundHandler())
	var cookie *http.Cookie
	call := func(method, path string, body any, want int, dst any) {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(encoded(body)))
		r.Header.Set("X-CandyWatch", "1")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body)
		}
		if path == "login" && want == 204 {
			cookies := w.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Name != "candy" || !cookies[0].HttpOnly || cookies[0].Path != "/api/" {
				t.Fatalf("invalid login cookie: %v", cookies)
			}
			cookie = cookies[0]
		}
		if dst != nil {
			for _, value := range []string{key, hook, secret} {
				if bytes.Contains(w.Body.Bytes(), []byte(value)) {
					t.Fatalf("%s exposed private settings", path)
				}
			}
			if err := json.Unmarshal(w.Body.Bytes(), dst); err != nil {
				t.Fatalf("%s: %v", path, err)
			}
		}
	}
	type snapshot struct {
		Config Config
		States map[string]State
		Recent []Run
		Events []Event
	}
	login := map[string]string{"password": password}
	call("GET", "snapshot", nil, 401, nil)
	call("POST", "login", map[string]string{"password": "wrong"}, 401, nil)
	call("POST", "login", login, 204, nil)
	r := httptest.NewRequest("GET", "/api/snapshot", nil)
	r.AddCookie(cookie)
	w := httptest.NewRecorder()
	api.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatalf("missing source header: got %d, want 403", w.Code)
	}
	call("PUT", "config", cfg, 204, nil)
	var initial snapshot
	call("GET", "snapshot", nil, 200, &initial)
	if initial.Config.Revision != 1 || len(initial.Config.Connections) != 1 || len(initial.Config.Channels) != 2 ||
		initial.Config.Connections[0].Key != nil || initial.Config.Channels[0].URL != nil || initial.Config.Channels[1].Secret != nil {
		t.Fatal("unexpected public configuration")
	}
	// Saving the public config must retain all omitted credentials.
	call("PUT", "config", initial.Config, 204, nil)
	var blob []byte
	if err := app.store.QueryRow(`SELECT data FROM settings WHERE id=1`).Scan(&blob); err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{key, hook, secret} {
		if bytes.Contains(blob, []byte(value)) {
			t.Fatal("plaintext credential in settings")
		}
	}
	plain, err := app.store.Open(nil, nil, blob, nil)
	cfg.Revision = 2
	cfg.ForecastSamples = defaultForecastSamples
	if err != nil || string(plain) != encoded(cfg) {
		t.Fatalf("encrypted settings did not round-trip: %v", err)
	}

	// A scheduled tick batches both monitors; the manual API targets only one.
	due := max(initial.States["alpha"].Next, initial.States["beta"].Next)
	if due <= 0 {
		t.Fatal("missing scheduled round")
	}
	if err := app.dispatch(due, ""); err != nil {
		t.Fatal(err)
	}
	app.wg.Wait()
	var alerted snapshot
	call("GET", "snapshot", nil, 200, &alerted)
	a, b := alerted.States["alpha"], alerted.States["beta"]
	if len(alerted.Recent) != 2 || a.Last == nil || b.Last == nil || a.Last.Status != "wrong" || b.Last.Status != "pass" || !a.Quality || b.Quality {
		t.Fatalf("unexpected first round: %+v", alerted.States)
	}
	if a.Last.Round <= 0 || a.Last.Round != b.Last.Round || a.Last.Question == nil || a.Last.Question.Scenario == "" || a.Last.Question.ScenarioName == "" || !reflect.DeepEqual(a.Last.Question, b.Last.Question) {
		t.Fatal("monitors did not share a round and question")
	}
	checkDelivery := func(s snapshot, count int, text string) {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		if len(messages) != count || !strings.Contains(messages[count-1], text) || len(s.Events) != 2*count {
			t.Fatalf("unexpected notifications: %v, events: %+v", messages, s.Events)
		}
		e := s.Events[0]
		if e.Monitor != "alpha" || e.Channel != "alerts" || e.Error != "" || e.Message != messages[count-1] || s.Events[1].Message != e.Message {
			t.Fatalf("unexpected delivery record: %+v", e)
		}
	}
	checkDelivery(alerted, 1, "糖果测试异常")
	if err := app.store.Close(); err != nil {
		t.Fatal(err)
	}
	app = start()
	api = app.routes(password, http.NotFoundHandler())
	call("GET", "snapshot", nil, 401, nil)
	call("POST", "login", login, 204, nil)
	var restored snapshot
	call("GET", "snapshot", nil, 200, &restored)
	if !reflect.DeepEqual(alerted, restored) || app.previous != a.Last.Question.Answer {
		t.Fatal("restart lost snapshot or previous answer")
	}
	if err := app.dispatch(due, ""); err != nil {
		t.Fatal(err)
	}
	app.wg.Wait()
	call("POST", "run/alpha", nil, 204, nil)
	app.wg.Wait()
	var recovered snapshot
	call("GET", "snapshot", nil, 200, &recovered)
	last := recovered.States["alpha"].Last
	if recovered.States["alpha"].Quality || last == nil || last.Status != "pass" || last.Question == nil || last.Round <= a.Last.Round || last.Question.Answer == a.Last.Question.Answer {
		t.Fatalf("unexpected recovery: %+v", last)
	}
	checkDelivery(recovered, 2, "糖果测试恢复")
	if st := recovered.States["alpha"]; st.Used != limit || st.Blocked == "" {
		t.Fatalf("limit not enforced across restart: %+v", st)
	}
	call("POST", "run/alpha", nil, 409, nil)
	call("POST", "reset/alpha", nil, 204, nil)
	var reset snapshot
	call("GET", "snapshot", nil, 200, &reset)
	if st := reset.States["alpha"]; st.Used != 0 || st.Blocked != "" || !st.Unknown || st.Previous != last.Question.Answer {
		t.Fatalf("reset must preserve accounting and previous answer: %+v", st)
	}
	mu.Lock()
	wantPrompts := map[string][]string{"alpha": {a.Last.Question.Prompt, last.Question.Prompt}, "beta": {a.Last.Question.Prompt}}
	if !reflect.DeepEqual(prompts, wantPrompts) {
		t.Errorf("expected one chat per monitor per round, got alpha=%d beta=%d", len(prompts["alpha"]), len(prompts["beta"]))
	}
	mu.Unlock()

	var history struct {
		Rows []Run
		More bool
	}
	for _, invalid := range []string{"after=0", "after=-1", "after=20&before=20", "status=nonsense"} {
		call("GET", "history?"+invalid, nil, 400, nil)
	}
	call("GET", fmt.Sprintf("history?monitor=alpha&before=%d", last.ID), nil, 200, &history)
	if history.More || !reflect.DeepEqual(history.Rows, []Run{*a.Last}) {
		t.Fatalf("unexpected filtered history: %+v", history)
	}
	type totals struct{ Pass, Wrong, Input, Output int }
	var stats []struct {
		Monitor string
		totals
	}
	call("GET", "stats", nil, 200, &stats)
	// Buckets can differ by strategy and hour.
	got := map[string]totals{}
	for _, row := range stats {
		v := got[row.Monitor]
		got[row.Monitor] = totals{v.Pass + row.Pass, v.Wrong + row.Wrong, v.Input + row.Input, v.Output + row.Output}
	}
	if !reflect.DeepEqual(got, map[string]totals{"alpha": {1, 1, 14, 4}, "beta": {1, 0, 7, 2}}) {
		t.Fatalf("unexpected stats: %+v", got)
	}
}

func TestProgressObserve(t *testing.T) {
	m := Monitor{Consecutive: 3, Recovery: 2, Window: 4, Failures: 2}
	for _, tc := range []struct {
		name     string
		statuses []string
		changes  map[int]string
		windows  []string
	}{
		{
			"offline", []string{"timeout", "error", "incomplete", "error", "pass", "timeout", "pass", "wrong"},
			map[int]string{2: "接口异常或响应不完整", 7: "接口恢复"},
			[]string{"", "", "", "", "+", "+", "++", "++-"},
		},
		{
			"rolling", []string{"wrong", "pass", "pass", "pass", "format", "pass", "wrong", "pass", "pass"},
			map[int]string{6: "糖果测试异常 · 疑似降智", 8: "糖果测试恢复"},
			[]string{"-", "-+", "-++", "-+++", "+++-", "++-+", "+-+-", "-+-+", ""},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var p Progress
			for i, status := range tc.statuses {
				var want []string
				if msg, ok := tc.changes[i]; ok {
					want = []string{msg}
				}
				if got := p.observe(m, status); !reflect.DeepEqual(got, want) || p.Window != tc.windows[i] {
					t.Fatalf("step %d (%s): changes %v, window %q; want %v, %q", i, status, got, p.Window, want, tc.windows[i])
				}
			}
			if p.Offline || p.Quality {
				t.Fatalf("not recovered: %+v", p)
			}
		})
	}
}

func TestBudgetAndInputAlerts(t *testing.T) {
	budget, price, threshold := 0.3, 0.1, 100
	m := Monitor{DailyBudget: &budget, InputThreshold: &threshold}
	var p Progress
	start := time.Date(2026, 2, 28, 15, 0, 0, 0, time.Local)
	p.roll(start.Unix())
	end := time.Date(2026, 3, 1, 0, 0, 0, 0, time.Local).Unix()
	for i := 0; i < 3; i++ {
		if p.blocked(m) != "" {
			t.Fatal("blocked before budget reached")
		}
		p.charge(&price, &price)
	}
	p.roll(end - 1)
	if p.blocked(m) != "已达每日预算" {
		t.Fatal("budget not enforced")
	}
	p.roll(end)
	if p.blocked(m) != "" || p.Spent != 0 {
		t.Fatal("daily budget not reset at midnight")
	}
	p.charge(nil, nil)
	p.charge(&price, &price)
	if !p.Unknown || p.blocked(m) == "" || p.blocked(Monitor{}) != "" {
		t.Fatal("unknown charge must block only budgeted monitors")
	}
	high := threshold + 1
	for i, v := range []*int{&threshold, &high, nil, &high, &threshold, &threshold} {
		msg := p.observeInput(m, v)
		if (msg != "") != (i == 1 || i == 4) || p.InputHigh != (i >= 1 && i < 4) {
			t.Fatalf("input transition %d: high=%v message=%q", i, p.InputHigh, msg)
		}
	}
}

func TestSplitBatchAndUnknownCharges(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer server.Close()
	key := rand.Text()
	cfg := Config{Providers: []Provider{{ID: "site", Name: "local", Enabled: true}}, Connections: []Connection{{ID: "local", Name: "local", Provider: "site", Enabled: true, Multiplier: 1, Protocol: "chat", BaseURL: server.URL + "/v1", Key: &key}}, Channels: []Channel{}}
	price, limit := 1.0, 2
	// Cover every admissible answer, so no single question can serve this tick.
	for answer := 9; answer <= 38; answer++ {
		id := fmt.Sprintf("m%d", answer)
		cfg.Monitors = append(cfg.Monitors, Monitor{ID: id, Name: id, Model: id, Connection: "local", Enabled: true,
			Interval: 60, Timeout: 5, Consecutive: 2, Window: 4, Failures: 3, Recovery: 1, Channels: []string{},
			RunLimit: &limit, InputPrice: &price, OutputPrice: &price, DailyBudget: &price})
	}
	s, err := open(filepath.Join(t.TempDir(), "split.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	cfg.initPricing()
	if err := a.update(cfg); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	for i, m := range cfg.Monitors {
		a.states[m.ID].Previous = 9 + i
		a.states[m.ID].Next = now
	}
	// Reject a bad second question before reserving even the first half.
	attempts := 0
	err = a.dispatchWith(now, "", func(excluded map[int]bool) (candy.Question, error) {
		attempts++
		if attempts == 3 {
			return candy.Question{}, candy.Validate(candy.Question{})
		}
		return candy.GenerateAvoiding(excluded)
	})
	if !errors.Is(err, errQuestion) || attempts != 3 {
		t.Fatalf("split self-check: attempts=%d err=%v", attempts, err)
	}
	var roundsBefore, eventsBefore int
	if err := s.QueryRow(`SELECT (SELECT count(*) FROM rounds),(SELECT count(*) FROM events WHERE data->>'message' LIKE '%糖果题自检失败%')`).Scan(&roundsBefore, &eventsBefore); err != nil || roundsBefore != 0 || eventsBefore != len(cfg.Monitors) {
		t.Fatalf("failed self-check: rounds=%d alerts=%d err=%v", roundsBefore, eventsBefore, err)
	}
	for _, st := range a.states {
		if st.Next <= now || st.Used != 0 || st.Running || st.Unknown || st.Bad != 0 || st.Down != 0 || st.Last != nil {
			t.Fatalf("bad question affected probe state: %+v", st)
		}
		st.Next = now
	}
	if err := a.dispatch(now, ""); err != nil {
		t.Fatal(err)
	}
	a.wg.Wait()
	rounds := map[int64]bool{}
	for i, m := range cfg.Monitors {
		st := a.states[m.ID]
		if st.Last == nil || st.Last.Question.Answer == i+9 || st.Used != 1 || !st.Unknown || st.blocked(m) == "" {
			t.Fatalf("unexpected failed probe: %+v", st)
		}
		rounds[st.Last.Round] = true
		st.Next = now
	}
	if len(rounds) != 2 {
		t.Fatalf("expected two rounds: %v", rounds)
	}
	if err := a.dispatch(now, "m9"); err == nil {
		t.Fatal("manual dispatch bypassed budget")
	}
	if err := a.dispatch(now, ""); err != nil {
		t.Fatal(err)
	}
	a.wg.Wait()
	rows, err := s.stats()
	if err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, row := range rows {
		var b struct {
			Latency                                   [6]int
			InputCount, ReasoningCount, CompleteCount int
		}
		if err := json.Unmarshal(row, &b); err != nil {
			t.Fatal(err)
		}
		if b.InputCount != 0 || b.ReasoningCount != 0 || b.CompleteCount != 0 {
			t.Fatalf("missing usage counted: %s", row)
		}
		for _, n := range b.Latency {
			total += n
		}
	}
	if total != len(cfg.Monitors) {
		t.Fatalf("expected one request per monitor, got %d", total)
	}
}

func TestProviderMigration(t *testing.T) {
	s, err := open(filepath.Join(t.TempDir(), "legacy.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	key := rand.Text()
	old := map[string]any{"revision": 7, "channels": []Channel{}, "connections": []map[string]string{}, "monitors": []Monitor{{ID: "old", Name: "old", Connection: "a", Model: "model", Channels: []string{}, Interval: 120, Timeout: 30, Consecutive: 1, Recovery: 1, Failures: 1, Window: 1}}}
	groups := []map[string]string{}
	for _, id := range []string{"a", "b"} {
		groups = append(groups, map[string]string{"id": id, "name": id, "baseURL": "https://" + id + ".example.com/v1", "protocol": "chat", "provider": "同站", "key": key})
	}
	old["connections"] = groups
	if _, err = s.Exec(`INSERT INTO settings VALUES(1,?)`, s.Seal(nil, nil, []byte(encoded(old)), nil)); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Exec(`INSERT INTO states VALUES('old',?)`, encoded(map[string]any{"quality": true, "offline": true, "Down": 5, "Bad": 3, "window": "---", "inputHigh": true, "inputHistory": []int{100, 200}, "used": 17, "resetAt": time.Now().Add(time.Hour).Unix(), "spent": 1.25})); err != nil {
		t.Fatal(err)
	}
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	c := a.cfg
	if len(c.Providers) != 1 || c.Revision != 8 || c.connection("a").Provider != c.connection("b").Provider || c.connection("b").BaseURL != groups[1]["baseURL"] || !c.Providers[0].Enabled || !c.Connections[0].Enabled || c.Connections[0].Multiplier != 1 || *c.connection("a").Key != key || a.states["old"].Quality || a.states["old"].CandyVersion != candy.Version || !a.states["old"].Offline || a.states["old"].Down != 5 || a.states["old"].Bad != 0 || a.states["old"].Window != "" || a.states["old"].InputHigh || len(a.states["old"].Inputs) != 0 || a.states["old"].Used != 17 {
		t.Fatal("migration changed legacy routing, counters or alerts")
	}
	if len(c.Prices) == 0 || c.Providers[0].Paid != c.Providers[0].Credits || c.Providers[0].BudgetUnit != "USD" || c.Monitors[0].BudgetUnit != "USD" || a.states["old"].SpentCNY != 1.25 {
		t.Fatal("missing price catalog or migrated ledger")
	}
	again, err := s.load()
	if err != nil || !reflect.DeepEqual(again, c) {
		t.Fatalf("migration not stable: %v", err)
	}
}

func TestStreamingSnapshots(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Stream bool }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		n := calls.Add(1)
		if req.Stream != (n == 1 || n == 3) || r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected request %d stream=%v path=%s", n, req.Stream, r.URL.Path)
		}
		const usage = `"usage":{"prompt_tokens":8,"completion_tokens":2}`
		body := `{"choices":[{"finish_reason":"stop","message":{"content":"0"}}],` + usage + `}`
		if req.Stream {
			w.Header().Set("Content-Type", "text/event-stream")
			body = `data: {"choices":[{"index":0,"delta":{"content":"0"}}],"usage":{"prompt_tokens":8,"completion_tokens":1}}` + "\n\n"
			if n == 1 {
				body += `data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
					`data: {"choices":[],` + usage + "}\n\ndata: [DONE]\n\n"
			}
		}
		if _, err := fmt.Fprint(w, body); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	s, err := open(filepath.Join(t.TempDir(), "stream.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	key, price, cap := rand.Text(), 100000., 5.
	cfg := Config{
		Providers:   []Provider{{ID: "p", Name: "site", BaseURL: server.URL + "/v1", Enabled: true}},
		Connections: []Connection{{ID: "g", Name: "local", Provider: "p", Enabled: true, Multiplier: 1, Protocol: "responses", Key: &key}},
		Monitors:    []Monitor{{ID: "m", Name: "test", Model: "model", Protocol: "chat", Connection: "g", Enabled: true, Interval: 60, Timeout: 5, Consecutive: 2, Window: 4, Failures: 3, Recovery: 1, Channels: []string{}, InputPrice: &price, OutputPrice: &price, DailyBudget: &cap, RunLimit: new(5)}},
		Channels:    []Channel{},
	}
	cfg.initPricing()
	if cfg.Connections[0].probe(cfg.Monitors[0]).Stream {
		t.Fatal("legacy configuration enabled streaming")
	}
	on, off := true, false
	now := time.Now().Unix()
	for i, mode := range []*bool{nil, &off, &on} {
		cfg.Connections[0].Stream = i < 2
		cfg.Monitors[0].Stream = mode
		if err := a.update(cfg); err != nil {
			t.Fatal(err)
		}
		if err := a.dispatch(now, "m"); err != nil {
			t.Fatal(err)
		}
		a.wg.Wait()
		cfg, err = s.load()
		if err != nil || !reflect.DeepEqual(cfg.Monitors[0].Stream, mode) || cfg.Connections[0].Stream != (i < 2) {
			t.Fatalf("lost mode %d: %v", i, err)
		}
	}
	if st := a.states["m"]; st.Used != 3 || st.Spent != 2 || !st.Unknown || st.blocked(cfg.Monitors[0]) == "" || calls.Load() != 3 {
		t.Fatalf("unexpected charges or retries: %+v calls=%d", st.Usage, calls.Load())
	}
	runs, err := s.history("m", 0, 10)
	if err != nil || len(runs) != 3 {
		t.Fatalf("history: %d %v", len(runs), err)
	}
	partial, plain, full := runs[0], runs[1], runs[2]
	if full.Protocol != "chat" || full.Status != "wrong" || !full.Stream || full.TTFTMS == nil || full.TPS == nil || *full.TPS <= 0 ||
		plain.Stream || plain.TTFTMS != nil || plain.TPS != nil || plain.Status != "wrong" ||
		!partial.Stream || partial.Status != "incomplete" || partial.TTFTMS == nil || partial.TPS != nil || partial.Cost != nil {
		t.Fatalf("history: %+v", runs)
	}
	check := func(rows []json.RawMessage, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		var streams, firsts, rates int
		var firstMS float64
		var rate float64
		for _, row := range rows {
			var b struct {
				StreamCount, TTFTCount, TPSCount int
				TTFTSum                          float64
				TPSSum                           float64
			}
			if err := json.Unmarshal(row, &b); err != nil {
				t.Fatal(err)
			}
			streams += b.StreamCount
			firsts += b.TTFTCount
			rates += b.TPSCount
			firstMS += b.TTFTSum
			rate += b.TPSSum
		}
		if streams != 2 || firsts != 2 || rates != 1 || firstMS != float64(*full.TTFTMS+*partial.TTFTMS) || math.Abs(rate / *full.TPS - 1) > 1e-10 {
			t.Fatalf("stream aggregates: %s", rows)
		}
	}
	check(s.stats())
	check(s.compare(map[string]string{"m": ""}, "model", now-60, 60, true))
}

func TestSharedBudgetAndComparison(t *testing.T) {
	secret := rand.Text()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Group string }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.Group != secret || r.Header.Get("X-Group") != secret || r.URL.Path != "/v1/chat/completions" {
			t.Error("invalid route or protocol override")
		}
		if _, err := fmt.Fprint(w, `{"choices":[{"finish_reason":"stop","message":{"content":"0"}}],"usage":{"prompt_tokens":8,"completion_tokens":2}}`); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	s, err := open(filepath.Join(t.TempDir(), "caps.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	price, siteCap, groupCap, limit := 100000., 3., 2., 4
	cfg := Config{Providers: []Provider{{ID: "p", Name: "site", BaseURL: server.URL + "/v1", Enabled: true, DailyBudget: &siteCap}}, Channels: []Channel{}}
	for i, id := range []string{"g1", "g2"} {
		g := Connection{ID: id, Name: id, Provider: "p", Enabled: true, Multiplier: 1, Protocol: "responses", Key: &secret, Headers: map[string]string{"X-Group": secret}, ExtraBody: map[string]any{"group": secret}}
		if i == 0 {
			g.DailyBudget = &groupCap
			g.Multiplier = 2
		}
		cfg.Connections = append(cfg.Connections, g)
		for _, suffix := range []string{"a", "b"} {
			cfg.Monitors = append(cfg.Monitors, Monitor{ID: id + suffix, Name: id + suffix, Model: "m", Protocol: "chat", Connection: id, Enabled: true, Interval: 60, Timeout: 5, Consecutive: 2, Window: 4, Failures: 3, Recovery: 1, Channels: []string{}, RunLimit: &limit, InputPrice: &price, OutputPrice: &price})
		}
	}
	cfg.initPricing()
	cfg.Providers[0].Paid = 50
	cfg.Providers[0].BudgetUnit = "CNY"
	siteCap = 1.5
	if err = a.update(cfg); err != nil {
		t.Fatal(err)
	}
	public := a.cfg.public()
	if strings.Contains(encoded(public), secret) || !public.Connections[0].HasHeaders || !public.Connections[0].HasExtraBody {
		t.Fatal("invalid redaction")
	}
	public.Providers = append([]Provider{}, public.Providers...)
	public.Providers[0].Enabled = false
	if err = a.update(public); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	if err = a.dispatch(now, "g1a"); err == nil {
		t.Fatal("manual call bypassed provider pause")
	}
	public = a.cfg.public()
	public.Providers = append([]Provider{}, public.Providers...)
	public.Providers[0].Enabled = true
	if err = a.update(public); err != nil {
		t.Fatal(err)
	}
	for _, st := range a.states {
		st.Next = now
	}
	if err = a.dispatch(now, ""); err != nil {
		t.Fatal(err)
	}
	a.wg.Wait()
	totals := a.ledgers(now)
	if totals["p"].SpentCNY != 1.5 || totals["g1"].SpentCNY != 1 {
		t.Fatalf("unexpected converted totals: %+v", totals)
	}
	if totals["p"].Spent != 3 || totals["g1"].Spent != 2 || totals["g2"].Spent != 1 || a.states["g1b"].Used != 0 || a.states["g2b"].Used != 0 || a.states["g2b"].Running {
		t.Fatalf("unexpected caps: %+v", totals)
	}
	if err = a.dispatch(now, "g2b"); err == nil {
		t.Fatal("manual call bypassed budget")
	}
	public = a.cfg.public()
	public.Providers = append([]Provider{}, public.Providers...)
	public.Providers[0].DailyBudget = nil
	public.Providers[0].Paid = 75
	if err = a.update(public); err != nil {
		t.Fatal(err)
	}
	if err = a.dispatch(now, "g1b"); err == nil {
		t.Fatal("manual call bypassed group cap")
	}
	if err = a.dispatch(now, "g2a"); err != nil {
		t.Fatal(err)
	}
	a.wg.Wait()
	for _, common := range []bool{false, true} {
		rows, err := s.compare(map[string]string{"g1a": "", "g2a": ""}, "m", now-3600, 60, common)
		if err != nil {
			t.Fatal(err)
		}
		count := 0
		for _, row := range rows {
			var item struct {
				Wrong     int
				Failure   *Run
				Cost, CNY float64
			}
			if err = json.Unmarshal(row, &item); err != nil {
				t.Fatal(err)
			}
			if item.Failure == nil || item.Failure.ID == 0 || item.Failure.Question == nil || item.Failure.Provider == "" {
				t.Fatalf("missing detail %s", row)
			}
			if item.CNY < item.Cost*.5 || item.CNY > item.Cost*.75 || item.CNY == 0 {
				t.Fatalf("comparison price lost: %s", row)
			}
			count += item.Wrong
		}
		if common && count != 2 || !common && count != 3 {
			t.Fatalf("common=%v got %d", common, count)
		}
	}
	public = a.cfg.public()
	public.Monitors = public.Monitors[1:]
	if err = a.update(public); err != nil {
		t.Fatal(err)
	}
	restarted, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	totals = restarted.ledgers(now)
	if totals["p"].SpentCNY != 2.25 || totals["g1"].SpentCNY != 1 {
		t.Fatalf("lost prior recharge rates on restart: %+v", totals)
	}
	if totals["p"].Spent != 4 || totals["g1"].Spent != 2 || totals["g1"].Blocked == "" {
		t.Fatalf("lost retired charges: %+v", totals)
	}
	if restarted.ledgers(totals["p"].ResetAt)["p"].Spent != 0 {
		t.Fatal("provider spend not reset")
	}
}

func TestCatalogResolution(t *testing.T) {
	c := Config{Prices: presetPrices()}
	p := &c.Prices[0]
	p.Aliases = []string{"relay/model"}
	if err := c.validatePrices(); err != nil {
		t.Fatal(err)
	}
	m := Monitor{Model: "relay/model"}
	if c.price(m) != p || c.price(Monitor{Model: p.Model}) != p || c.price(Monitor{Model: "relay/model-high"}) != nil {
		t.Fatal("expected exact aliases and names only")
	}
	m.PriceID = c.Prices[1].ID
	if c.price(m) != &c.Prices[1] {
		t.Fatal("explicit price did not take precedence")
	}
	m.PriceID = "missing"
	if c.price(m) != nil {
		t.Fatal("missing manual price incorrectly matched alias")
	}
	m.PriceID = ""
	m.InputPrice, m.OutputPrice = new(0.), new(1.)
	if c.price(m) != nil {
		t.Fatal("custom price overridden")
	}
	p.Aliases = append(p.Aliases, c.Prices[1].Model)
	if c.validatePrices() == nil {
		t.Fatal("duplicate alias accepted")
	}
}

func TestMixedPriceHistory(t *testing.T) {
	s, err := open(filepath.Join(t.TempDir(), "prices.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	now := time.Now().Unix()
	for i, data := range []string{`{"status":"pass","cost":1}`, `{"status":"pass","cost":2,"cny":0.5}`, `{"status":"error","cost":null}`} {
		if _, err := s.Exec(`INSERT INTO rounds VALUES(?, json_object('version',?))`, i, candy.Version); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,'test',?,?)`, i, now, data); err != nil {
			t.Fatal(err)
		}
	}
	for version := 1; version < candy.Version; version++ {
		storageExec(t, s, `INSERT INTO rounds VALUES(?,json_object('version',?,'answer',20,'prompt','旧题面'))`, version+2, version)
		storageExec(t, s, `INSERT INTO runs(round,monitor,at,data) VALUES(?,'test',?,'{"status":"wrong","cost":12}')`, version+2, now)
		legacy, err := s.versionHistory("test", 0, 100, period{}, version)
		if err != nil || len(legacy) != 1 || legacy[0].Question.Version != version || legacy[0].Question.Answer != 20 || legacy[0].Question.Prompt != "旧题面" {
			t.Fatalf("archive V%d: %v %+v", version, err, legacy)
		}
	}
	active, err := s.history("test", 0, 100)
	if err != nil || len(active) != 3 {
		t.Fatalf("current: %v %+v", err, active)
	}
	rows, err := s.stats()
	if err != nil || len(rows) != 1 {
		t.Fatalf("stats: %v %s", err, rows)
	}
	var bucket struct {
		Cost, CNY           *float64
		KnownCost, KnownCNY float64
		CostCount, CNYCount int
	}
	if err := json.Unmarshal(rows[0], &bucket); err != nil {
		t.Fatal(err)
	}
	if bucket.Cost != nil || bucket.CNY != nil || bucket.KnownCost != 3 || bucket.KnownCNY != 1.5 || bucket.CostCount != 2 || bucket.CNYCount != 2 {
		t.Fatalf("mixed totals: %s", rows[0])
	}
}

func TestCachePricing(t *testing.T) {
	m := Monitor{InputPrice: new(8.), CachedPrice: new(.4), OutputPrice: new(40.)}
	pricing := func(multiplier float64) *Pricing {
		return Config{}.pricing(m, Connection{Multiplier: multiplier}, Provider{Paid: 60, Credits: 100})
	}
	var r Run
	r.Input, r.Output, r.Cached = new(3720), new(41), new(3328)
	r.estimate(pricing(.15))
	if r.CNY == nil || math.Abs(*r.CNY-.000549648) > 1e-12 || r.BaseCost == nil || math.Abs(*r.BaseCost-.0061072) > 1e-12 {
		t.Fatal(encoded(r))
	}
	if r.Cost == nil || math.Abs(*r.Cost-.00091608) > 1e-12 || r.Pricing.Multiplier != .15 {
		t.Fatal(encoded(r))
	}
	var uncached Run
	uncached.Input, uncached.Output = new(235), new(34)
	uncached.estimate(pricing(.08))
	if uncached.Cost != nil {
		t.Fatal("missing cache usage treated as zero")
	}
	uncached.Cached = new(0)
	uncached.estimate(pricing(.08))
	if uncached.Cost == nil || math.Abs(*uncached.Cost-.0002592) > 1e-12 {
		t.Fatal(encoded(uncached))
	}
	m.CachedPrice = nil
	r.estimate(pricing(.15))
	if r.Cost == nil || math.Abs(*r.Cost-.00471) > 1e-12 {
		t.Fatal("flat input price must include cached reads")
	}
}

func TestInputSignalsAndBackoff(t *testing.T) {
	var step atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		input := 200
		if req.Header.Get("X-Group") == "test" {
			switch step.Load() {
			case 1:
				input = 600
			case 2:
				input = 100
			case 3:
				http.Error(w, "private upstream text", http.StatusBadGateway)
				return
			}
		}
		if _, err := fmt.Fprintf(w, `{"choices":[{"finish_reason":"stop","message":{"content":"0"}}],"usage":{"prompt_tokens":%d,"prompt_tokens_details":{"cached_tokens":50},"completion_tokens":1}}`, input); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	s, err := open(filepath.Join(t.TempDir(), "signals.db"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	a, err := newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Providers: []Provider{{ID: "p", Name: "site", Enabled: true, BaseURL: server.URL + "/v1"}}, Channels: []Channel{}}
	for _, id := range []string{"test", "control"} {
		cfg.Connections = append(cfg.Connections, Connection{ID: id, Name: id, Provider: "p", Protocol: "chat", Key: new(rand.Text()), Headers: map[string]string{"X-Group": id}, Enabled: true, Multiplier: 1})
		m := Monitor{ID: id + "-m", Name: id, Connection: id, Model: "foo", Enabled: true, Interval: 120, Timeout: 5, Consecutive: 2, Window: 4, Failures: 3, Recovery: 2, Channels: []string{}}
		if id == "test" {
			m.PeerRatio, m.DriftRatio, m.BackoffFactor = new(3.), new(2.), new(4)
		}
		cfg.Monitors = append(cfg.Monitors, m)
	}
	cfg.initPricing()
	if err := a.update(cfg); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	round := func(mode int32) State {
		t.Helper()
		step.Store(mode)
		for _, st := range a.states {
			st.Next = now
		}
		if err := a.dispatch(now, ""); err != nil {
			t.Fatal(err)
		}
		a.wg.Wait()
		return a.publicStates(now, a.ledgers(now))["test-m"]
	}
	for i := 1; i <= 10; i++ {
		st := round(0)
		if st.BaselineSamples != i || st.DriftHigh || st.PeerHigh || st.Slowed || st.Last.Baseline != nil {
			t.Fatalf("warmup %+v", st)
		}
	}
	if st := round(1); !st.PeerHigh || !st.DriftHigh || *st.Last.Baseline != 200 {
		t.Fatalf("rise %+v", st)
	}
	a, err = newApp(s)
	if err != nil {
		t.Fatal(err)
	}
	for range 11 {
		if st := round(2); st.PeerHigh || !st.DriftHigh || *st.Last.Baseline != 200 {
			t.Fatalf("frozen reference %+v", st)
		}
	}
	if st := round(3); st.Slowed || !st.DriftHigh || st.Last.Baseline != nil || strings.Contains(st.Last.Error, "private") {
		t.Fatalf("transport failure %+v", st)
	}
	nextTick := (now/120 + 1) * 120
	if st := round(3); !st.Slowed || st.Next != nextTick+360 || !st.Offline {
		t.Fatalf("backoff %+v", st)
	}
	if st := round(0); st.Slowed || st.DriftHigh || !st.Offline || st.Next != nextTick {
		t.Fatalf("cadence recovery %+v", st)
	}
	if st := round(0); st.Offline {
		t.Fatal("offline incident not resolved")
	}
	rows, err := s.stats()
	if err != nil {
		t.Fatal(err)
	}
	var count int
	var reads float64
	for _, row := range rows {
		var b struct {
			CachedCount    int
			CompleteCached float64
		}
		if err := json.Unmarshal(row, &b); err != nil {
			t.Fatal(err)
		}
		count += b.CachedCount
		reads += b.CompleteCached
	}
	if count != 50 || reads != 2500 {
		t.Fatalf("cache totals %d %g", count, reads)
	}
	updated := a.cfg.public()
	updated.Monitors = append([]Monitor{}, updated.Monitors...)
	updated.Monitors[0].DriftRatio = nil
	if err := a.update(updated); err != nil {
		t.Fatal(err)
	}
	if len(a.states["test-m"].Inputs) != 0 {
		t.Fatal("old baseline retained")
	}
}
