package main

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"
)

const (
	incidentShort  = 30
	incidentLong   = 90
	incidentClock  = "2006-01-02 15:04:05 -0700"
	incidentMaxEnd = 253402300800 // exclusive end of year 9999 (UTC)
)

func (a *App) incidentRoutes(api *http.ServeMux) {
	api.HandleFunc("GET /api/incidents", func(w http.ResponseWriter, r *http.Request) {
		q, err := url.ParseQuery(r.URL.RawQuery)
		from, e1 := strconv.ParseInt(q.Get("from"), 10, 64)
		to, e2 := strconv.ParseInt(q.Get("to"), 10, 64)
		days, e3 := strconv.Atoi(q.Get("days"))
		id := q.Get("monitor")
		if err != nil || e1 != nil || e2 != nil || e3 != nil || from < 0 || to <= from || to > incidentMaxEnd ||
			(days != incidentShort && days != incidentLong) || len(q["from"]) != 1 || len(q["to"]) != 1 || len(q["days"]) != 1 ||
			(q.Has("monitor") && (len(q["monitor"]) != 1 || id == "")) {
			http.Error(w, "请指定有效的起止时间与 30 或 90 天的热图范围", http.StatusBadRequest)
			return
		}
		a.Lock()
		monitors := a.cfg.Monitors
		if id != "" {
			monitors = []Monitor{a.cfg.monitor(id)}
		}
		a.Unlock()
		if id != "" && monitors[0].ID == "" {
			http.Error(w, "监控项不存在", http.StatusBadRequest)
			return
		}
		report, err := a.store.incidentReport(r.Context(), monitors, from, to, days, time.Now())
		reply(w, report, err)
	})
}

type incidentCounts struct {
	Total   int            `json:"total"`
	Quality int            `json:"quality"`
	Down    int            `json:"down"`
	Causes  map[string]int `json:"causes,omitempty"`
}

type incidentCell struct {
	incidentCounts
	Date     string                     `json:"date,omitempty"`
	Monitors map[string]*incidentCounts `json:"monitors,omitempty"`
}

type incidentDay struct {
	incidentCounts
	Date   string `json:"date"`
	Starts int    `json:"starts"`
}

type incidentSegment struct {
	Cause string `json:"cause"`
	First string `json:"first"`
	Count int    `json:"count"`
}

type outage struct {
	Monitor     string            `json:"monitor"`
	Start       int64             `json:"start"`
	First       string            `json:"first"`
	Last        string            `json:"last"`
	Recovery    string            `json:"recovery,omitempty"`
	RecoveredAt int64             `json:"recoveredAt,omitempty"`
	Failures    int               `json:"failures"`
	Seconds     int64             `json:"seconds"`
	Segments    []incidentSegment `json:"segments"`
}

type incidentSummary struct {
	incidentCounts
	From      string               `json:"from"`
	To        string               `json:"to"`
	Open      int                  `json:"open"`
	Downtime  int64                `json:"downtime"`
	Longest   int64                `json:"longest"`
	MTTR      *float64             `json:"mttr"`
	MTBF      *float64             `json:"mtbf"`
	Incidents []*outage            `json:"incidents"`
	Daily     []*incidentDay       `json:"daily"`
	Calendar  []incidentCell       `json:"calendar"`
	Week      [7 * 24]incidentCell `json:"week"`
}

type incidentSample struct {
	at     int64
	status string
	http   sql.NullInt64
}

func (s incidentSample) classify() (cause string, down bool, err error) {
	switch s.status {
	case "pass":
		return "", false, nil
	case "wrong", "format":
		return s.status, false, nil
	case "error", "timeout", "incomplete":
		cause = s.status
		if s.http.Valid && s.http.Int64 != 0 {
			cause += " HTTP " + strconv.FormatInt(s.http.Int64, 10)
		}
		return cause, true, nil
	default:
		return "", false, fmt.Errorf("unexpected run status %q", s.status)
	}
}

func (c *incidentCounts) add(cause string, down bool) {
	c.Total++
	if cause == "" {
		return
	}
	if down {
		c.Down++
	} else {
		c.Quality++
	}
	if c.Causes == nil {
		c.Causes = make(map[string]int)
	}
	c.Causes[cause]++
}

func (c *incidentCell) record(id, cause string, down bool) {
	c.add(cause, down)
	if c.Monitors == nil {
		c.Monitors = make(map[string]*incidentCounts)
	}
	if c.Monitors[id] == nil {
		c.Monitors[id] = &incidentCounts{}
	}
	c.Monitors[id].add(cause, down)
}

// Read newest first: the nearest later judged sample is the recovery. Continue
// past both windows only until the streak touching their left edge is known.
func (r *incidentSummary) scanMonitor(rows *sql.Rows, id string, from, end int64, cells map[string]*incidentCell, daily map[string]*incidentDay, loc *time.Location) error {
	defer rows.Close()
	var current *outage
	recovery := int64(-1)
	for rows.Next() {
		var s incidentSample
		if err := rows.Scan(&s.at, &s.status, &s.http); err != nil {
			return err
		}
		cause, down, err := s.classify()
		if err != nil {
			return err
		}
		t := time.Unix(s.at, 0).In(loc)
		date := t.Format(time.DateOnly)
		if cell := cells[date]; cell != nil {
			cell.record(id, cause, down)
		} else if s.at < from && !down {
			return rows.Close()
		}
		if s.at >= from {
			r.add(cause, down)
			r.Week[(int(t.Weekday())+6)%7*24+t.Hour()].record(id, cause, down)
			if daily[date] == nil {
				daily[date] = &incidentDay{Date: date}
			}
			daily[date].add(cause, down)
		}
		if !down {
			current = nil
			recovery = s.at
			continue
		}
		if end <= from || (s.at < from && recovery >= 0 && recovery <= from) {
			continue
		}
		stamp := t.Format(incidentClock)
		if current == nil {
			current = &outage{Monitor: id, Last: stamp}
			if recovery >= 0 {
				current.RecoveredAt = recovery
				current.Recovery = time.Unix(recovery, 0).In(loc).Format(incidentClock)
			}
			r.Incidents = append(r.Incidents, current)
		}
		current.Start, current.First = s.at, stamp
		current.Failures++
		stop := end
		if recovery >= 0 {
			stop = recovery
		}
		current.Seconds = stop - max(from, s.at)
		segments := current.Segments
		if len(segments) == 0 || segments[len(segments)-1].Cause != cause {
			current.Segments = append(segments, incidentSegment{Cause: cause})
		}
		part := &current.Segments[len(current.Segments)-1]
		part.First = stamp
		part.Count++
	}
	return rows.Err()
}

func (s *Store) incidentReport(ctx context.Context, monitors []Monitor, from, to int64, days int, now time.Time) (*incidentSummary, error) {
	loc := now.Location()
	end := min(to, now.Unix()+1)
	r := &incidentSummary{
		From: time.Unix(from, 0).In(loc).Format(incidentClock), To: time.Unix(to, 0).In(loc).Format(incidentClock),
		Incidents: []*outage{}, Daily: []*incidentDay{}, Calendar: make([]incidentCell, days),
	}
	// Enumerate civil dates without constructing a potentially skipped local midnight.
	y, month, day := time.Unix(to-1, 0).In(loc).Date()
	start := time.Date(y, month, day+1-days, 0, 0, 0, 0, time.UTC)
	cells := make(map[string]*incidentCell, days)
	for i := range r.Calendar {
		day := start.AddDate(0, 0, i).Format(time.DateOnly)
		r.Calendar[i].Date = day
		cells[day] = &r.Calendar[i]
	}
	daily := make(map[string]*incidentDay)
	tx, err := s.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	for _, m := range monitors {
		rows, err := tx.QueryContext(ctx, `SELECT at,data->>'status',data->>'http' FROM current_runs
			WHERE monitor=? AND at<? ORDER BY at DESC,id DESC`, m.ID, end)
		if err != nil {
			return nil, err
		}
		if err := r.scanMonitor(rows, m.ID, from, end, cells, daily, loc); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	r.summarize(from, daily, loc)
	return r, nil
}

func (r *incidentSummary) summarize(from int64, daily map[string]*incidentDay, loc *time.Location) {
	var repairs, gaps int64
	var intervals int
	next := make(map[string]int64)
	// Each monitor's incidents are still in reverse chronological order here.
	for _, o := range r.Incidents {
		slices.Reverse(o.Segments)
		if o.Start >= from {
			daily[time.Unix(o.Start, 0).In(loc).Format(time.DateOnly)].Starts++
		}
		r.Downtime += o.Seconds
		r.Longest = max(r.Longest, o.Seconds)
		if o.Recovery == "" {
			r.Open++
		} else {
			repairs += o.RecoveredAt - o.Start
			if start, ok := next[o.Monitor]; ok {
				gaps += start - o.RecoveredAt
				intervals++
			}
		}
		next[o.Monitor] = o.Start
	}
	if n := len(r.Incidents) - r.Open; n > 0 {
		mean := float64(repairs) / float64(n)
		r.MTTR = &mean
	}
	if intervals > 0 {
		mean := float64(gaps) / float64(intervals)
		r.MTBF = &mean
	}
	for _, d := range daily {
		r.Daily = append(r.Daily, d)
	}
	slices.SortFunc(r.Daily, func(a, b *incidentDay) int { return cmp.Compare(b.Date, a.Date) })
	slices.SortStableFunc(r.Incidents, func(a, b *outage) int { return cmp.Compare(b.Start, a.Start) })
}
