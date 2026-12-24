package main

import (
	"testing"

	"github.com/Starlight0798/CandyWatch/internal/probe"
)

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
		rows, err := s.historyPage("fast", before, after, limit, span, 2, status)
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
