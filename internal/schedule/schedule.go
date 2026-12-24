// Package schedule computes monitor check times and the interval in effect at a sample.
package schedule

import (
	"errors"
	"time"
)

// Window overrides the regular interval during [Start, End) in server local time.
type Window struct {
	Start    string `json:"start"`
	End      string `json:"end"`
	Interval int    `json:"interval"`
}

// Validate accepts nil for a monitor with no override.
func (s *Window) Validate(timeout int) error {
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

func (s Window) contains(at int64) bool {
	clock := time.Unix(at, 0).Format("15:04")
	if s.Start < s.End {
		return s.Start <= clock && clock < s.End
	}
	return clock >= s.Start || clock < s.End
}

// Plan combines a regular interval (seconds) with an optional daily override.
type Plan struct {
	Interval int
	Override *Window
}

// IntervalAt returns the configured interval in seconds at a Unix timestamp.
func (p Plan) IntervalAt(at int64) int {
	if s := p.Override; s != nil && s.contains(at) {
		return s.Interval
	}
	return p.Interval
}

func next(now int64, interval int) int64 {
	n := int64(interval)
	return (now/n + 1) * n
}

// Next returns the first aligned Unix timestamp strictly after nowUnix.
func (p Plan) Next(nowUnix int64) int64 {
	regular := next(nowUnix, p.Interval)
	s := p.Override
	if s == nil || s.Interval == p.Interval {
		return regular
	}
	// Merge the two Unix-aligned grids. Check local time at each candidate,
	// not at dispatch, so even skipped or repeated DST hours work. A shared
	// tick is always valid, regardless of which interval is active.
	special := next(nowUnix, s.Interval)
	for regular != special {
		candidate := min(regular, special)
		if s.contains(candidate) == (candidate == special) {
			return candidate
		}
		if candidate == regular {
			regular += int64(p.Interval)
		} else {
			special += int64(s.Interval)
		}
	}
	return regular
}
