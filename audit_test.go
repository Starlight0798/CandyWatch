package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPeriodAndConfigAudit(t *testing.T) {
	s, err := open(":memory:", make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	a := &App{store: s}
	api := http.NewServeMux()
	a.auditRoutes(api)
	for _, q := range []string{"", "from=3", "from=-1&to=9", "from=1&to=1", "from=1&from=2&to=4", "from=1&to=abc", "from=0&to=31622401"} {
		w := httptest.NewRecorder()
		api.ServeHTTP(w, httptest.NewRequest("GET", "/api/changes?"+q, nil))
		if w.Code != 400 {
			t.Fatalf("%q: %d", q, w.Code)
		}
	}
	add := func(round, at int, status string) {
		t.Helper()
		r := Run{At: int64(at), Round: int64(round), Monitor: "m", Model: "model", MS: 50}
		r.Status = status
		if _, err := s.Exec(`INSERT INTO rounds(id,question) VALUES(?, '{"version":2}')`, round); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,'m',?,?)`, round, at, encoded(r)); err != nil {
			t.Fatal(err)
		}
	}
	add(1, 99, "wrong")
	add(2, 100, "pass")
	makeConfig := func(stream bool) Config {
		secret := "private-value"
		g := Connection{ID: "g", Provider: "p", Key: &secret, BaseURL: secret, Stream: stream, Protocol: "chat", Multiplier: 1}
		if stream {
			g.Headers = map[string]string{"X-Route": secret}
		}
		return Config{Providers: []Provider{{ID: "p", Paid: 1, Credits: 1}}, Connections: []Connection{g}, Monitors: []Monitor{{ID: "m", Name: "local", Model: "model", Connection: "g"}}}
	}
	if err := s.transaction(func(tx *sql.Tx) error { return recordChanges(tx, makeConfig(false), makeConfig(true), 100) }); err != nil {
		t.Fatal(err)
	}
	add(3, 100, "error")
	add(4, 101, "pass")
	if _, err := s.Exec(`INSERT INTO rounds(id,question) VALUES(5,'{"version":1}');
		INSERT INTO runs(round,monitor,at,data) VALUES(5,'m',101,'{"status":"wrong"}')`); err != nil {
		t.Fatal(err)
	}
	get := func(path string) string {
		t.Helper()
		w := httptest.NewRecorder()
		api.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 200 || !json.Valid(w.Body.Bytes()) {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	if _, err := s.Exec(`INSERT INTO events(data) VALUES(?)`, encoded(Event{At: 100, Monitor: "m", Message: "旧版告警"})); err != nil {
		t.Fatal(err)
	}
	body := get("/api/changes?from=100&to=101")
	if strings.Contains(body, "private-value") || !strings.Contains(body, "流式") || !strings.Contains(body, "已隐藏") || !strings.Contains(body, "旧版告警") {
		t.Fatal(body)
	}
	body = get("/api/changes/1")
	if strings.Count(body, `"n":2`) != 2 || !strings.Contains(body, `"after":1`) {
		t.Fatal(body)
	}
	span := period{100, 101}
	history, err := s.historyWindow("m", 0, 100, span)
	if err != nil || len(history) != 2 || history[1].Round != 2 {
		t.Fatal(history, err)
	}
	stats, err := s.statsWindow(span, true)
	if err != nil || len(stats) != 2 {
		t.Fatal(stats, err)
	}
	for _, raw := range stats {
		var v struct {
			Previous           bool
			Pass, Wrong, Error int
		}
		if err := json.Unmarshal(raw, &v); err != nil {
			t.Fatal(err)
		}
		if v.Previous != (v.Wrong == 1) || (!v.Previous && (v.Pass != 1 || v.Error != 1)) {
			t.Fatal(string(raw))
		}
	}
	for _, rev := range []string{"first", "first", "next"} {
		if err := s.recordRelease(rev); err != nil {
			t.Fatal(err)
		}
	}
	var n int
	if err := s.QueryRow(`SELECT count(*) FROM changes WHERE monitor=''`).Scan(&n); err != nil || n != 2 {
		t.Fatal(n, err)
	}
}
