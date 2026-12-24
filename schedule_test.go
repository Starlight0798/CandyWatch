package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestMonitorScheduleValidation(t *testing.T) {
	key := "test"
	cfg := Config{
		Providers:   []Provider{{ID: "p", Name: "p", BaseURL: "https://example.org/v1"}},
		Connections: []Connection{{ID: "c", Name: "c", Provider: "p", Key: &key, Protocol: "chat", Multiplier: 1}},
		Channels:    []Channel{},
		Monitors: []Monitor{{ID: "m", Name: "m", Model: "test", Connection: "c", Interval: 300, Timeout: 60,
			Consecutive: 1, Window: 1, Failures: 1, Recovery: 1, Channels: []string{}}},
	}
	cfg.initPricing()
	if err := cfg.prepare(Config{}); err != nil {
		t.Fatal(err)
	}
	m := &cfg.Monitors[0]
	if b, err := json.Marshal(m); err != nil || strings.Contains(string(b), `"schedule"`) {
		t.Fatalf("unexpected schedule in legacy config: %s, %v", b, err)
	}
	for _, s := range []Schedule{
		{"9:00", "10:00", 60}, {"09:00", "24:00", 60}, {"09:00", "10:60", 60},
		{"09:00", "09:00", 60}, {"", "10:00", 60}, {"09:00", "10:00", 59},
		{"09:00", "10:00", 86401},
	} {
		m.Schedule = &s
		if err := cfg.prepare(Config{}); err == nil {
			t.Errorf("accepted invalid schedule: %+v", s)
		}
	}
	m.Schedule = &Schedule{"22:00", "08:00", 60}
	if err := cfg.prepare(Config{}); err != nil {
		t.Fatal(err)
	}
	m.Timeout = 1
	m.Schedule.Interval = 9
	if err := cfg.prepare(Config{}); err == nil {
		t.Error("accepted interval under 10 seconds")
	}
}

func TestMonitorScheduleBackoff(t *testing.T) {
	factor := 3
	m := Monitor{Interval: 300, Schedule: &Schedule{"09:01", "09:07", 60}, Consecutive: 2, BackoffFactor: &factor}
	now := time.Date(2025, time.January, 15, 9, 5, 0, 0, time.Local)
	p := Progress{Next: scheduledNext(m, now.Unix()), Down: 2}
	// The next three valid slots are 09:06, 09:10 and 09:15.
	p.applyBackoff(m)
	if want := now.Add(10 * time.Minute); p.Next != want.Unix() {
		t.Fatalf("backoff across end of window: got %v, want %v", time.Unix(p.Next, 0), want)
	}
}

func TestMonitorScheduledNext(t *testing.T) {
	local := func(h, m, s int) int64 {
		return time.Date(2025, time.January, 15, h, m, s, 0, time.Local).Unix()
	}
	day := &Schedule{"09:01", "09:07", 60}
	night := &Schedule{"22:00", "08:00", 300}
	for _, tc := range []struct {
		name      string
		regular   int
		schedule  *Schedule
		now, want int64
	}{
		{"start inclusive", 300, day, local(9, 0, 59), local(9, 1, 0)},
		{"next slot strictly later", 300, day, local(9, 1, 0), local(9, 2, 0)},
		{"end exclusive", 300, day, local(9, 6, 59), local(9, 10, 0)},
		{"slower before midnight", 60, night, local(22, 0, 0), local(22, 5, 0)},
		{"across midnight", 60, night, local(23, 56, 0), local(24, 0, 0)},
		{"slower after midnight", 60, night, local(2, 2, 0), local(2, 5, 0)},
		{"regular resumes", 60, night, local(8, 0, 0), local(8, 1, 0)},
		{"no tick inside window", 60, &Schedule{"09:01", "09:02", 300}, local(9, 0, 0), local(9, 2, 0)},
	} {
		m := Monitor{Interval: tc.regular, Schedule: tc.schedule}
		if got := scheduledNext(m, tc.now); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, time.Unix(got, 0), time.Unix(tc.want, 0))
		}
	}
	now := local(9, 3, 27)
	for _, s := range []*Schedule{nil, {"22:00", "08:00", 137}} {
		if got := scheduledNext(Monitor{Interval: 137, Schedule: s}, now); got != next(now, 137) {
			t.Errorf("legacy alignment changed: %d", got)
		}
	}
}
