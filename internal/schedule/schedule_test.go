package schedule

import (
	"testing"
	"time"
)

func TestIntervalAt(t *testing.T) {
	plan := Plan{Interval: 60, Override: &Window{Start: "22:00", End: "08:00", Interval: 300}}
	for hour, want := range map[int]int{21: 60, 22: 300, 0: 300, 7: 300, 8: 60} {
		at := time.Date(2025, time.January, 15, hour, 0, 0, 0, time.Local)
		if got := plan.IntervalAt(at.Unix()); got != want {
			t.Errorf("%v: got %d, want %d", at, got, want)
		}
	}
}

func TestNext(t *testing.T) {
	local := func(h, m, s int) int64 {
		return time.Date(2025, time.January, 15, h, m, s, 0, time.Local).Unix()
	}
	day := &Window{"09:01", "09:07", 60}
	night := &Window{"22:00", "08:00", 300}
	for _, tc := range []struct {
		name      string
		regular   int
		schedule  *Window
		now, want int64
	}{
		{"start inclusive", 300, day, local(9, 0, 59), local(9, 1, 0)},
		{"next slot strictly later", 300, day, local(9, 1, 0), local(9, 2, 0)},
		{"end exclusive", 300, day, local(9, 6, 59), local(9, 10, 0)},
		{"slower before midnight", 60, night, local(22, 0, 0), local(22, 5, 0)},
		{"across midnight", 60, night, local(23, 56, 0), local(24, 0, 0)},
		{"slower after midnight", 60, night, local(2, 2, 0), local(2, 5, 0)},
		{"regular resumes", 60, night, local(8, 0, 0), local(8, 1, 0)},
		{"no tick inside window", 60, &Window{"09:01", "09:02", 300}, local(9, 0, 0), local(9, 2, 0)},
	} {
		plan := Plan{Interval: tc.regular, Override: tc.schedule}
		if got := plan.Next(tc.now); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, time.Unix(got, 0), time.Unix(tc.want, 0))
		}
	}
	now := local(9, 3, 27)
	for _, s := range []*Window{nil, {"22:00", "08:00", 137}} {
		plan := Plan{Interval: 137, Override: s}
		if got := plan.Next(now); got != next(now, 137) {
			t.Errorf("legacy alignment changed: %d", got)
		}
	}
}
