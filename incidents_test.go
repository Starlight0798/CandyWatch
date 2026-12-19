package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func incidentFixture(t *testing.T) (*App, func(string, int64, string, int)) {
	t.Helper()
	s, err := open(":memory:", make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	a := &App{store: s, cfg: Config{Monitors: []Monitor{{ID: "a"}, {ID: "b"}}}}
	var round int64
	return a, func(id string, at int64, status string, code int) {
		t.Helper()
		round++
		r := Run{At: at, Monitor: id, Round: round}
		r.Status, r.HTTP = status, code
		if _, err := s.Exec(`INSERT INTO rounds(id,question) VALUES(?, '{"version":2}')`, round); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Exec(`INSERT INTO runs(round,monitor,at,data) VALUES(?,?,?,?)`, round, id, at, encoded(r)); err != nil {
			t.Fatal(err)
		}
	}
}

func TestIncidentCrossingWindows(t *testing.T) {
	a, run := incidentFixture(t)
	from := time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC).Unix()
	to := from + 180
	// A streak older than both windows, no new samples on this monitor.
	run("b", from-100*86400, "timeout", 0)
	run("b", to, "pass", 200)
	run("a", from-60, "pass", 200)
	run("a", from-40, "error", 503)
	run("a", from, "error", 503)
	run("a", from+20, "error", 429)
	run("a", from+30, "wrong", 200)
	run("a", from+40, "pass", 200)
	run("a", from+60, "timeout", 0)
	run("a", from+90, "incomplete", 200)
	run("a", from+100, "format", 200)
	run("a", from+160, "error", 0)
	run("a", to, "pass", 200)
	r, err := a.store.incidentReport(t.Context(), a.cfg.Monitors, from, to, 90, time.Unix(to, 0).UTC())
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Incidents) != 4 || r.Open != 2 || r.Longest != 180 || r.Downtime != 270 || r.MTTR == nil || *r.MTTR != 55 || r.MTBF == nil || *r.MTBF != 45 {
		t.Fatalf("unexpected incidents: %+v, open=%d longest=%d cumulative=%d MTTR=%v MTBF=%v", r.Incidents, r.Open, r.Longest, r.Downtime, r.MTTR, r.MTBF)
	}
	first := r.Incidents[2]
	if first.Start != from-40 || first.Seconds != 30 || first.RecoveredAt != from+30 || first.Failures != 3 || len(first.Segments) != 2 || first.Segments[0].Cause != "error HTTP 503" || first.Segments[0].Count != 2 || first.Segments[1].Cause != "error HTTP 429" {
		t.Fatalf("streak split incorrectly: %+v", first)
	}
	if r.Total != 8 || r.Quality != 2 || r.Down != 5 || r.Causes["error HTTP 503"] != 1 || len(r.Daily) != 1 || r.Daily[0].Starts != 2 || r.Week[0].Total != 8 || r.Week[0].Monitors["a"].Down != 5 || r.Calendar[89].Quality != 2 || r.Calendar[88].Total != 2 {
		t.Fatalf("counts=%+v days=%+v calendar=%+v hour=%+v", r.incidentCounts, r.Daily, r.Calendar[89], r.Week[0])
	}
}

func TestIncidentBoundaryAndTieBreak(t *testing.T) {
	a, run := incidentFixture(t)
	if _, err := a.store.Exec(`INSERT INTO rounds(id,question) VALUES(10,'{"version":1}'),(11,'{"version":1}');
		INSERT INTO runs(round,monitor,at,data) VALUES(10,'b',90,'{"status":"timeout"}'),(11,'b',107,'{"status":"pass"}')`); err != nil {
		t.Fatal(err)
	}
	run("a", 80, "timeout", 0)
	run("a", 100, "format", 200) // earlier outage ends exactly at the left edge
	run("a", 100, "error", 500)
	run("a", 100, "pass", 200)
	run("b", 105, "incomplete", 200)
	r, err := a.store.incidentReport(t.Context(), a.cfg.Monitors, 100, 300, 30, time.Unix(109, 0).UTC())
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Incidents) != 2 || r.Open != 1 || r.Downtime != 5 || r.Incidents[1].Seconds != 0 || r.MTTR == nil || *r.MTTR != 0 || r.MTBF != nil || r.Total != 4 || r.Daily[0].Starts != 2 {
		t.Fatalf("range or tie break: %+v, downtime=%d", r.Incidents, r.Downtime)
	}
}

func TestIncidentCalendarDST(t *testing.T) {
	a, run := incidentFixture(t)
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	to := time.Date(2026, 3, 10, 0, 0, 0, 0, loc)
	from := to.AddDate(0, 0, -2)
	run("a", from.Unix()-1, "pass", 200)
	run("a", from.Unix(), "wrong", 200)
	run("b", from.Add(2*time.Hour).Unix(), "timeout", 0)
	run("b", to.Unix(), "pass", 200)
	r, err := a.store.incidentReport(t.Context(), a.cfg.Monitors, from.Unix(), to.Unix(), 30, to)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Calendar) != 30 || r.Calendar[29].Date != "2026-03-09" || r.Calendar[29].Total != 0 || r.Calendar[28].Total != 2 || r.Calendar[27].Total != 1 || r.Week[6*24].Quality != 1 || r.Week[6*24+3].Down != 1 || r.Downtime != 45*3600 || r.MTTR != nil {
		t.Fatalf("unexpected DST buckets: %+v downtime=%d", r.Calendar[27:], r.Downtime)
	}
}

func TestIncidentRoutes(t *testing.T) {
	a, run := incidentFixture(t)
	run("a", 10, "pass", 200)
	run("b", 10, "timeout", 0)
	mux := http.NewServeMux()
	a.incidentRoutes(mux)
	for _, q := range []string{"", "from=1&to=2", "from=1&to=1&days=30", "from=-1&to=100&days=90", "from=1&to=5&days=31", "from=1&to=2&days=30&monitor=no", "from=1&to=2&days=90&monitor=", "from=1&from=2&to=5&days=30"} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/incidents?"+q, nil))
		if w.Code != 400 {
			t.Fatalf("%s: %d", q, w.Code)
		}
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/incidents?from=10&to=20&days=30&monitor=a", nil))
	var r incidentSummary
	if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil || w.Code != 200 || r.Total != 1 || r.Down != 0 || r.Incidents == nil || len(r.Incidents) != 0 || len(r.Calendar) != 30 {
		t.Fatalf("filtered report: %d %v %+v", w.Code, err, r.incidentCounts)
	}
}
