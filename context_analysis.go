package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"time"
)

// Keep the projection narrow: this endpoint spans many more samples than
// the history dialog and has no need for prompts, raw replies or headers.
type contextRow struct {
	ID       int64     `json:"id"`
	Round    int64     `json:"round"`
	At       int64     `json:"at"`
	MS       int64     `json:"ms"`
	Monitor  string    `json:"monitor"`
	Name     string    `json:"name"`
	Provider string    `json:"provider"`
	GroupID  string    `json:"groupId"`
	Model    string    `json:"model"`
	Protocol string    `json:"protocol"`
	Effort   string    `json:"effort"`
	Status   string    `json:"status"`
	Stream   bool      `json:"stream"`
	Input    *int      `json:"input"`
	Cached   *int      `json:"cached"`
	CNY      *float64  `json:"cny"`
	UpperCNY *float64  `json:"upperCny"`
	Overhead *Overhead `json:"overhead,omitempty"`
	Pattern  string    `json:"pattern,omitempty"`
	Change   bool      `json:"change,omitempty"`
}

func (a *App) contextAnalysis(w http.ResponseWriter, r *http.Request) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	hours, ok := map[string]int64{"1": 1, "24": 24, "168": 168, "720": 720}[q.Get("hours")]
	if err != nil || len(q) != 1 || len(q["hours"]) != 1 || !ok {
		http.Error(w, "无效分析窗口 / Invalid context window", 400)
		return
	}
	now := time.Now().Unix()
	data, err := a.store.contextRows(r.Context(), now-hours*3600, now)
	reply(w, map[string]any{"rows": data, "end": now}, err)
}

func (s *Store) contextRows(ctx context.Context, from, to int64) ([]contextRow, error) {
	rows, err := s.QueryContext(ctx, `SELECT id,round,at,monitor,data FROM current_runs WHERE at>? AND at<=? ORDER BY at DESC,id DESC`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type series struct {
		monitor, group, model, protocol, effort, source string
		stream                                          bool
	}
	samples := make(map[series][]int)
	data := []contextRow{}
	for rows.Next() {
		var raw []byte
		var id, round, at int64
		var monitor string
		if err := rows.Scan(&id, &round, &at, &monitor, &raw); err != nil {
			return nil, err
		}
		var p contextRow
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, err
		}
		p.ID, p.Round, p.At, p.Monitor = id, round, at, monitor
		if p.Overhead != nil {
			k := series{monitor, p.GroupID, p.Model, p.Protocol, p.Effort, p.Overhead.Source, p.Stream}
			samples[k] = append(samples[k], len(data))
		}
		data = append(data, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, indices := range samples {
		data[indices[0]].Pattern = contextPattern(data, indices)
	}
	return data, nil
}

// Rows are newest first. Suppress isolated outliers, separate repeated
// levels from a single sustained switch, and keep sparse series unlabeled.
func contextPattern(rows []contextRow, indices []int) string {
	const minSamples, bandWidth, minShift = 6, 64, 512
	if len(indices) < minSamples {
		return "pending"
	}
	levels := slices.Clone(indices)
	delta := func(i int) int { return rows[i].Overhead.Delta }
	slices.SortFunc(levels, func(i, j int) int { return delta(i) - delta(j) })
	var modes []int
	for len(levels) > 0 {
		n := 1
		for n < len(levels) && delta(levels[n])-delta(levels[0]) <= bandWidth {
			n++
		}
		center := delta(levels[n/2])
		if n*10 >= len(indices)*9 {
			if center <= bandWidth && center >= -bandWidth {
				return "low"
			}
			return "fixed"
		}
		if n >= 3 && n*10 >= len(indices) {
			modes = append(modes, center)
		}
		levels = levels[n:]
	}
	if len(modes) == 2 && modes[1]-modes[0] >= minShift {
		boundary := modes[0] + (modes[1]-modes[0])/2
		high := delta(indices[0]) > boundary
		transition := -1
		for j, i := range indices {
			if (delta(i) > boundary) != high {
				if transition != -1 {
					return "multi"
				}
				transition = j
				high = !high
			}
		}
		if transition >= 3 && len(indices)-transition >= 3 {
			rows[indices[transition-1]].Change = true
			return "shift"
		}
	}
	if len(modes) >= 2 {
		return "multi"
	}
	return "dynamic"
}
