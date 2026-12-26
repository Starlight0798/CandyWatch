package app

import (
	"testing"

	"github.com/Starlight0798/CandyWatch/internal/candy"
	"github.com/Starlight0798/CandyWatch/internal/probe"
)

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
