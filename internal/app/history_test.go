package app

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

func historyAPI(t *testing.T, a *App) func(string, int, any) {
	t.Helper()
	return historyRequest(t, a, "GET", "")
}

func historyRequest(t *testing.T, a *App, method, body string) func(string, int, any) {
	t.Helper()
	h := a.routes("test", http.NotFoundHandler())
	login := httptest.NewRequest("POST", "/api/login", strings.NewReader(`{"password":"test"}`))
	login.Header.Set("X-CandyWatch", "1")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, login)
	if w.Code != 204 {
		t.Fatal(w.Body.String())
	}
	cookie := w.Result().Cookies()[0]
	return func(path string, code int, dst any) {
		t.Helper()
		r := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		r.Header.Set("X-CandyWatch", "1")
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		if dst != nil {
			if err := json.Unmarshal(w.Body.Bytes(), dst); err != nil {
				t.Fatalf("%s: %v", path, err)
			}
		}
	}
}

func TestHistoryVersionPages(t *testing.T) {
	a, _ := reportApp(t)
	get := historyAPI(t, a)
	for id := 1; id <= 105; id++ {
		insertReportRun(t, a, "a", int64(id), `{"status":"wrong"}`, (id-1)%3+1)
	}
	insertReportRun(t, a, "b", 100, `{"status":"wrong"}`, 1)
	insertReportRun(t, a, "a", 100, `{"status":"pass"}`, 2)
	insertReportRun(t, a, "a", 106, `{"status":"wrong"}`, 3)
	type page struct {
		Rows []Run
		More bool
	}
	const path = "history?monitor=a&status=abnormal&from=1&to=106&after=3"
	for _, suffix := range []string{"", "&version=all"} {
		var head, tail page
		get(path+suffix, 200, &head)
		if !head.More || len(head.Rows) != 100 {
			t.Fatalf("%s: head rows=%d more=%v", suffix, len(head.Rows), head.More)
		}
		get(fmt.Sprintf("%s%s&before=%d", path, suffix, head.Rows[99].ID), 200, &tail)
		if tail.More || len(tail.Rows) != 2 {
			t.Fatalf("%s: tail rows=%d more=%v", suffix, len(tail.Rows), tail.More)
		}
		for i, r := range append(head.Rows, tail.Rows...) {
			if r.ID != int64(105-i) || r.Question.Version != (104-i)%3+1 {
				t.Fatalf("%s: unexpected row %d: %+v", suffix, i, r)
			}
		}
	}
	for v := 1; v <= 3; v++ {
		var p page
		get(fmt.Sprintf("%s&version=%d", path, v), 200, &p)
		if p.More || len(p.Rows) != 34 {
			t.Fatalf("V%d: rows=%d more=%v", v, len(p.Rows), p.More)
		}
		for _, r := range p.Rows {
			if r.Question.Version != v {
				t.Fatalf("V%d: unexpected version %d", v, r.Question.Version)
			}
		}
	}
}

func TestStatsSingleVersion(t *testing.T) {
	a, _ := reportApp(t)
	get := historyAPI(t, a)
	from := time.Now().Unix()/3600*3600 - 3600
	for v := 1; v <= 3; v++ {
		for range v {
			insertReportRun(t, a, "a", from-1, `{"status":"wrong"}`, v)
			insertReportRun(t, a, "a", from, `{"status":"pass"}`, v)
		}
	}
	type bucket struct {
		Previous    bool
		Pass, Wrong int
	}
	for query, v := range map[string]int{"": 3, "version=1": 1, "version=2": 2, "version=3": 3} {
		var recent, window []bucket
		get("stats?"+query, 200, &recent)
		if len(recent) != 2 || recent[0] != (bucket{Wrong: v}) || recent[1] != (bucket{Pass: v}) {
			t.Fatalf("%s: recent %+v", query, recent)
		}
		get(fmt.Sprintf("stats?from=%d&to=%d&%s", from, from+3600, query), 200, &window)
		if len(window) != 2 || window[0] != (bucket{Previous: true, Wrong: v}) || window[1] != (bucket{Pass: v}) {
			t.Fatalf("%s: window %+v", query, window)
		}
	}
	var snapshot struct{ Recent []Run }
	get("snapshot", 200, &snapshot)
	if len(snapshot.Recent) != 6 {
		t.Fatalf("snapshot recent: %d", len(snapshot.Recent))
	}
	for _, r := range snapshot.Recent {
		if r.Question.Version != candy.Version {
			t.Fatalf("legacy question in snapshot: %+v", r.Question)
		}
	}
}

func TestCompareSingleVersion(t *testing.T) {
	a, _ := reportApp(t)
	for v := 1; v <= 3; v++ {
		for range v {
			insertReportRun(t, a, "a", 100, `{"model":"","effort":"","status":"wrong"}`, v)
		}
	}
	for _, common := range []bool{false, true} {
		post := historyRequest(t, a, "POST", fmt.Sprintf(`{"ids":["a"],"hours":1,"common":%t}`, common))
		const path = "compare?from=1&to=200"
		for suffix, version := range map[string]int{"": 3, "&version=1": 1, "&version=2": 2, "&version=3": 3} {
			var rows []struct {
				Wrong   int
				Failure Run
			}
			post(path+suffix, 200, &rows)
			if len(rows) != 1 || rows[0].Wrong != version || rows[0].Failure.Question.Version != version {
				t.Fatalf("%s common=%v: %+v", suffix, common, rows)
			}
		}
		post(path+"&version=all", 400, nil)
	}
}

func TestHistoryAndStatsInvalidVersions(t *testing.T) {
	a, _ := reportApp(t)
	get := historyAPI(t, a)
	for _, v := range []string{"", "0", "4", "01", "x", "%zz", "1&version=2", "all&version=1"} {
		get("history?version="+v, 400, nil)
		get("stats?version="+v, 400, nil)
	}
	get("stats?version=all", 400, nil)
	get("stats?version=all&from=1&to=2", 400, nil)
	get("storage?version=all", 400, nil)
}

func TestOverheadHistoryVersion(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	a := &App{store: s}
	r := Run{Monitor: "m", At: 10, Model: "custom", Protocol: "chat", GroupID: "g", Result: probe.Result{Status: "pass", Input: new(180)}}
	for version := 1; version < candy.Version; version++ {
		for range 5 {
			insertReportRun(t, a, "m", 1, encoded(r), version)
		}
	}
	q := candy.Generate(1, 0)
	if err := r.reference(s, q.Prompt); err != nil || r.Overhead != nil {
		t.Fatalf("legacy reference: %+v %v", r.Overhead, err)
	}
	prior := r
	prior.Input = new(120)
	for range 5 {
		insertReportRun(t, a, "m", 2, encoded(prior), candy.Version)
	}
	if err := r.reference(s, q.Prompt); err != nil || r.Overhead == nil || r.Overhead.Source != "history" || r.Overhead.Delta != 60 {
		t.Fatalf("current reference: %+v %v", r.Overhead, err)
	}
}

// A snapshot can skip an entire history page while the browser is hidden.
// Read only the missing interval, even when the head moves between pages.
func TestHistoryCatchUpAndVerdictFilter(t *testing.T) {
	s, _ := timelineFixture(t, ":memory:")
	for i := int64(1); i <= 250; i++ {
		status := "pass"
		if i == 125 || i == 150 {
			status = "wrong"
		}
		if i == 130 {
			status = "timeout"
		}
		insertTimelineRun(t, s, "fast", i, probe.Result{Status: status})
	}
	page := func(before, after int64, limit int, status string, span period) []Run {
		t.Helper()
		rows, err := s.historyPage("fast", before, after, limit, span, candy.Version, status)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	head := page(0, 120, 101, "", period{})
	if len(head) != 101 || head[0].ID != 250 || head[99].ID != 151 {
		t.Fatal("unexpected head page")
	}
	insertTimelineRun(t, s, "slow", 251, probe.Result{Status: "timeout"})
	tail := page(head[99].ID, 120, 101, "", period{})
	if len(tail) != 30 {
		t.Fatalf("missing tail: %d rows", len(tail))
	}
	for i, r := range append(head[:100], tail...) {
		if r.ID != 250-int64(i) {
			t.Fatalf("gap or duplicate at %d: %d", i, r.ID)
		}
	}
	if got := page(0, 120, 2, "abnormal", period{}); len(got) != 2 || got[0].ID != 150 || got[1].ID != 130 {
		t.Fatalf("filter must precede LIMIT: %+v", got)
	}
	if got := page(0, 0, 100, "wrong", period{From: 125, To: 150}); len(got) != 1 || got[0].ID != 125 {
		t.Fatalf("wrong time range or verdict: %+v", got)
	}
}
