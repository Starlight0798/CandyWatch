package main

import (
	"errors"
	"time"
)

// Schedule overrides the regular interval during [Start, End) in server local time.
type Schedule struct {
	Start    string `json:"start"`
	End      string `json:"end"`
	Interval int    `json:"interval"`
}

func (s *Schedule) validate(timeout int) error {
	if s == nil {
		return nil
	}
	for _, clock := range []string{s.Start, s.End} {
		t, err := time.Parse("15:04", clock)
		if err != nil || t.Format("15:04") != clock {
			return errors.New("分时时间须为 HH:mm / Schedule times must use HH:mm")
		}
	}
	if s.Start == s.End {
		return errors.New("分时起止时间不能相同 / Schedule start and end must differ")
	}
	if s.Interval < 10 || s.Interval > 86400 || s.Interval < timeout {
		return errors.New("分时间隔须为 10–86400 秒且不小于超时 / Scheduled interval must be 10–86400 seconds and at least the timeout")
	}
	return nil
}

func (s Schedule) contains(clock string) bool {
	if s.Start < s.End {
		return s.Start <= clock && clock < s.End
	}
	return clock >= s.Start || clock < s.End
}

func scheduledNext(m Monitor, nowUnix int64) int64 {
	regular := next(nowUnix, m.Interval)
	s := m.Schedule
	if s == nil || s.Interval == m.Interval {
		return regular
	}
	// Merge the two Unix-aligned grids. Check local time at each candidate,
	// not at dispatch, so even skipped or repeated DST hours work. A shared
	// tick is always valid, regardless of which interval is active.
	special := next(nowUnix, s.Interval)
	for regular != special {
		candidate := min(regular, special)
		if s.contains(time.Unix(candidate, 0).Format("15:04")) == (candidate == special) {
			return candidate
		}
		if candidate == regular {
			regular += int64(m.Interval)
		} else {
			special += int64(s.Interval)
		}
	}
	return regular
}
