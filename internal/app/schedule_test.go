package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Starlight0798/CandyWatch/internal/schedule"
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
	for _, s := range []schedule.Window{
		{Start: "9:00", End: "10:00", Interval: 60},
		{Start: "09:00", End: "24:00", Interval: 60},
		{Start: "09:00", End: "10:60", Interval: 60},
		{Start: "09:00", End: "09:00", Interval: 60},
		{End: "10:00", Interval: 60},
		{Start: "09:00", End: "10:00", Interval: 59},
		{Start: "09:00", End: "10:00", Interval: 86401},
	} {
		m.Schedule = &s
		if err := cfg.prepare(Config{}); err == nil {
			t.Errorf("accepted invalid schedule: %+v", s)
		}
	}
	m.Schedule = &schedule.Window{Start: "22:00", End: "08:00", Interval: 60}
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
	m := Monitor{Interval: 300, Schedule: &schedule.Window{Start: "09:01", End: "09:07", Interval: 60}, Consecutive: 2, BackoffFactor: &factor}
	now := time.Date(2025, time.January, 15, 9, 5, 0, 0, time.Local)
	p := Progress{Next: m.plan().Next(now.Unix()), Down: 2}
	// The next three valid slots are 09:06, 09:10 and 09:15.
	p.applyBackoff(m)
	if want := now.Add(10 * time.Minute); p.Next != want.Unix() {
		t.Fatalf("backoff across end of window: got %v, want %v", time.Unix(p.Next, 0), want)
	}
}
